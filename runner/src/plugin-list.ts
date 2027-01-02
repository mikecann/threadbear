// The public list of other people's plugins, as its own repo keeps it
// (docs/protocol/plugins.md, "The list's repo"): what a pull request to it may
// do, and the two files made from it, index.json for runners and site.json for
// the website. Run there by runner/scripts/plugin-list.ts.
//
// A file in it says only where a plugin is. Everything else is worked out from
// GitHub (plugin-github.ts) and read as a runner reads it (plugin-listing.ts),
// so the list can't hold what the app would refuse, nor say what the plugin doesn't.
import fs from 'node:fs';
import path from 'node:path';
import { CantList, changedOn, fileOn, itemOn, pluginOn, repoOn, sentence, type Ask, type Place, type Repo } from './plugin-github.ts';
import { COMMIT_RE, listingUrl, MAX_AN_OWNER, pathProblem, readBlocked, readIndex, readListing, repoParts, type Blocked, type Listing } from './plugin-listing.ts';
import { shownLine, type PluginContribution, type PluginReach } from './plugin-ui.ts';
import { cutWhole } from './safe-cut.ts';

const LISTING_MAX = 4 * 1024;
const LISTING_AT = /^plugins\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9][a-z0-9.-]{0,63})\.json$/;
const AS_IT_IS = "plugins/<owner>/<name>.json, in small letters: the repo's owner, and the name in its plugin.json";

/** Where a listing says its plugin is. `withdrawn`, why, takes it off the list and tells the people who have it. */
type ListingFile = Place & { withdrawn?: string };

/** What's made here from the listings, and never by a pull request: when each was listed, and whose it was, is kept only there. */
export const MADE = ['index.json', 'site.json'];

/** The file that lists a plugin, as `tb plugin submit` writes it. */
export const listingText = ({ repo, path, commit }: Place) => `${JSON.stringify({ repo, ...(path ? { path } : {}), commit }, null, 2)}\n`;
export const listingAt = (id: string) => `plugins/${id}.json`;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// What a listing's file says, or what's wrong with it.
function readListingFile(text: string | undefined): ListingFile | string {
  if (text === undefined || text.length > LISTING_MAX) return `It isn't a file of at most ${LISTING_MAX / 1024} KB.`;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return `It isn't JSON: ${shownLine((e as Error).message, 120)}.`;
  }
  if (!isObject(raw)) return 'It isn\'t a JSON object, like { "repo": "owner/name", "commit": "…" }.';
  const odd = Object.keys(raw).find((k) => !['repo', 'path', 'commit', 'withdrawn'].includes(k));
  if (odd !== undefined) return `Take out ${JSON.stringify(shownLine(odd, 40) ?? '')}: everything but where the plugin is comes from the plugin itself.`;
  const { repo, commit } = raw;
  const parts = repoParts(repo);
  if (!parts) return '"repo" is the plugin\'s repo on GitHub, like "owner/name".';
  if (typeof commit !== 'string' || !COMMIT_RE.test(commit)) return '"commit" is the whole id of a commit: 40 small letters and numbers, not a branch or a tag.';
  const bad = raw.path === undefined ? undefined : pathProblem(raw.path);
  if (bad) return `"path" is the plugin's folder in the repo, like "tools/my-plugin", and is left out for the top of it. ${sentence(bad)}`;
  const withdrawn = shownLine(raw.withdrawn, 200);
  if (raw.withdrawn !== undefined && !withdrawn) return '"withdrawn" says why in a few words.';
  return { repo: parts.join('/'), path: (raw.path as string | undefined) ?? '', commit, ...(withdrawn ? { withdrawn } : {}) };
}

/** An entry as the list has it now: the very words, and what they're read as. */
type Had = { raw: Record<string, unknown>; listing: Listing };
/** The list's repo as it's checked out: its listings, what was last made of them, and who or what is blocked. */
export type ListFolder = { files: { path: string; text?: string }[]; had: Map<string, Had>; blocked: Blocked };

