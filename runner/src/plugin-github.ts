// A plugin read from its public repo on GitHub at one commit, for the list of
// other people's (docs/protocol/plugins.md, "The list's repo"): the list's own
// check and build, and `tb plugin submit`. Everything in it is a stranger's and
// only ever data. Nothing is checked out, unpacked or run, and how much there is
// of it is known, and held to what a plugin can be, before any of it is fetched.
import crypto from 'node:crypto';
import { readAtMost, TooBig } from './plugin-downloads.ts';
import { filesProblem, MAX_FILES, notLimited, readListing, repoParts, type ListedFile, type Listing } from './plugin-listing.ts';
import { ignoredFields } from './plugin-manifest.ts';
import { readPluginPage } from './plugin-page.ts';
import { commandsOf, namesRepoFile, parsePluginUi, PLUGIN_NAMESPACE, shownLine, shownOrCut, uiProblems } from './plugin-ui.ts';

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';
const ANSWER_MAX = 4 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const AT_ONCE = 6;
/** How long all of a plugin's files get. */
const FILES_MS = 5 * 60_000;
/** The most of a file the runner reads from a plugin's folder (readPluginFile), its pictures among them. */
const PLUGIN_FILE_MAX = 1024 * 1024;
const IGNORED_SHOWN = 10;

/** One question to GitHub, answered with at most `most` bytes, and given up on when `signal` says. The only way anything here reaches it. */
export type Ask = (url: string, most: number, signal?: AbortSignal) => Promise<{ status: number; body: Buffer }>;

/**
 * Does `work` in at most `ms`, and stops all it was still asking once it's done,
 * gone wrong or late, so nothing is fetched that nobody will look at.
 */
export async function within<T>(ask: Ask, ms: number, work: (ask: Ask) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const asking: Ask = (url, most, signal) => {
    stop.signal.throwIfAborted();
    return ask(url, most, signal ? AbortSignal.any([stop.signal, signal]) : stop.signal);
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work(asking), new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("It took too long to get from GitHub, so it wasn't waited for")), ms)))]);
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

/** Why a plugin can't be listed, in words for whoever is sharing it to put right. Any other error is GitHub's or ours. */
export class CantList extends Error {}

/** Asks GitHub itself. `token` is only for being let ask more often: nothing here needs to see more than anybody can. */
export const askGitHub =
  (token?: string): Ask =>
  async (url, most, signal) => {
    const api = url.startsWith(`${API}/`);
    if (!api && !url.startsWith(`${RAW}/`)) throw new Error(`${url} isn't GitHub`);
    let res: Response;
    try {
      // A repo that has moved says so with a redirect, which is then said, not followed.
      res = await fetch(url, { redirect: 'manual', signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]), headers: { 'user-agent': 'threadbear', ...(api ? { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) } : {}) } });
    } catch (e) {
      throw new Error(`GitHub didn't answer (${(e as Error).message}). Try again in a few minutes`);
    }
    if (res.ok) return { status: res.status, body: await readAtMost(res, most) };
    await res.body?.cancel();
    return { status: res.status, body: Buffer.alloc(0) };
  };

