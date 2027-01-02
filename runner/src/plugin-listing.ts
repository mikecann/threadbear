// What the directory's list says of a plugin (docs/protocol/plugins.md, "Other
// people's, from the directory"): its files, what names a version of it, and
// its own words. All of it a stranger's, and only ever read as data: an entry
// that isn't right in every part is left out, and the rest still show.
import crypto from 'node:crypto';
import { manifestProblem } from './plugin-manifest.ts';
import { readPluginPage, vouches, type PluginPage } from './plugin-page.ts';
import { PLUGIN_NAMESPACE, PLUGIN_SCHEMA_V1, SCRIPT_RE, parsePluginUi, shownLine, type PluginFile, type PluginUi } from './plugin-ui.ts';

/** The list's own repo on GitHub, where anyone can ask for theirs to be in it. */
export const LIST_REPO = 'mikecann/threadbear-plugins';

/** The longest index.json that's read, and the most plugins in it. The list's own build keeps to them. */
export const INDEX_MAX_BYTES = 8 * 1024 * 1024;
export const MAX_ENTRIES = 5000;
/** The list's two files, on raw.githubusercontent.com, and the most that's read of each. What's blocked is on the branch people write, and the plugins on the one the build writes, so a build that fails never holds a block up. */
export const LIST_FILES = {
  blocked: { at: `${LIST_REPO}/main/blocked.json`, most: 1024 * 1024 },
  index: { at: `${LIST_REPO}/built/index.json`, most: INDEX_MAX_BYTES },
};
/** One person's can't push everybody else's out of sight. */
export const MAX_AN_OWNER = 20;
export const MAX_FILES = 200;
export const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PATH = 200;
const MAX_NAME = 100;
const MAX_DEEP = 10;
/** Its words (plugin.json and the two files that names) and its paths, together: a few KB are plenty. */
const MAX_WORDS = 32 * 1024;

const SHA_RE = /^[0-9a-f]{64}$/;
export const COMMIT_RE = /^[0-9a-f]{40}$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const NAME_RE = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
/** A version as one is written, as it's shown beside the owner's name: no room in it for "Official". */
export const VERSION_RE = /^v?\d{1,9}(?:\.\d{1,9}){0,3}(?:-(?:alpha|beta|rc|canary|nightly|preview|dev|pre|next|\d{1,9})(?:[.-]?\d{1,9}){0,3})?(?:\+[0-9a-f.]{1,20})?$/;
// What Windows won't have in a name, and the devices it has in every folder.
const BAD_NAME = /[<>:"|?*\\\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]|^ |[ .]$/u;
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?: *\.|$)/i;

/** One file of a plugin, by its path in the plugin's folder with `/`. */
export type ListedFile = { path: string; size: number; sha256: string; exec?: boolean };

/** A plugin in the directory, as its own files say it is. */
export type Listing = {
  id: string;
  /** The repo's owner, as GitHub spells it. */
  by: string;
  repo: string;
  repoId: number;
  ownerId: number;
  /** Its folder in the repo: empty for the top. */
  path: string;
  commit: string;
  listedAt: number;
  files: ListedFile[];
  /** What names this version: versionOf(files). */
  key: string;
  name: string;
  title?: string;
  version?: string;
  description?: string;
  ui: PluginUi;
  page?: PluginPage;
  withdrawn?: string;
};

/** Its folder on GitHub, at the version listed. */
export function listingUrl(p: Pick<Listing, 'repo' | 'commit' | 'path'>): string {
  return `https://github.com/${p.repo}/tree/${p.commit}${p.path ? `/${p.path.split('/').map(encodeURIComponent).join('/')}` : ''}`;
}

/** The owner and the name in `owner/name`, if that's a repo GitHub could have. */
export function repoParts(repo: unknown): [owner: string, name: string] | undefined {
  const [owner, name, ...more] = typeof repo === 'string' ? repo.split('/') : [];
  return owner && name && !more.length && OWNER_RE.test(owner) && REPO_RE.test(name) ? [owner, name] : undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A path that names the same file on a Mac, Windows and Linux, inside the folder it's from. */
export function pathProblem(p: unknown): string | undefined {
  if (typeof p !== 'string' || !p) return 'a file has no path';
  if (p.length > MAX_PATH) return `a path is over ${MAX_PATH} characters`;
  const shown = JSON.stringify(shownLine(p, 60) ?? '');
  if (p !== p.normalize('NFC')) return `${shown} is spelled in a way a Mac would change`;
  const parts = p.split('/');
  if (parts.length > MAX_DEEP) return `${shown} is over ${MAX_DEEP} folders deep`;
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return `${shown} isn't a path in the plugin`;
    if (Buffer.byteLength(part) > MAX_NAME || BAD_NAME.test(part) || DEVICE.test(part)) return `${shown} has a name some computers can't have`;
    if (/^(?:\.git|\.ds_store)$/i.test(part)) return `${shown} can't be in a plugin`;
  }
  return undefined;
}

