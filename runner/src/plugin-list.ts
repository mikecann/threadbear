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
import { CantList, changedOn, fileOn, itemOn, pluginOn, repoOn, sentence, stillThere, within, type Ask, type Changed, type Place, type Repo } from './plugin-github.ts';
import { COMMIT_RE, INDEX_MAX_BYTES, listingUrl, MAX_AN_OWNER, MAX_ENTRIES, pathProblem, readBlocked, readIndex, readListing, repoParts, type Blocked, type Listing } from './plugin-listing.ts';
import { shownLine, type PluginContribution, type PluginReach, type PluginUi } from './plugin-ui.ts';
import { vouching } from './plugin-vouch.ts';
import { cutWhole } from './safe-cut.ts';

const LISTING_MAX = 4 * 1024;
const LISTING_AT = /^plugins\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9][a-z0-9.-]{0,63})\.json$/;
const AS_IT_IS = "plugins/<owner>/<name>.json, in small letters: the repo's owner, and the name in its plugin.json";

/** Where a listing says its plugin is. `withdrawn`, why, takes it off the list and tells the people who have it. */
type ListingFile = Place & { withdrawn?: string };

/** What's made here from the listings, on a branch of its own, and never by a pull request: when each was listed, and whose it was, is kept only there. */
export const MADE = ['index.json', 'site.json'];

/** The file that lists a plugin, as `tb plugin submit` writes it. */
export const listingText = ({ repo, path, commit }: Place) => `${JSON.stringify({ repo, ...(path ? { path } : {}), commit }, null, 2)}\n`;
export const listingAt = (id: string) => `plugins/${id}.json`;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const bare = (json: string) => json.replace(/\s+/g, '');

// What a listing's file says, or what's wrong with it.
export function readListingFile(text: string | undefined): ListingFile | string {
  if (text === undefined || text.length > LISTING_MAX) return `It isn't a file of plain text (UTF-8) of at most ${LISTING_MAX / 1024} KB.`;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return `It isn't JSON: ${shownLine((e as Error).message, 120)}.`;
  }
  if (!isObject(raw)) return 'It isn\'t a JSON object, like { "repo": "owner/name", "commit": "…" }.';
  const odd = Object.keys(raw).find((k) => !['repo', 'path', 'commit', 'withdrawn'].includes(k));
  if (odd !== undefined) return `Take out ${JSON.stringify(shownLine(odd, 40) ?? '')}: everything but where the plugin is comes from the plugin itself.`;
  // What's read of it is all that's shown before it goes in, just as it is: the first of two by one name is read by nobody.
  if (bare(JSON.stringify(raw)) !== bare(text)) return 'Say each thing once, and as plain words: something is in it twice, or is written with \\ codes.';
  const { repo, commit } = raw;
  const parts = repoParts(repo);
  if (!parts) return '"repo" is the plugin\'s repo on GitHub, like "owner/name".';
  if (typeof commit !== 'string' || !COMMIT_RE.test(commit)) return '"commit" is the whole id of a commit: 40 small letters and numbers, not a branch or a tag.';
  const bad = raw.path === undefined ? undefined : pathProblem(raw.path);
  if (bad) return `"path" is the plugin's folder in the repo, like "tools/my-plugin", and is left out for the top of it. ${sentence(bad)}`;
  const withdrawn = shownLine(raw.withdrawn, 200);
  if (raw.withdrawn !== undefined && (!withdrawn || bare(withdrawn) !== bare(raw.withdrawn as string))) return '"withdrawn" says why in a few words: 200 letters at most, and none that can\'t be seen.';
  return { repo: parts.join('/'), path: (raw.path as string | undefined) ?? '', commit, ...(withdrawn ? { withdrawn } : {}) };
}

/** An entry as the list has it: the very words, and what they're read as. */
type Had = { raw: Record<string, unknown>; listing: Listing };
/** The list: its listings, what was last made of them, and who or what is blocked. */
export type ListFolder = { files: { path: string; text?: string }[]; had: Map<string, Had>; blocked: Blocked };

/**
 * Reads the list from its main branch, checked out, and from a folder with what was last built.
 * No such folder is a first build. Throws for an index.json or blocked.json that can't be read:
 * making a list without them would lose when each was listed, or show a blocked one.
 */