/** Reads the list's folder. Throws for an index.json or blocked.json that can't be read: making a list without them would lose when each was listed, or show a blocked one. */
export function readListFolder(dir: string): ListFolder {
  const at = (name: string) => path.join(dir, name);
  const reading = <T>(name: string, read: (text: string) => T): T => {
    try {
      return read(fs.readFileSync(at(name), 'utf8'));
    } catch (e) {
      throw new Error(`${name} can't be read (${(e as Error).message}). Put back the last one that could`);
    }
  };
  const files: ListFolder['files'] = [];
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(at(rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const its = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(its);
      // A link isn't followed: it could be to anything on the computer this runs on.
      else if (!e.name.startsWith('.')) files.push({ path: its, ...(e.isFile() && fs.lstatSync(at(its)).size <= LISTING_MAX ? { text: fs.readFileSync(at(its), 'utf8') } : {}) });
    }
  };
  if (fs.existsSync(at('plugins'))) walk('plugins');
  const had = new Map<string, Had>();
  if (fs.existsSync(at('index.json'))) {
    const raw = reading('index.json', (text) => {
      const all = JSON.parse(text) as unknown;
      if (!isObject(all) || !Array.isArray(all.plugins)) throw new Error("it isn't a list of plugins");
      return all.plugins as unknown[];
    });
    for (const e of raw) {
      const listing = readListing(e);
      if (typeof listing !== 'string') had.set(listing.id, { raw: e as Record<string, unknown>, listing });
    }
  }
  return { files, had, blocked: reading('blocked.json', readBlocked) };
}

// Whether a listing is where its entry came from, so there's nothing to ask of GitHub.
const unmoved = (f: Place, { listing: p }: Had) => f.repo.toLowerCase() === p.repo.toLowerCase() && f.path === p.path && f.commit === p.commit;

// ---- A pull request to it ----

/** What a pull request changes, and who it's from, by GitHub's number. */
export type Change = { author: { id: number; login: string }; files: { path: string; status: string; mode?: string; text?: string }[] };

/** What a pull request has wrong that whoever sent it can put right, and what only a person can say yes to. Good with neither. */
export type Verdict = { fix: string[]; person: string[] };

const fix = (...words: string[]): Verdict => ({ fix: words, person: [] });
const person = (...words: string[]): Verdict => ({ fix: [], person: words });

/** What the pull request in a GitHub Actions event changes. It's read from GitHub at its own commit, never checked out. */
export async function changeOf(event: unknown, ask: Ask): Promise<Change> {
  const pr = isObject(event) && isObject(event.pull_request) ? event.pull_request : {};
  const repo = isObject(event) && isObject(event.repository) ? event.repository.full_name : undefined;
  const sha = (side: unknown) => (isObject(side) && typeof side.sha === 'string' && COMMIT_RE.test(side.sha) ? side.sha : undefined);
  const [from, to] = [sha(pr.base), sha(pr.head)];
  const author = isObject(pr.user) ? pr.user : {};
  if (typeof repo !== 'string' || !repoParts(repo) || !from || !to || !Number.isSafeInteger(author.id)) throw new Error("that isn't a pull request's event");
  const changed = await changedOn(ask, repo, from, to);
  const files: Change['files'] = [];
  for (const f of changed) {
    // Any more than one is refused by name alone, and so is a name that's no listing's.
    const item = changed.length === 1 && f.status !== 'removed' && LISTING_AT.test(f.path) ? await itemOn(ask, repo, to, f.path) : undefined;
    const small = item?.mode === '100644' && item.size <= LISTING_MAX;
    files.push({ ...f, ...(item ? { mode: item.mode } : {}), ...(small ? { text: (await fileOn(ask, repo, to, f.path, item)).toString('utf8') } : {}) });
  }
  return { author: { id: author.id as number, login: shownLine(author.login, 40) ?? '?' }, files };
}