const address = (base: string, ...parts: string[]) => [base, ...parts.map(encodeURIComponent)].join('/');
const named = (words: unknown) => JSON.stringify(shownLine(words, 80) ?? '');
export const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}${/[.?!]$/.test(words) ? '' : '.'}`;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// What its API says of something: nothing where there's no such thing.
async function look(ask: Ask, url: string): Promise<Record<string, unknown> | 'moved' | undefined> {
  const { status, body } = await ask(url, ANSWER_MAX).catch((e: Error) => {
    throw e instanceof TooBig ? new CantList(`There's too much of it for GitHub to say what's there. A plugin is at most ${MAX_FILES} files`) : e;
  });
  if (status >= 300 && status < 400) return 'moved';
  // No such thing, an empty repo, one taken away, not a commit, or one the law took.
  if ([404, 409, 410, 422, 451].includes(status)) return undefined;
  if (status !== 200) throw new Error(`GitHub answered ${status}${status === 403 || status === 429 ? ', often for being asked too much in an hour' : ''}. Try again in a few minutes`);
  const said: unknown = JSON.parse(body.toString('utf8'));
  if (!isObject(said)) throw new Error('GitHub gave an answer that makes no sense. Try again in a few minutes');
  return said;
}

const api = (repo: string, ...parts: string[]) => address(API, 'repos', ...repo.split('/'), ...parts);

export type Repo = { id: number; /** As GitHub spells it. */ name: string; main: string; owner: { id: number; login: string; person: boolean }; /** What it's a fork of, if it's one: empty when that can't be seen. */ fork?: string };

/** Whose a public repo is. */
export async function repoOn(ask: Ask, repo: string): Promise<Repo> {
  const r = await look(ask, api(repo));
  // What's asked through gh has gone on to where it is now, and only the name there says so.
  if (r === 'moved' || (typeof r?.full_name === 'string' && r.full_name.toLowerCase() !== repo.toLowerCase())) throw new CantList(`There's nothing at github.com/${repo} now: it has moved. Give the name it has now`);
  const owner = r?.owner;
  // Without a token to anything private GitHub says there's none, but should one ever be given.
  if (!r || r.private !== false) throw new CantList(`There's no public repo at github.com/${repo}. Check how its name is spelled. If it's private, making it public shows everything in it, and everything ever committed to it: a repo of the plugin's own shows only the plugin`);
  if (!isObject(owner) || !repoParts(r.full_name) || !Number.isSafeInteger(r.id) || !Number.isSafeInteger(owner.id) || typeof owner.login !== 'string' || typeof r.default_branch !== 'string') throw new Error(`GitHub didn't say whose github.com/${repo} is`);
  return { id: r.id as number, name: r.full_name as string, main: r.default_branch, owner: { id: owner.id as number, login: owner.login, person: owner.type === 'User' }, ...(r.fork === true ? { fork: isObject(r.parent) && repoParts(r.parent.full_name) ? (r.parent.full_name as string) : '' } : {}) };
}

/** An entry in one of git's folders, as git has it. */
export type Item = { path: string; mode: string; sha: string; size: number };

/** What's in one of a repo's folders, by git's id for it, or in all those in it too. */
export async function treeOn(ask: Ask, repo: string, sha: string, deep = false): Promise<Item[]> {
  const r = await look(ask, `${api(repo, 'git', 'trees', sha)}${deep ? '?recursive=1' : ''}`);
  if (!isObject(r) || !Array.isArray(r.tree)) throw new Error(`GitHub didn't say what's in github.com/${repo}`);
  if (r.truncated !== false) throw new CantList('It has too many files for GitHub to list. Keep the plugin in a repo of its own');
  return (r.tree as unknown[]).map((i) => {
    if (!isObject(i) || typeof i.path !== 'string' || typeof i.mode !== 'string' || typeof i.sha !== 'string') throw new Error(`GitHub didn't say what's in github.com/${repo}`);
    return { path: i.path, mode: i.mode, sha: i.sha, size: typeof i.size === 'number' ? i.size : NaN };
  });
}

export const FOLDER = '040000';
const isFile = (mode: string) => mode === '100644' || mode === '100755';

// The top folder of a commit.
async function commitOn(ask: Ask, repo: string, commit: string): Promise<string> {
  const r = await look(ask, api(repo, 'git', 'commits', commit));
  if (!isObject(r) || r.sha !== commit || !isObject(r.tree) || typeof r.tree.sha !== 'string') throw new CantList(`There's no commit ${commit.slice(0, 8)} in github.com/${repo}. Push it there first`);
  return r.tree.sha;
}

/** A file in a folder of a commit, found with one question: `<commit>:<folder>` is git's own name for the folder. */
export async function itemOn(ask: Ask, repo: string, commit: string, at: string): Promise<Item | undefined> {
  const cut = at.lastIndexOf('/');
  return (await treeOn(ask, repo, `${commit}:${at.slice(0, cut)}`)).find((i) => i.path === at.slice(cut + 1));
}

/** Whether a commit can still be had from its repo. One that's moved still gives its files by its old name. */
export async function stillThere(ask: Ask, repo: string, commit: string): Promise<boolean> {
  const r = await look(ask, api(repo, 'git', 'commits', commit));
  return r === 'moved' || r?.sha === commit;
}