// Two names a disk that ignores capitals takes for one. Down, up and down, as
// some letters only meet in capitals (\u00df and its own capital). What's left (a disk's own idea of a letter)
// is refused as the second one's written: neither is ever written over.
const folded = (p: string) => p.toLowerCase().toUpperCase().toLowerCase();

/** Why `files` can't be a plugin's, if they can't. */
export function filesProblem(files: unknown): string | undefined {
  if (!Array.isArray(files) || !files.length) return 'it has no files';
  if (files.length > MAX_FILES) return `it has over ${MAX_FILES} files`;
  let bytes = 0;
  // Every name in it, a folder's too, by how a Mac or Windows sees it.
  const names = new Map<string, { as: string; file: boolean }>();
  for (const f of files as unknown[]) {
    if (!isObject(f)) return "a file isn't one";
    const bad = pathProblem(f.path);
    if (bad) return bad;
    if (!Number.isSafeInteger(f.size) || (f.size as number) < 0) return 'a file has no size';
    if ((bytes += f.size as number) > MAX_BYTES) return `it holds more than ${MAX_BYTES / 1024 / 1024} MB`;
    if (typeof f.sha256 !== 'string' || !SHA_RE.test(f.sha256)) return 'a file has no SHA-256';
    if (f.exec !== undefined && typeof f.exec !== 'boolean') return "a file's exec is true or false";
    const parts = (f.path as string).split('/');
    for (let i = 1; i <= parts.length; i++) {
      const as = parts.slice(0, i).join('/');
      const file = i === parts.length;
      const had = names.get(folded(as));
      if (had && (file || had.file || had.as !== as)) return `${JSON.stringify(as)} and ${JSON.stringify(had.as)} are one name on some computers`;
      names.set(folded(as), { as, file });
    }
  }
  return names.get('plugin.json')?.as === 'plugin.json' ? undefined : 'it has no plugin.json';
}

/** What names a version of a plugin: the same on GitHub and on any computer. */
export function versionOf(files: readonly ListedFile[]): string {
  const hash = crypto.createHash('sha256').update('threadbear-plugin/1\n');
  const sorted = files.map((f) => ({ f, at: Buffer.from(f.path) })).sort((a, b) => Buffer.compare(a.at, b.at));
  for (const { f } of sorted) hash.update(`${f.exec ? 'x' : '-'} ${f.size} ${f.sha256} ${f.path}\n`);
  return hash.digest('hex');
}

/**
 * Why `files`, which are a plugin's, can't be one from the list for now: it
 * has skills or servers, whichever way a disk would find them.
 */
export function notLimited(files: readonly Pick<ListedFile, 'path'>[]): string | undefined {
  return files.some((f) => /^(?:skills|mcp\.json)(?:\/|$)/i.test(f.path)) ? "it has skills or an MCP server, and only a Limited plugin, one without them, can be on the list for now" : undefined;
}

// Without one that would look like Threadbear vouching for it: in the list it's beside a stranger's words.
function plainIcon<T extends { icon?: string }>(from: T): T {
  if (from.icon === undefined || !vouches(from.icon)) return from;
  const { icon: _, ...rest } = from;
  return rest as T;
}
const plainIcons = (ui: PluginUi): PluginUi => ({ ...ui, contributions: ui.contributions.map(plainIcon) });