/** Whether a pull request can go in. Throws when GitHub can't be asked, which is nobody's fault. */
export async function checkChange({ author, files }: Change, list: ListFolder, ask: Ask): Promise<Verdict> {
  if (files.some((f) => MADE.includes(f.path))) return fix(`${MADE.join(' and ')} are made from the listings once they're in. Leave them as they are.`);
  if (!files.some((f) => f.path.startsWith('plugins/'))) return person("It doesn't change a listing, so a person looks at it.");
  const [f] = files;
  if (!f || files.length > 1 || !['added', 'modified', 'removed'].includes(f.status)) return fix('A pull request changes one listing file and nothing else. Send one for each plugin.');
  const [, owner, name] = LISTING_AT.exec(f.path) ?? [];
  if (!owner || !name) return fix(`${shownLine(f.path, 80)} isn't where a listing goes. It's ${AS_IT_IS}.`);
  if (f.status === 'removed') return fix('To take a plugin off the list, add "withdrawn", with why, to its file and leave the file there. Then the people who have it are told.');
  if (f.mode !== undefined && f.mode !== '100644') return fix(`${f.path} has to be an ordinary file, not a link or a program.`);
  const said = readListingFile(f.text);
  if (typeof said === 'string') return fix(`${f.path}: ${said}`);
  const its = said.repo.split('/')[0]!.toLowerCase();
  if (its !== owner) return fix(`${f.path} is in the wrong folder: what's in github.com/${said.repo} goes in plugins/${its}/.`);
  const id = `${owner}/${name}`;
  const had = list.had.get(id);
  try {
    if (said.withdrawn !== undefined) return withdrawing(author, said, had);
    const repo = await repoOn(ask, said.repo);
    const not = mayList(author, repo);
    if (not) return not;
    const waits = unusual(repo, list, had);
    if (waits) return waits;
    if (!had && countOf(list, repo.owner.id, owner) >= MAX_AN_OWNER) return fix(`${repo.owner.login} has ${MAX_AN_OWNER} plugins on the list, which is the most one owner can have.`);
    const { listing, problems } = await pluginOn(ask, repo, said, id, 0);
    const blocked = list.blocked.get(listing.key);
    return blocked === undefined ? fix(...problems) : person(`This version is blocked: ${sentence(blocked)}`);
  } catch (e) {
    if (e instanceof CantList) return fix(sentence(e.message));
    throw e;
  }
}

// By GitHub's number, as a name can be somebody else's by now. An
// organisation's repo waits: who may speak for one isn't public, and being one
// of its members, which can be, doesn't say so.
function mayList(author: Change['author'], { name, owner }: Repo): Verdict | undefined {
  if (!owner.person) return person(`The repo github.com/${name} belongs to an organisation, and GitHub doesn't say in public who may share what's in it. A person asks ${owner.login} first.`);
  return owner.id === author.id ? undefined : fix(`The repo github.com/${name} belongs to ${owner.login}, and this pull request is from ${author.login}. Only the owner of a repo can list what's in it.`);
}

function unusual({ id, name, owner }: Repo, list: ListFolder, had: Had | undefined): Verdict | undefined {
  const blocked = list.blocked.get(owner.id);
  if (blocked !== undefined) return person(`What ${owner.login} lists is blocked: ${sentence(blocked)}`);
  if (had && had.listing.ownerId !== owner.id) return person(`The repo github.com/${name} has another owner than when this was listed, so a person looks at it.`);
  if (had && had.listing.repoId !== id) return person(`The repo github.com/${name} isn't the same repo that was listed, only its name, so a person looks at it.`);
  return undefined;
}

// Its repo may be gone by now, which can be why: what was listed says whose it was.
function withdrawing(author: Change['author'], said: ListingFile, had: Had | undefined): Verdict {
  if (!had) return fix("It isn't on the list, so there's nothing to withdraw.");
  if (!unmoved(said, had)) return fix('To take it off the list, only add "withdrawn" and leave the rest as it was.');
  return had.listing.ownerId === author.id ? fix() : person(`${had.listing.by} listed ${had.listing.id}, and this pull request to take it off is from ${author.login}, so a person looks at it.`);
}

// How many an owner has, those merged and not in the index yet too.
function countOf(list: ListFolder, ownerId: number, owner: string): number {
  const ids = new Set([...list.had.values()].filter((h) => h.listing.ownerId === ownerId).map((h) => h.listing.id));
  for (const f of list.files) if (f.path.startsWith(`plugins/${owner}/`)) ids.add(f.path.slice('plugins/'.length, -'.json'.length));
  return ids.size;
}