// A folder at a time, so a link on the way to it is seen for what it is.
async function itemIn(ask: Ask, repo: string, top: string, at: string): Promise<Item | undefined> {
  let item: Item | undefined = { path: '', mode: FOLDER, sha: top, size: NaN };
  for (const part of at ? at.split('/') : []) {
    if (item.mode !== FOLDER) throw new CantList(`${named(item.path)} isn't a folder in github.com/${repo}: a link or another repo inside it can't be followed`);
    item = (await treeOn(ask, repo, item.sha)).find((i) => i.path === part);
    if (!item) return undefined;
  }
  return item;
}

/** A file's own bytes at a commit, which have to be the very ones git has. */
export async function fileOn(ask: Ask, repo: string, commit: string, at: string, item: Pick<Item, 'sha' | 'size'>): Promise<Buffer> {
  const { status, body } = await ask(address(RAW, ...repo.split('/'), commit, ...at.split('/')), item.size);
  const sha = crypto.createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
  if (status !== 200 || sha !== item.sha) throw new Error(`GitHub didn't give ${named(at)} as it is at ${commit.slice(0, 8)}. Try again in a few minutes`);
  return body;
}

export type Place = { repo: string; /** Its folder there: empty for the top. */ path: string; commit: string };

/**
 * The entry for the plugin at `place`, worked out from GitHub alone. `problems`
 * is what its author should put right that a runner would only leave out, and
 * `notes` what's ignored with no harm to anybody. Throws CantList for one no
 * runner could use. Its `listedAt` is `now`.
 */