export function readListFolder(dir: string, built: string): ListFolder {
  const at = (name: string) => path.join(dir, name);
  const reading = <T>(where: string, name: string, branch: string, read: (text: string) => T): T => {
    try {
      return read(fs.readFileSync(path.join(where, name), 'utf8'));
    } catch (e) {
      throw new Error(`${name} on the ${branch} branch can't be read (${(e as Error).message}). Put back the last one that could`);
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
  return { files, had: fs.existsSync(built) ? reading(built, 'index.json', 'built', (text) => readEntries(text, { every: true })) : new Map(), blocked: reading(dir, 'blocked.json', 'main', readBlocked) };
}

/** What an index.json has in it, by id. With `every`, one in it that can't be read is an error, as it would only go missing. */
export function readEntries(text: string, { every = false } = {}): ListFolder['had'] {
  const all = JSON.parse(text) as unknown;
  if (!isObject(all) || !Array.isArray(all.plugins)) throw new Error("it isn't a list of plugins");
  const had: ListFolder['had'] = new Map();
  for (const e of all.plugins as unknown[]) {
    const listing = readListing(e);
    if (typeof listing !== 'string') had.set(listing.id, { raw: e as Record<string, unknown>, listing });
    else if (every) throw new Error(`${(isObject(e) && shownLine(e.id, 80)) || 'one in it'}: ${listing}`);
  }
  return had;
}

const samePlace = (f: Place, p: Place) => f.repo.toLowerCase() === p.repo.toLowerCase() && f.path === p.path && f.commit === p.commit;

// ---- A pull request to it ----

type Author = { id: number; login: string };
/** What a pull request changes, and who it's from, by GitHub's number. `of` is how many files it says it changes. */
export type Change = { author: Author; of: number; files: (Changed & { mode?: string; text?: string })[] };

/** What a pull request has wrong that whoever sent it can put right, and what the person who lets it in should know first. */
type Verdict = { fix: string[]; person: string[] };
/** And what it was that was looked at, as the list would have it: a plugin and its repo, or why one's being taken off. */
export type Checked = Verdict & { id?: string; listing?: Listing; repo?: Repo; withdrawn?: string };

const ENTRY_MS = 2 * 60_000;
const NAMED_MAX = 20;
const fix = (...words: string[]): Verdict => ({ fix: words, person: [] });
const person = (...words: string[]): Verdict => ({ fix: [], person: words });

/** What the pull request in a GitHub Actions event changes. It's read from GitHub at the event's own commit, never checked out. */
export async function changeOf(event: unknown, ask: Ask): Promise<Change> {
  const pr = isObject(event) && isObject(event.pull_request) ? event.pull_request : {};
  const repo = isObject(event) && isObject(event.repository) ? event.repository.full_name : undefined;
  const sha = (side: unknown) => (isObject(side) && typeof side.sha === 'string' && COMMIT_RE.test(side.sha) ? side.sha : undefined);
  const [from, to] = [sha(pr.base), sha(pr.head)];
  const author = isObject(pr.user) ? pr.user : {};
  if (typeof repo !== 'string' || !repoParts(repo) || !from || !to || !Number.isSafeInteger(author.id) || !Number.isSafeInteger(pr.changed_files)) throw new Error("that isn't a pull request's event");
  const changed = await changedOn(ask, repo, from, to);
  const files: Change['files'] = [];
  for (const f of changed) {
    // Any more than one is refused by name alone, and so is a name that's no listing's.
    const item = changed.length === 1 && f.from === undefined && f.status !== 'removed' && LISTING_AT.test(f.path) ? await itemOn(ask, repo, to, f.path) : undefined;
    const bytes = item?.mode === '100644' && item.size <= LISTING_MAX ? await fileOn(ask, repo, to, f.path, item) : undefined;
    const text = bytes?.toString('utf8');
    // Only words that are the very bytes, as those are what goes in.
    files.push({ ...f, ...(item ? { mode: item.mode } : {}), ...(text !== undefined && Buffer.from(text).equals(bytes!) ? { text } : {}) });
  }
  return { author: { id: author.id as number, login: shownLine(author.login, 40) ?? '?' }, of: pr.changed_files as number, files };
}

const ONE = 'A pull request changes one listing file and nothing else.';
const quoted = (at: string) => JSON.stringify(shownLine(at, 120) ?? '');

/** Whether a pull request can go in. Throws when GitHub can't be asked, which is nobody's fault. */
export async function checkChange({ author, of, files }: Change, list: ListFolder, ask: Ask): Promise<Checked> {
  // GitHub names the first 300 at most, and one it left out could be anything.
  if (of !== files.length) return fix(`It changes ${of} files, and GitHub says which for only ${files.length}, so it can't be checked. ${ONE}`);
  const [f] = files;
  if (!f) return fix(`It changes nothing. ${ONE}`);
  if (files.length > 1 || f.from !== undefined || !f.path.startsWith('plugins/') || !['added', 'copied', 'modified', 'changed', 'removed'].includes(f.status)) {
    const all = files.slice(0, NAMED_MAX).map((x) => `${quoted(x.path)}${x.from === undefined ? '' : ` (it was ${quoted(x.from)})`}${x.status === 'removed' ? ' (taken away)' : ''}`);
    const made = files.some((x) => MADE.includes(x.path) || MADE.includes(x.from ?? ''));
    return fix(`${ONE} Send one for each plugin.${made ? ` ${MADE.join(' and ')} are made from the listings once they're in.` : ''} This one changes ${all.join(', ')}${files.length > NAMED_MAX ? ` and ${files.length - NAMED_MAX} more` : ''}.`);
  }
  const [, owner, name] = LISTING_AT.exec(f.path) ?? [];
  if (!owner || !name) return fix(`${quoted(f.path)} isn't where a listing goes. It's ${AS_IT_IS}.`);
  if (f.status === 'removed') return fix('To take a plugin off the list, add "withdrawn", with why, to its file and leave the file there. Then the people who have it are told.');
  if (f.mode !== undefined && f.mode !== '100644') return fix(`${f.path} has to be an ordinary file, not a link or a program.`);
  const said = readListingFile(f.text);
  if (typeof said === 'string') return fix(`${f.path}: ${said}`);
  const its = said.repo.split('/')[0]!.toLowerCase();
  if (its !== owner) return fix(`${f.path} is in the wrong folder: what's in github.com/${said.repo} goes in plugins/${its}/.`);
  return { id: `${owner}/${name}`, ...(await checkListing(said, `${owner}/${name}`, author, list, ask)), ...(said.withdrawn === undefined ? {} : { withdrawn: said.withdrawn }) };
}

/**
 * Whether a listing can go in, and the plugin as the list would have it. The
 * same for `tb plugin submit`, before there's any pull request: `author` is then
 * who gh is signed in as, or nobody yet.
 */
export async function checkListing(said: Place & { withdrawn?: string }, id: string, author: Author | undefined, list: ListFolder, ask: Ask): Promise<Checked> {
  const had = list.had.get(id);
  try {
    if (said.withdrawn !== undefined) return withdrawing(author, said, id, list);
    return await within(ask, ENTRY_MS, async (ask) => {
      const repo = await repoOn(ask, said.repo);
      const { owner } = repo;
      // By GitHub's number, as a name can be somebody else's by now.
      if (owner.person && author && owner.id !== author.id) return fix(`The repo github.com/${repo.name} belongs to ${owner.login}, and this is from ${author.login}. Only the owner of a repo can list what's in it.`);
      const other = notAsListed(repo, had);
      if (other) return fix(other);
      if (othersOf(list, owner.id, id) >= MAX_AN_OWNER) return fix(`${owner.login} has ${MAX_AN_OWNER} plugins on the list, which is the most one owner can have.`);
      const { entry, listing, problems, notes } = await pluginOn(ask, repo, said, id, 0);
      const room = new Room();
      for (const [its, e] of list.had) room.put(its, e, true);
      if (!room.put(id, { raw: entry, listing })) problems.push(NO_ROOM);
      return { fix: problems, person: [...whose(repo, list), ...blockedAs(listing, list), ...vouching(listing), ...notes], listing, repo };
    });
  } catch (e) {
    if (e instanceof CantList) return fix(sentence(e.message));
    throw e;
  }
}

// Who could be speaking for somebody else. GitHub doesn't say in public who may
// speak for an organisation, and being one of its members, which can be public,
// isn't that. And anybody can list a plugin of somebody else's from their own copy of it.
function whose({ name, owner, fork }: Repo, list: ListFolder): string[] {
  const out: string[] = [];
  if (!owner.person) out.push(`The repo github.com/${name} belongs to an organisation, and GitHub doesn't say in public who may share what's in it. A person asks ${owner.login} first.`);
  if (fork !== undefined) out.push(`The repo github.com/${name} is a fork of ${fork ? `github.com/${fork}` : 'a repo nobody can see'}, so a person looks at whose plugin it is.`);
  const blocked = list.blocked.get(owner.id);
  if (blocked !== undefined) out.push(`What ${owner.login} lists is blocked: ${sentence(blocked)}`);
  return out;
}

// A name can be somebody else's by now, and a runner gives nobody who has the plugin anything from another repo than the one it's from.
function notAsListed({ id, name, owner }: Repo, had: Had | undefined): string | undefined {
  if (!had || (had.listing.repoId === id && had.listing.ownerId === owner.id)) return undefined;
  const what = had.listing.ownerId === owner.id ? "isn't the repo that was listed, only its name" : 'has another owner than when this was listed';
  return `The repo github.com/${name} ${what}, so the people who have the plugin would get nothing from it. Give the plugin another name in its plugin.json, and list it as a new one.`;
}

function blockedAs(p: Listing, list: ListFolder): string[] {
  const why = list.blocked.get(p.key);
  return why === undefined ? [] : [`This version is blocked: ${sentence(why)}`];
}

// Its repo may be gone by now, which can be why: what was listed says whose it was.
function withdrawing(author: Author | undefined, said: ListingFile, id: string, list: ListFolder): Verdict {
  const had = list.had.get(id)?.listing;
  const was = mergedOf(list).get(id) ?? had;
  if (!was) return fix("It isn't on the list, so there's nothing to withdraw.");
  if (typeof was === 'string' || !samePlace(said, was)) return fix('To take it off the list, only add "withdrawn" and leave the rest as it was.');
  if (had && had.ownerId === author?.id) return fix();
  return person(`${had ? `${had.by} listed ${id}` : `${id} hasn't been built yet, so whose it is isn't known`}, and this pull request to take it off is from ${author?.login ?? 'somebody else'}.`);
}

// What's merged, by id, which can be newer than what's built: what each file says, or what's wrong with it.
const mergedOf = (list: ListFolder) => new Map(list.files.flatMap((f) => (LISTING_AT.test(f.path) ? [[f.path.slice('plugins/'.length, -'.json'.length), readListingFile(f.text)] as const] : [])));

// How many others an owner has, those merged and not built yet too, but none that's been taken off.
function othersOf(list: ListFolder, ownerId: number, id: string): number {
  const merged = mergedOf(list);
  const theirs = new Set([...merged.keys()].filter((its) => its.split('/')[0] === id.split('/')[0]));
  for (const [its, { listing }] of list.had) if (listing.ownerId === ownerId) theirs.add(its);
  theirs.delete(id);
  return [...theirs].filter((its) => {
    const now = merged.get(its) ?? list.had.get(its)?.listing;
    return typeof now === 'string' || now?.withdrawn === undefined;
  }).length;
}

// ---- Room ----

/** The longest site.json the website reads (LIST_MAX_BYTES in site/plugin-list.mjs). */
const SITE_MAX_BYTES = 4 * 1024 * 1024;
// Kept back from new ones, so that taking one off, which adds why, always fits.
const KEPT_BACK = 512 * 1024;
const NO_ROOM = "There's no room for it: the list is as long as the app or the website reads. It can go in once there is.";

const bytesOf = (line: unknown) => Buffer.byteLength(JSON.stringify(line)) + 2;

// What both files hold, by what they come to in bytes, as that's what the app
// and the website stop at. Over it they'd read none of the list, old or new.
class Room {
  private readonly sizes = new Map<string, { index: number; site: number }>();
  private index = Buffer.byteLength(lines([]));
  private site = this.index;

  /** Puts one in, or in place of the one it had, and whether it did. `must`: it's on the list already. */
  put(id: string, { raw, listing }: Had, must = false): boolean {
    const was = this.sizes.get(id) ?? { index: 0, site: 0 };
    const is = { index: bytesOf(raw), site: listing.withdrawn ? 0 : bytesOf(siteEntry(listing)) };
    const index = this.index - was.index + is.index;
    const site = this.site - was.site + is.site;
    const fits = (to: number, most: number, more: number) => more <= 0 || to <= most - KEPT_BACK;
    if (!must && !(fits(index, INDEX_MAX_BYTES, is.index - was.index) && fits(site, SITE_MAX_BYTES, is.site - was.site) && (this.sizes.has(id) || this.sizes.size < MAX_ENTRIES))) return false;
    this.index = index;
    this.site = site;
    this.sizes.set(id, is);
    return true;
  }
}

// ---- What's made from it ----

/** The two files, and what's wrong with any listing that isn't in them as it asks to be, or that nobody can add now. */
export type Made = { index: string; site: string; left: string[] };
/** `look`: whether to ask if what's on it can still be had. The rest is how long it may take over one new or changed listing, and over them all. */
export type BuildHow = { look?: boolean; entryMs?: number; allMs?: number };

const ALL_MS = 12 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
// GitHub answers a run 1,000 questions an hour, and this is one each.
const LOOKED_AT_MAX = 300;

/**
 * Makes both files from the listings. What's on it already is settled first,
 * with nothing asked of GitHub, so neither a deleted repo nor GitHub having
 * trouble takes anything off the list. Then newer versions, then new ones, each
 * by itself: one that's wrong, slow or too much is left out, or stays as it was.
 */
export async function buildList(list: ListFolder, ask: Ask, now: number, { look = false, entryMs = ENTRY_MS, allMs = ALL_MS }: BuildHow = {}): Promise<Made> {
  const until = performance.now() + allMs;
  const left: string[] = [];
  const entries = new Map<string, Had>();
  const room = new Room();
  const todo: { id: string; said: ListingFile; had?: Had }[] = [];
  const stays = (had: Had | undefined) => (!had ? '' : had.listing.withdrawn ? ' It stays withdrawn.' : ' The version before it is still listed.');
  for (const f of list.files) {
    const id = LISTING_AT.exec(f.path)?.slice(1).join('/');
    if (!id) {
      left.push(`${shownLine(f.path, 80)}: it isn't where a listing goes (${AS_IT_IS}).`);
      continue;
    }
    const had = list.had.get(id);
    const said = readListingFile(f.text);
    const settled = had && typeof said !== 'string' ? asItWas(said, had) : undefined;
    // Taken off before it was ever built, so nobody has it to be told.
    if (!had && typeof said !== 'string' && said.withdrawn !== undefined) continue;
    if (typeof said === 'string') left.push(`${id}: ${said}${stays(had)}`);
    else if (!settled) todo.push({ id, said, ...(had ? { had } : {}) });
    const entry = settled ?? had;
    if (entry) {
      entries.set(id, entry);
      room.put(id, entry, true);
    }
  }

  for (const { id, said, had } of todo.sort((a, b) => Number(Boolean(b.had)) - Number(Boolean(a.had)))) {
    const ms = Math.min(entryMs, until - performance.now());
    if (ms <= 0) {
      left.push(`${id}: there was no time left for it. The next run tries it again.${stays(had)}`);
      continue;
    }
    try {
      const entry = await within(ask, ms, (ask) => fetched(id, said, had, ask, now));
      const { ownerId } = entry.listing;
      const others = [...entries].filter(([its, e]) => its !== id && e.listing.ownerId === ownerId && !e.listing.withdrawn).length;
      if (others >= MAX_AN_OWNER) throw new CantList(`its owner has ${MAX_AN_OWNER} plugins on the list, which is the most one can have`);
      if (!room.put(id, entry)) throw new CantList(NO_ROOM);
      entries.set(id, entry);
    } catch (e) {
      left.push(`${id}: ${sentence((e as Error).message)}${stays(had)}`);
    }
  }
  if (look) left.push(...(await goneFrom([...entries.values()].filter((e) => list.had.get(e.listing.id) === e), list, ask, now, until)));

  if (list.had.size && !entries.size) throw new Error(`there would be nothing on the list, and there were ${list.had.size}. Put back the files in plugins/`);
  const index = lines([...entries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, e]) => e.raw));
  // As a runner will, every one: it passes over what it can't read without a word. Room and the rest have seen to it that it can.
  const read = readIndex(index);
  if (read.length !== entries.size) throw new Error(`a runner would read ${read.length} of the ${entries.size} plugins in this index.json, so it isn't used`);
  const shown = read.filter((p) => !p.withdrawn && !list.blocked.has(p.key) && !list.blocked.has(p.ownerId)).sort((a, b) => b.listedAt - a.listedAt || (a.id < b.id ? -1 : 1));
  const site = shown.map(siteEntry);
  // Only should Threadbear's own words for what they do have got longer since they went in.
  let bytes = Buffer.byteLength(lines(site));
  while (bytes > SITE_MAX_BYTES) {
    const last = site.pop()!;
    bytes -= bytesOf(last);
    left.push(`${last.id}: there's no room for it on the website, which reads at most ${SITE_MAX_BYTES / 1024 / 1024} MB. It's still in the app.`);
  }
  return { index, site: lines(site), left };
}

// One on the list that needs nothing of GitHub: it's as it was, or it's off, whatever became of its repo.
function asItWas(said: ListingFile, had: Had): Had | undefined {
  if (said.withdrawn !== undefined) return reread({ ...had.raw, withdrawn: said.withdrawn });
  return samePlace(said, had.listing) && !had.listing.withdrawn ? had : undefined;
}

async function fetched(id: string, said: ListingFile, had: Had | undefined, ask: Ask, now: number): Promise<Had> {
  const repo = await repoOn(ask, said.repo);
  const other = notAsListed(repo, had);
  if (other) throw new CantList(other);
  const { entry, listing, problems } = await pluginOn(ask, repo, said, id, now);
  if (problems.length) throw new CantList(problems.join(' '));
  // People's three days start when a version is listed, so the same files at another commit don't start
  // them again. One that was off starts them: they could have gone by with nobody able to see it.
  return had?.listing.key === listing.key && !had.listing.withdrawn ? reread({ ...entry, listedAt: had.raw.listedAt }) : { raw: entry, listing };
}

// Which of these can't be had any more. That's for a person to say of each, as
// GitHub could be wrong for a while, and nobody who has one needs its repo. Not
// more than so many a day, so each has its turn.
async function goneFrom(all: Had[], { blocked }: ListFolder, ask: Ask, now: number, until: number): Promise<string[]> {
  const on = all.map((e) => e.listing).filter((p) => !p.withdrawn && !blocked.has(p.key) && !blocked.has(p.ownerId)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const first = on.length > LOOKED_AT_MAX ? (Math.floor(now / DAY_MS) * LOOKED_AT_MAX) % on.length : 0;
  const gone: string[] = [];
  const turn = [...on.slice(first), ...on.slice(0, first)].slice(0, LOOKED_AT_MAX);
  for (const [n, p] of turn.entries()) {
    try {
      if (performance.now() > until) throw new Error("there's no time left");
      if (!(await stillThere(ask, p.repo, p.commit))) gone.push(`${p.id}: ${p.commit.slice(0, 8)} in github.com/${p.repo} can't be had any more, so nobody new can add it. It's still listed. To take it off, add "withdrawn", with why, to its file.`);
    } catch (e) {
      // Which says nothing of any of them, and whoever reads this would take silence for them all being there.
      gone.push(`Only ${n} of ${turn.length} were looked at, to see if they can still be had: ${sentence((e as Error).message)}`);
      break;
    }
  }
  return gone;
}

const stamp = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');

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
// As many as the website takes, and as long (readPlugin in site/plugin-list.mjs): one with more isn't shown at all.
const REACH_MAX = 100;
const REACH_LINE_MAX = 4000;

/** A plugin as the website has it: its author's words and ours for what it does, all of it only ever text. */
export type SiteEntry = { id: string; by: string; title: string; line: string; adds: string[]; reach: string[]; icon?: string; color?: string; find: string; listedAt: string; url: string };

// A tile's colours by their names (plugin-page.ts). The website is light, so these are brighter than the app's.
const COLORS: Record<string, string> = { blue: '#3f7ae0', green: '#2f9a62', orange: '#c27a16', pink: '#d93f72', purple: '#7a5bd0', red: '#cf4a3c', teal: '#23858c', grey: '#6b6f76' };

const cut = (words: string, most: number) => (words.length > most ? `${cutWhole(words, most - 1).trimEnd()}…` : words);

function siteEntry(p: Listing): SiteEntry {
  const adds = addsLines(p.ui);
  const all = reachLines(p.ui.reach);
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
    find: wordsOf([title, p.name, p.description, ...partsOf(p.ui).map((c) => c.title), ...adds, p.page?.about, ...(p.page?.use ?? []).map((u) => u.text), ...(p.page?.how ?? []), p.by, ...reach]),
    listedAt: stamp(p.listedAt),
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

export const partsOf = (ui: PluginUi) => ui.contributions.filter((c) => !c.off);
/** What it adds, in Threadbear's words. */
export const addsLines = (ui: PluginUi) => [...new Set(partsOf(ui).flatMap((c) => addsLine(c) ?? []))];

function addsLine(c: PluginContribution): string | undefined {
  switch (c.kind) {
    case 'button': return 'A button above the message box';
    case 'panel': return c.app ? "A panel that's always there" : 'A panel in a thread';
    case 'afterTurn': return 'A check after each turn';
    case 'section': return 'A section in the thread list';
    case 'other': return undefined;
  }
}

/**
 * What the app lists before you turn one on (reachOf), in fewer words for the
 * website, and there without the two that only say where it shows, which `adds`
 * has. `whole`: every one, in the app's own words, which name the button.
 * Two that aren't the same there never look it here, and one that's cut says so.
 */
export function reachLines(all: readonly PluginReach[], whole = false): string[] {
  const shown = new Map(all.filter((r) => whole || (r.kind !== 'section' && r.kind !== 'appPanel')).map((r) => [`${r.text}\n${r.code ?? ''}`, r]));
  const times = new Map<string, number>();
  const short = (r: PluginReach) => (whole ? undefined : shortLine(r)) ?? wholeLine(r);
  for (const r of shown.values()) times.set(short(r), (times.get(short(r)) ?? 0) + 1);
  const out = new Set<string>();
  for (const r of shown.values()) {
    const line = cutHere(times.get(short(r)) === 1 ? short(r) : wholeLine(r));
    let its = line;
    for (let n = 2; out.has(its); n++) its = `${line} (number ${n} that starts like this)`;
    out.add(its);
  }
  return [...out];
}

// Said whole, or how much of it isn't there.
function cutHere(line: string): string {
  if (line.length <= REACH_LINE_MAX) return line;
  const some = cutWhole(line, REACH_LINE_MAX - 150).trimEnd();
  return `${some}… (cut here, with ${(line.length - some.length).toLocaleString('en-US')} characters more, which Threadbear shows you)`;
}

// The commands a project runs, in fewer words than the app has. What else there is to say of them, `adds` does.
function shortLine(r: PluginReach): string | undefined {
  switch (r.kind) {
    case 'run': return `Runs ${r.code} in the project, by itself`;
    case 'serve': return `Runs ${r.code} in the project, when you press Start`;
    case 'serveAll': return `Runs ${r.code} once for every thread, in no project, when you press Start`;
    case 'press': return `Runs ${r.code} in the project, when you press its button`;
    default: return undefined;
  }
}

// The app's own words, which there come after "It can": "Show links to", "Talk to this site by itself, and send it".
function wholeLine(r: PluginReach): string {
  const text = r.text
    .replace(/^(Add|Run|Read|See|Show|Talk|Send|Open|Ask|Start)\b/, '$1s')
    .replace(/^Reads and change\b/, 'Reads and changes')
    // Not in a name of its author's, which is in quotes.
    .replace(/“[^”]*”|, and (send|tell|leave)\b/g, (all: string, verb?: string) => (verb ? `, and ${verb}s` : all));
  return shownLine(`${text}${r.kind === 'page' ? ',' : ''} ${r.code ?? ''}`, Infinity) ?? '';
}