/** A plugin in the list, or why it can't be. The list's own check goes by this too, so the two never disagree. */
export function readListing(raw: unknown): Listing | string {
  if (!isObject(raw)) return "it isn't an entry";
  const { commit, text } = raw;
  const [owner, repoName] = repoParts(raw.repo) ?? [];
  if (!owner || !repoName) return "its repo isn't one on GitHub";
  const number = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
  if (!number(raw.repoId) || !number(raw.ownerId)) return "it doesn't say whose it is, by GitHub's numbers";
  if (typeof commit !== 'string' || !COMMIT_RE.test(commit)) return "its commit isn't one";
  const path = raw.path === undefined ? '' : raw.path;
  if (typeof path !== 'string' || (raw.path !== undefined && pathProblem(path))) return "its folder isn't one in the repo";
  const listedAt = typeof raw.listedAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(raw.listedAt) ? Date.parse(raw.listedAt) : NaN;
  if (!Number.isFinite(listedAt)) return "it doesn't say when it was listed";
  const bad = filesProblem(raw.files);
  if (bad) return bad;
  if (!isObject(text)) return 'it has none of its words';
  const files = (raw.files as ListedFile[]).map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, ...(f.exec ? { exec: true } : {}) }));
  const full = notLimited(files);
  if (full) return full;

  let words = 0;
  for (const w of [...Object.keys(text), ...Object.values(text), ...files.map((f) => f.path)]) words += typeof w === 'string' ? Buffer.byteLength(w) : Infinity;
  if (words > MAX_WORDS) return `its plugin.json, the files that names and all its paths come to over ${MAX_WORDS / 1024} KB`;
  // Its own words, and only if they're the very bytes its files are.
  const readFile = (rel: string): { bytes: Buffer } | { error: string } => {
    const words = Object.hasOwn(text, rel) ? text[rel] : undefined;
    const bytes = typeof words === 'string' ? Buffer.from(words) : undefined;
    const f = files.find((x) => x.path === rel);
    if (!bytes || !f || f.size !== bytes.length || crypto.createHash('sha256').update(bytes).digest('hex') !== f.sha256) return { error: "isn't one of its files" };
    return { bytes };
  };
  // The scripts and pictures those name aren't in the listing, only that they're there.
  const readOrSize = (rel: string): PluginFile => {
    const f = SCRIPT_RE.test(rel) || /\.png$/i.test(rel) ? files.find((x) => x.path === rel) : undefined;
    return f ? { unread: f.size } : readFile(rel);
  };
  const own = readFile('plugin.json');
  if ('error' in own) return "its plugin.json isn't the one in its files";
  let manifest: unknown;
  try {
    manifest = JSON.parse(own.bytes.toString('utf8'));
  } catch {
    return "its plugin.json isn't JSON";
  }
  if (!isObject(manifest) || manifest.$schema !== PLUGIN_SCHEMA_V1) return `its plugin.json needs "$schema": "${PLUGIN_SCHEMA_V1}"`;
  if (typeof manifest.name !== 'string' || !NAME_RE.test(manifest.name)) return "its plugin.json needs a name of 1 to 64 small letters, numbers, hyphens or dots";
  const wrong = manifestProblem(manifest);
  if (wrong) return `it can't be used: ${wrong}`;
  const id = `${owner.toLowerCase()}/${manifest.name}`;
  if (raw.id !== id) return `it's listed under another name: by its repo and its plugin.json it's ${id}`;
  const section = isObject(manifest.extensions) && Object.hasOwn(manifest.extensions, PLUGIN_NAMESPACE) ? manifest.extensions[PLUGIN_NAMESPACE] : undefined;
  const ui = section === undefined ? undefined : plainIcons(parsePluginUi(section, readOrSize));
  if (!ui) return `its plugin.json has no "${PLUGIN_NAMESPACE}" section, so it adds nothing you can see`;
  if (ui.problem) return `it can't be used: ${ui.problem}`;
  const { page } = readPluginPage(section, ui, readFile);
  for (const s of page?.sample ?? []) s.items = s.items.map(plainIcon);
  const title = isObject(section) ? shownLine(section.title, 60) : undefined;
  const version = typeof manifest.version === 'string' && VERSION_RE.test(manifest.version) ? manifest.version : undefined;
  const description = shownLine(manifest.description, 300);
  const withdrawn = raw.withdrawn === undefined ? undefined : (shownLine(raw.withdrawn, 200) ?? 'It was taken off the list');
  return {
    id,
    by: owner,
    repo: `${owner}/${repoName}`,
    repoId: raw.repoId,
    ownerId: raw.ownerId,
    path,
    commit,
    listedAt,
    files,
    key: versionOf(files),
    name: manifest.name,
    ...(title ? { title } : {}),
    ...(version ? { version } : {}),
    ...(description ? { description } : {}),
    ui,
    ...(page ? { page } : {}),
    ...(withdrawn ? { withdrawn } : {}),
  };
}

/** The directory's list. Throws if it isn't one; an entry that can't be used is only left out. */
export function readIndex(text: string): Listing[] {
  if (Buffer.byteLength(text) > INDEX_MAX_BYTES) throw new Error('the list of plugins is too long');
  const raw = JSON.parse(text) as unknown;
  if (!isObject(raw) || !Array.isArray(raw.plugins)) throw new Error("that isn't a list of plugins");
  const plugins = new Map<string, Listing>();
  const owners = new Map<number, number>();
  for (const e of raw.plugins as unknown[]) {
    if (plugins.size >= MAX_ENTRIES) break;
    try {
      const p = readListing(e);
      if (typeof p === 'string' || plugins.has(p.id)) continue;
      const has = owners.get(p.ownerId) ?? 0;
      if (has >= MAX_AN_OWNER) continue;
      plugins.set(p.id, p);
      owners.set(p.ownerId, has + 1);
    } catch {
      // However it's wrong, only it is left out.
    }
  }
  return [...plugins.values()];
}

/** Why each is blocked: a version by what names it, or everything an owner lists by their number. */
export type Blocked = ReadonlyMap<string | number, string>;

/** What's blocked, from a file of its own: nothing in the list, which strangers fill, can hold it up. */
export function readBlocked(text: string): Blocked {
  const raw = JSON.parse(text) as unknown;
  if (!isObject(raw) || !Array.isArray(raw.blocked)) throw new Error("that isn't a list of blocked plugins");
  const blocked = new Map<string | number, string>();
  for (const b of raw.blocked as unknown[]) {
    if (!isObject(b)) continue;
    const why = shownLine(b.why, 200) ?? 'It was reported as harmful';
    if (typeof b.files === 'string' && SHA_RE.test(b.files)) blocked.set(b.files, why);
    if (Number.isSafeInteger(b.ownerId)) blocked.set(b.ownerId as number, why);
  }
  return blocked;
}