// ---- What's made from it ----

/** The two files, and what's wrong with any listing that isn't in them as it asks to be. */
export type Made = { index: string; site: string; left: string[] };

/**
 * Makes both files from the listings. Each stands alone: one that's wrong is
 * left out, or stays as it was, and the rest are still there. One that hasn't
 * changed is never looked at again, so neither a deleted repo nor GitHub having
 * trouble takes anything off the list.
 */
export async function buildList(list: ListFolder, ask: Ask, now: number): Promise<Made> {
  const left: string[] = [];
  const entries = new Map<string, Had>();
  const owners = new Map<number, number>();
  const ids = list.files.map((f) => ({ f, id: LISTING_AT.exec(f.path)?.slice(1).join('/') }));
  // Those on it already come first, so a new one never takes the place of one of them.
  const order = [...ids].sort((a, b) => Number(list.had.has(b.id ?? '')) - Number(list.had.has(a.id ?? '')));
  for (const { f, id } of order) {
    if (!id) {
      left.push(`${shownLine(f.path, 80)}: it isn't where a listing goes (${AS_IT_IS}).`);
      continue;
    }
    const had = list.had.get(id);
    let entry = had;
    try {
      entry = await entryFor(id, f.text, had, ask, now);
    } catch (e) {
      left.push(`${id}: ${sentence((e as Error).message)}${had ? ' The version before it is still listed.' : ''}`);
    }
    if (!entry) continue;
    const { ownerId } = entry.listing;
    const has = owners.get(ownerId) ?? 0;
    if (has >= MAX_AN_OWNER) {
      left.push(`${id}: its owner has ${MAX_AN_OWNER} plugins on the list, which is the most one can have.`);
      continue;
    }
    owners.set(ownerId, has + 1);
    entries.set(id, entry);
  }
  const index = lines([...entries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, e]) => e.raw));
  // As a runner will, every one: it holds a list to limits of its own, and passes over what it can't read without a word.
  const read = readIndex(index);
  if (read.length !== entries.size) throw new Error(`a runner would read ${read.length} of the ${entries.size} plugins in this index.json, so it isn't used`);
  const shown = read.filter((p) => !p.withdrawn && !list.blocked.has(p.key) && !list.blocked.has(p.ownerId)).sort((a, b) => b.listedAt - a.listedAt || (a.id < b.id ? -1 : 1));
  return { index, site: lines(shown.map(siteEntry)), left };
}

async function entryFor(id: string, text: string | undefined, had: Had | undefined, ask: Ask, now: number): Promise<Had> {
  const said = readListingFile(text);
  if (typeof said === 'string') throw new CantList(said);
  // Whatever became of its repo, taking it off goes through.
  if (had && (said.withdrawn !== undefined || unmoved(said, had))) {
    const { withdrawn: was, ...raw } = had.raw;
    if (said.withdrawn === undefined && was === undefined) return had;
    return reread({ ...raw, ...(said.withdrawn === undefined ? {} : { withdrawn: said.withdrawn }) });
  }
  const { entry, listing } = await pluginOn(ask, await repoOn(ask, said.repo), said, id, now);
  // People's three days start when a version is listed, so the same files at another commit don't start them again.
  const same = had?.listing.key === listing.key;
  return reread({ ...entry, ...(same ? { listedAt: had!.raw.listedAt } : {}), ...(said.withdrawn === undefined ? {} : { withdrawn: said.withdrawn }) });
}

function reread(raw: Record<string, unknown>): Had {
  const listing = readListing(raw);
  if (typeof listing === 'string') throw new CantList(listing);
  return { raw, listing };
}

// A plugin to a line, so a change to the file shows which of them changed.
const lines = (plugins: unknown[]) => `{"plugins":[${plugins.map((p) => `\n${JSON.stringify(p)}`).join(',')}\n]}\n`;

// ---- What the website shows of one ----

const LINE_MAX = 160;
const FIND_MAX = 1500;
const REACH_MAX = 20;

/** A plugin as the website has it: its author's words and ours for what it does, all of it only ever text. */
export type SiteEntry = { id: string; by: string; title: string; line: string; adds: string[]; reach: string[]; icon?: string; color?: string; find: string; listedAt: string; url: string };

