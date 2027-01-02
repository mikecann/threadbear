// The list of plugins other people share, for the Plugins page: site.json on the built branch of
// mikecann/threadbear-plugins, where that repo's own run writes it, so its main can be protected
// (docs/protocol/plugins.md, "On the website"). The Worker asks GitHub for it at most every five
// minutes and hands on only what the page shows. All of it is strangers' words: an entry that
// isn't right in every part is left out, and the page sets what's left as text.
//
// No dependencies and nothing of Cloudflare's, so the local server (scripts/serve.mjs) and the
// tests (runner/test/unit/site-plugins.test.ts) read it the same way.

export const LIST_URL = "https://raw.githubusercontent.com/mikecann/threadbear-plugins/built/site.json";
export const LIST_MAX_BYTES = 4 * 1024 * 1024;
const PLUGINS_MAX = 2000;
/** How long GitHub gets, the whole answer included: somebody's page is waiting on it. */
const TIMEOUT_MS = 5000;
const FRESH_MS = 5 * 60_000;
/** After a failure, so GitHub being down isn't five seconds more for every visitor. */
const RETRY_MS = 60_000;
/** How long Cloudflare has the last good list for with nobody asking for it. */
const KEPT_SECONDS = 7 * 24 * 60 * 60;
/** Its name in Cloudflare's cache. Never an address anybody can ask for, or a visitor's own. */
const KEPT_AS = "https://threadbear.mikecann.app/.kept/plugins.json";
const ASK_AGAIN_AT = "X-Ask-Again-At";

const ID = /^([a-z0-9](?:[a-z0-9-]{0,38}))\/(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ICON = /^[a-z0-9][a-z0-9.]{0,79}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const DATE = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
// Its folder on GitHub at one commit, and nowhere else: a path of plain or %-encoded names.
const FOLDER = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/(?!\.{1,2}\/)[A-Za-z0-9._-]{1,100}\/tree\/[0-9a-f]{40}((?:\/[^\s/?#\\]{1,400}){0,10})$/;
// What hides, reorders or breaks up the words round it, as the runner has it (HIDDEN in
// runner/src/plugin-ui.ts). The list's own tool takes these out, so one with any isn't from it.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb\ud800-\udfff\u{e0000}-\u{e0fff}]/u;

const isLine = (v, most) => typeof v === "string" && v.trim() !== "" && v.length <= most && !HIDDEN.test(v);
const isLines = (v, count, most) => Array.isArray(v) && v.length <= count && v.every((line) => isLine(line, most));

/** An entry as the page has it, or null for one that isn't right in every part. */
function readPlugin(raw) {
  if (typeof raw !== "object" || raw === null) return null;
  const { id, by, title, line, adds, reach, icon, color, find, listedAt, url } = raw;
  const owner = typeof id === "string" ? ID.exec(id)?.[1] : undefined;
  if (!owner || typeof by !== "string" || !OWNER.test(by) || by.toLowerCase() !== owner) return null;
  // A command it runs can be long, and is shown whole or not at all. One that only draws
  // something reaches nothing.
  if (!isLine(title, 100) || !isLine(line, 160) || !isLines(adds, 50, 300) || adds.length === 0 || !isLines(reach, 100, 4000) || !isLine(find, 1500)) return null;
  if (icon !== undefined && (typeof icon !== "string" || !ICON.test(icon))) return null;
  if (color !== undefined && (typeof color !== "string" || !COLOR.test(color))) return null;
  if (typeof listedAt !== "string" || !DATE.test(listedAt) || Number.isNaN(Date.parse(listedAt))) return null;
  const [, holder, folder] = (typeof url === "string" && FOLDER.exec(url)) || [];
  if (holder?.toLowerCase() !== owner || HIDDEN.test(url) || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(folder)) return null;
  return { id, by, title, line, adds, reach, ...(icon ? { icon } : {}), ...(color ? { color } : {}), find, listedAt, url };
}

/**
 * The list, newest first, with only what's right in it. Throws for what isn't a list, and for one
 * with nothing right in it: the last good one is better than saying nobody shares any.
 */
export function readPluginList(text) {
  const raw = JSON.parse(text);
  if (!Array.isArray(raw?.plugins)) throw new Error("that isn't a list of plugins");
  const plugins = new Map();
  for (const entry of raw.plugins) {
    const plugin = readPlugin(entry);
    if (plugin && !plugins.has(plugin.id)) plugins.set(plugin.id, plugin);
  }
  if (raw.plugins.length && !plugins.size) throw new Error("none of the plugins in the list can be read");
  const newest = [...plugins.values()].sort((a, b) => Date.parse(b.listedAt) - Date.parse(a.listedAt));
  return { plugins: newest.slice(0, PLUGINS_MAX) };
}

/** A body as text, given up on as soon as it's over `most` bytes. */
async function readText(response, most) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > most) {
      reader.cancel().catch(() => {});
      throw new Error("the list is too big");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** Settles as `work` does, or fails once the signal says time's up, whatever `work` is waiting on. */
function beforeTimeout(signal, work) {
  return Promise.race([work, new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason), { once: true }))]);
}

async function askGitHub({ fetch, timeoutMs }) {
  const signal = AbortSignal.timeout(timeoutMs);
  // Only the address: nothing a visitor sends is in it. A redirect isn't followed, as the list
  // isn't anywhere else.
  const answer = async () => {
    const response = await fetch(LIST_URL, { redirect: "manual", signal });
    if (response.status !== 200) throw new Error(`GitHub answered ${response.status}`);
    return readText(response, LIST_MAX_BYTES);
  };
  return JSON.stringify(readPluginList(await beforeTimeout(signal, answer())));
}

/**
 * The list as JSON for the page, or null when it can't be had and none is kept. `cache` is
 * Cloudflare's (one for each of their data centres), which has the last good one and when to ask
 * GitHub again.
 */
export async function fetchPluginList({ fetch, cache, now = Date.now, timeoutMs = TIMEOUT_MS }) {
  const kept = await cache.match(KEPT_AS).catch(() => undefined);
  const last = kept ? await kept.text() : null;
  if (last !== null && now() < Number(kept.headers.get(ASK_AGAIN_AT))) return last;
  const keep = (text, forMs) => {
    const headers = { "Content-Type": "application/json", "Cache-Control": `public, max-age=${KEPT_SECONDS}`, [ASK_AGAIN_AT]: String(now() + forMs) };
    // It's served all the same.
    return cache.put(KEPT_AS, new Response(text, { headers })).catch(() => {});
  };
  try {
    const text = await askGitHub({ fetch, timeoutMs });
    await keep(text, FRESH_MS);
    return text;
  } catch (error) {
    console.warn(`The list of plugins couldn't be had: ${error.message}`);
    if (last !== null) await keep(last, RETRY_MS);
    return last;
  }
}