export async function pluginOn(ask: Ask, repo: Repo, place: Pick<Place, 'path' | 'commit'>, id: string, now: number): Promise<{ entry: Record<string, unknown>; listing: Listing; problems: string[]; notes: string[] }> {
  const { path, commit } = place;
  const top = await commitOn(ask, repo.name, commit);
  // A commit in any fork of a repo can be had through the repo itself, so being
  // there says nothing of whose it is. Its main branch only its owner moves.
  // The second page, of one commit each, leaves out every changed file.
  const on = await look(ask, `${api(repo.name, 'compare', `${commit}...${repo.main}`)}?per_page=1&page=2`);
  if (!isObject(on) || (on.status !== 'ahead' && on.status !== 'identical')) throw new CantList(`Commit ${commit.slice(0, 8)} isn't on ${shownLine(repo.main, 60)}, the main branch of github.com/${repo.name}. Merge it there first`);
  const folder = await itemIn(ask, repo.name, top, path);
  if (!folder) throw new CantList(`There's no folder ${named(path)} in github.com/${repo.name} at ${commit.slice(0, 8)}`);
  if (folder.mode !== FOLDER) throw new CantList(`${named(path)} isn't a folder in github.com/${repo.name}`);

  const items = (await treeOn(ask, repo.name, folder.sha, true)).filter((i) => i.mode !== FOLDER);
  const odd = items.find((i) => !isFile(i.mode));
  if (odd) throw new CantList(`${named(odd.path)} is ${odd.mode === '120000' ? 'a link' : odd.mode === '160000' ? 'another repo (a submodule)' : 'no ordinary file'}, and a plugin on the list is ordinary files only`);
  const listed = (i: Item, sha256: string): ListedFile => ({ path: i.path, size: i.size, sha256, ...(i.mode === '100755' ? { exec: true } : {}) });
  // All but what's in them is known by now, so nothing's fetched of one that can't be listed.
  const known = items.map((i) => listed(i, '0'.repeat(64)));
  const bad = filesProblem(known) ?? notLimited(known);
  if (bad) throw new CantList(sentence(bad) + (path || !/plugin\.json|over \d+ files/.test(bad) ? '' : ' If the plugin is in a folder of the repo, say which as "path".'));

  const bytes = new Map<string, Buffer>();
  const todo = [...items];
  await within(ask, FILES_MS, (ask) => {
    const one = async () => {
      for (let i = todo.shift(); i; i = todo.shift()) bytes.set(i.path, await fileOn(ask, repo.name, commit, path ? `${path}/${i.path}` : i.path, i));
    };
    return Promise.all(Array.from({ length: AT_ONCE }, one));
  });

  const manifest = manifestOf(bytes.get('plugin.json')!);
  const section = sectionOf(manifest);
  const text: Record<string, string> = {};
  for (const rel of new Set(['plugin.json', section?.ui, section?.page])) {
    const had = typeof rel === 'string' ? bytes.get(rel) : undefined;
    if (!had) continue;
    text[rel as string] = had.toString('utf8');
    if (!Buffer.from(text[rel as string]!).equals(had)) throw new CantList(`${named(rel)} isn't plain text (UTF-8)`);
  }
  const entry = {
    id,
    repo: repo.name,
    repoId: repo.id,
    ownerId: repo.owner.id,
    ...(path ? { path } : {}),
    commit,
    listedAt: new Date(now).toISOString().replace(/\.\d+Z$/, 'Z'),
    files: items.map((i) => listed(i, crypto.createHash('sha256').update(bytes.get(i.path)!).digest('hex'))),
    text,
  };
  const listing = readListing(entry);
  if (typeof listing === 'string') throw new CantList(sentence(listing));

  // The list has only the words of it. The rest is looked at here, as the runner will once it has it.
  const readFile = (rel: string) => {
    const b = bytes.get(rel);
    return !b ? { error: "isn't one of its files" } : b.length > PLUGIN_FILE_MAX ? { error: 'is over 1 MB' } : { bytes: b };
  };
  const ui = parsePluginUi(section, readFile);
  const problems = [...(ui.problem ? [ui.problem] : []), ...uiProblems(ui)];
  // In one line, as there can be hundreds, and the count first, as names can be long.
  const ignored = ignoredFields(manifest);
  const more = ignored.length - IGNORED_SHOWN;
  const notes = ignored.length ? [`Nothing reads ${ignored.length === 1 ? 'this field' : `these ${ignored.length} fields`} in its plugin.json: ${ignored.slice(0, IGNORED_SHOWN).map((k) => JSON.stringify(shownOrCut(k, 40))).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`] : [];
  for (const words of commandsOf(ui)) {
    const own = namesRepoFile(words, path);
    if (own) problems.push(`A command runs ${own}, one of the plugin's own files, which isn't supported yet.`);
  }
  if (!listing.description) problems.push('Say what it\'s for in one line: "description" in its plugin.json.');
  if (manifest.version !== undefined && !listing.version) notes.push('The "version" in its plugin.json isn\'t shown, as it isn\'t a plain one like "1.2.0".');
  const { problems: onPage } = readPluginPage(section, ui, readFile, (rel) => (bytes.has(rel) ? `${RAW}/${repo.name}/${commit}/${path}/${rel}` : undefined));
  problems.push(...onPage);
  return { entry, listing, problems, notes };
}

// What a plugin.json says, or nothing for one that isn't one: readListing says so.
function manifestOf(bytes: Buffer): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(bytes.toString('utf8'));
    return isObject(raw) ? raw : {};
  } catch {
    return {};
  }
}

function sectionOf({ extensions: all }: Record<string, unknown>): Record<string, unknown> | undefined {
  const ours = isObject(all) && Object.hasOwn(all, PLUGIN_NAMESPACE) ? all[PLUGIN_NAMESPACE] : undefined;
  return isObject(ours) ? ours : undefined;
}

/** A file a pull request changes, and the name it had before, if that was another. */
export type Changed = { path: string; from?: string; status: string };

/** The files a pull request changes, from the commit it started at to its own: at most the first 300. */
export async function changedOn(ask: Ask, repo: string, from: string, to: string): Promise<Changed[]> {
  const r = await look(ask, `${api(repo, 'compare', `${from}...${to}`)}?per_page=1`);
  if (!isObject(r) || !Array.isArray(r.files)) throw new Error("GitHub didn't say what the pull request changes");
  return (r.files as unknown[]).map((f) => {
    if (!isObject(f) || typeof f.filename !== 'string') throw new Error("GitHub didn't say what the pull request changes");
    return { path: f.filename, ...(typeof f.previous_filename === 'string' ? { from: f.previous_filename } : {}), status: String(f.status) };
  });
}