// A tile's colours by their names (plugin-page.ts). The website is light, so these are brighter than the app's.
const COLORS: Record<string, string> = { blue: '#3f7ae0', green: '#2f9a62', orange: '#c27a16', pink: '#d93f72', purple: '#7a5bd0', red: '#cf4a3c', teal: '#23858c', grey: '#6b6f76' };

const cut = (words: string, most: number) => (words.length > most ? `${cutWhole(words, most - 1).trimEnd()}…` : words);

function siteEntry(p: Listing): SiteEntry {
  const on = p.ui.contributions.filter((c) => !c.off);
  const adds = [...new Set(on.flatMap((c) => addsLine(c) ?? []))];
  const all = [...new Set(p.ui.reach.flatMap((r) => reachLine(r) ?? []))];
  const reach = all.length > REACH_MAX ? [...all.slice(0, REACH_MAX - 1), `And ${all.length - REACH_MAX + 1} more, which Threadbear shows you before it's turned on`] : all;
  const title = p.title ?? p.name;
  const line = cut(p.description ?? p.page?.about ?? title, LINE_MAX);
  const { icon, color } = p.page ?? {};
  return {
    id: p.id,
    by: p.by,
    title,
    line,
    adds,
    reach,
    ...(icon ? { icon } : {}),
    ...(color ? { color: COLORS[color] } : {}),
    // What it says of itself before what it runs, as there may not be room for it all.
    find: wordsOf([title, p.name, p.description, ...on.map((c) => c.title), ...adds, p.page?.about, ...(p.page?.use ?? []).map((u) => u.text), ...(p.page?.how ?? []), p.by, ...reach]),
    listedAt: new Date(p.listedAt).toISOString().replace(/\.\d+Z$/, 'Z'),
    url: listingUrl(p),
  };
}

// Each word once, in small letters, without the letters left over from a word like “what's”.
function wordsOf(said: (string | undefined)[]): string {
  const words = new Set(said.flatMap((s) => s?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !/^[a-z]$/.test(w)));
  let out = '';
  for (const w of words) if (out.length + w.length < FIND_MAX) out += `${out ? ' ' : ''}${w}`;
  return out;
}

function addsLine(c: PluginContribution): string | undefined {
  switch (c.kind) {
    case 'button': return 'A button above the message box';
    case 'panel': return c.app ? "A panel that's always there" : 'A panel in a thread';
    case 'afterTurn': return 'A check after each turn';
    case 'section': return 'A section in the thread list';
    case 'other': return undefined;
  }
}

// What the app lists before you turn one on (reachOf), in fewer words: every
// one of those, but the two that only say where it shows, which `adds` has.
function reachLine(r: PluginReach): string | undefined {
  const it = cut(r.code ?? '', 160);
  switch (r.kind) {
    case 'run': return `Runs ${it} in the project`;
    case 'serve': return `Runs ${it} in the project, when you press Start`;
    case 'press': return `Runs ${it} in the project, when you press its button`;
    case 'turn': return `Runs ${it} in the project, after a turn`;
    case 'sectionRun':
    case 'appRun': return `Runs ${it}, in none of your projects`;
    case 'git': return r.text.replace(/^Read /, 'Reads ');
    case 'thread': return r.text.replace(/^See /, 'Sees ');
    case 'links': return `Shows links to ${it}`;
    case 'fetch':
    case 'sectionFetch':
    case 'appFetch': return `Talks to ${it}, and can send it what it reads`;
    case 'signIn': return `Reads and changes things in an account you sign in to, at ${it}`;
    case 'open': return `Opens ${it}`;
    case 'page': return `Shows ${/^https?:\/\/(?:localhost|127\.0\.0\.1)(?=[:/?#]|$)/i.test(it) ? 'a page from this computer' : it}${r.code?.includes('{threadId}') ? ", and tells it which thread you're in" : ''}`;
    case 'prompt': return 'Sends a message of its own to the agent, when you press its button';
    case 'ask': return 'Asks what it started for a count';
    case 'section':
    case 'appPanel': return undefined;
  }
}
