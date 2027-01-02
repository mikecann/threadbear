// `tb plugin submit <folder>`: asking for a plugin of yours to be on the public
// list (docs/protocol/plugins.md, "The list's repo"). It's posting in public
// under your name, so by itself it only says what would be seen and sent, and
// `--yes` is what sends it. It goes by the list's own check (checkListing),
// asked as anybody would be, so what passes here passes there, and a repo only
// you can see is found out now.
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseGithubRepoUrl } from './github-pr.ts';
import { repoTop } from './module-scan.ts';
import { askGitHub, CantList, sentence, type Ask, type Place } from './plugin-github.ts';
import { checkListing, listingAt, listingText, readEntries, type ListFolder } from './plugin-list.ts';
import { LIST_FILES, LIST_REPO, listingUrl, MAX_BYTES, MAX_FILES, readBlocked, type Listing } from './plugin-listing.ts';
import { privateThings, type Me } from './plugin-private.ts';
import { trueName } from './plugin-suggestions.ts';
import { shownLine } from './plugin-ui.ts';
import { shellWord } from './plugin-words.ts';
import { untrustedGitRunSync, type UntrustedGitOptions } from './safe-git.ts';

const GH_TIMEOUT_MS = 30_000;
const SHOWN_MAX = 20;
/** How often a fork that was only just made is asked for, and how long between. */
const FORK_TRIES = 15;
const FORK_WAIT_MS = 2_000;
/** How many names it tries for its branch, should others be taken. */
const BRANCH_TRIES = 20;

/** Runs `gh` with these words, and `input` typed in. */
export type Gh = (args: string[], input?: string) => Promise<{ ok: boolean; out: string; err: string }>;
/** What it reaches, and whose computer it's on: all of it a test's own in a test. */
export type SubmitDeps = Me & { ask: Ask; gh: Gh; wait: (ms: number) => Promise<unknown> };

export const submitDeps = (): SubmitDeps => ({ ask: askGitHub(), gh: runGh, wait: sleep, home: os.homedir(), computers: computerNames(), has: (p) => fs.existsSync(p) });

export const runGh: Gh = (args, input) =>
  new Promise((resolve) => {
    const child = execFile('gh', args, { timeout: GH_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }, (err, out, said) => {
      const missing = (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
      resolve({ ok: !err, out, err: missing ? "gh, GitHub's own command, isn't installed" : said || err?.message || '' });
    });
    // It may be gone before it has read any.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });

// What this computer is called: on the network, and on a Mac to its owner.
function computerNames(): string[] {
  const names = [os.hostname().replace(/\..*$/, '')];
  for (const which of process.platform === 'darwin' ? ['ComputerName', 'LocalHostName'] : []) {
    try {
      names.push(execFileSync('/usr/sbin/scutil', ['--get', which], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 }).trim());
    } catch {
      // It has none of that kind.
    }
  }
  return [...new Set(names)].filter((n) => n && n !== 'localhost');
}

/** Says why not, and what to do next. */
class Stop extends Error {}

/** `remote`: which of the repo's, when it has more than one on GitHub. */
export type SubmitHow = { yes: boolean; anyway: boolean; remote?: string };

/** Shows what sharing the plugin in `dir` would do, and with `yes` does it. `name` is what its plugin.json calls it. */
export async function submitPlugin(dir: string, name: string, heading: string, { yes, anyway, remote }: SubmitHow, d: SubmitDeps): Promise<number> {
  try {
    // As it's spelled on the disk, which is how GitHub has it: a Mac takes any capitals.
    const here = whereFrom(trueName(dir), remote);
    // Before anything about where it is, as the next step could be making it public.
    const found = privateThings(here.files, d);
    if (found.length && !anyway) {
      console.error(`Look at ${found.length === 1 ? 'this' : 'these'} first. Everybody will be able to see ${found.length === 1 ? 'it' : 'them'}, and what was ever pushed stays in the repo's history:\n${few(found)}\n\nTake out what shouldn't be there. If it's all meant to be, run this again with --anyway.`);
      if ('not' in here) console.error(`\n${here.not}`);
      return 1;
    }
    if ('not' in here) throw new Stop(here.not);
    const place: Place = { repo: here.repo, path: here.path, commit: here.commit };
    const id = `${here.repo.split('/')[0]!.toLowerCase()}/${name}`;
    const { there, list } = await theList(d.ask);
    const had = list.had.get(id)?.listing;
    const me = await whoAmI(d.gh);
    const { fix, person, listing } = await checkListing(place, id, typeof me === 'string' ? undefined : me, list, d.ask);
    if (fix.length || !listing) throw new Stop(fix.length === 1 ? few(fix).trim() : `To put right first:\n${few(fix)}`);
    place.repo = listing.repo;
    if (had?.commit === place.commit && !had.withdrawn) throw new Stop(`It's on the list already, as it is at ${place.commit.slice(0, 8)}.`);

    const pull = pullRequest(id, listing, had !== undefined);
    console.log(heading);
    console.log(`\nFrom github.com/${listing.repo}, which is the remote ${JSON.stringify(here.remote)} here. Everybody will be able to see these files, as they are at ${place.commit.slice(0, 8)}:\n${listing.files.map((f) => `  ${f.path} (${size(f.size)})`).join('\n')}`);
    console.log(`\nThe rest of github.com/${listing.repo}, and everything ever committed to it, is public already.`);
    const pictures = listing.files.filter((f) => /\.(?:png|jpe?g|webp|gif)$/i.test(f.path));
    if (pictures.length) console.log(`Look at ${pictures.length === 1 ? 'the picture' : 'the pictures'} yourself: what's in one isn't looked at here.`);
    const mine = typeof me !== 'string' && isListOwner(me.login);
    console.log(`\n${had ? 'A newer version of one on the list. ' : ''}--yes does this, as ${typeof me === 'string' ? 'your GitHub account' : `${me.login} on GitHub`}, where anybody can see it:`);
    if (!mine) console.log(`  makes a public copy (a fork) of github.com/${LIST_REPO} in your account, or brings the one you have up to date`);
    console.log(`  starts a branch ${mine ? 'there' : 'in it'}, ${branchFor(listing, place)}, with the one file below\n  opens a pull request from that to github.com/${LIST_REPO}\n\n${pull.title}\n${pull.body}\n\n${listingAt(id)}\n${listingText(place)}`);
    if (person.length) console.log(`A person looks at it before it goes in:\n${few(person)}\n`);
    console.log(`Where people find it, they're told: "Other people make these, so it's up to you to check one before you add it. Each says what it can reach, and Threadbear asks you before it's turned on."\n`);
    if (typeof me === 'string' && yes) throw new Stop(me);
    if (!there) {
      if (yes) throw new Stop("There's no list to send it to yet, so nothing has been sent.");
      console.log("There's no list to send it to yet.");
    }
    if (!yes) {
      console.log(`Nothing has been sent. It's posting in public in your name: an agent asks you first, and shows you this. To send it, run it again with --yes.${typeof me === 'string' ? `\n${me}` : ''}`);
      return 0;
    }
    console.log(await send(d, (me as Account).login, place, listing, pull));
    return 0;
  } catch (e) {
    if (!(e instanceof Stop || e instanceof CantList)) throw e;
    console.error(sentence(e.message));
    return 1;
  }
}

// A file's name can have anything in it, and this is a terminal.
const few = (all: string[]) => [...all.slice(0, SHOWN_MAX), ...(all.length > SHOWN_MAX ? [`and ${all.length - SHOWN_MAX} more`] : [])].map((x) => `  ${shownLine(x, 500) ?? ''}`).join('\n');
const size = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// ---- Where it is ----

type Found = { path: string; bytes: Buffer };
type Here = { files: Found[] } & (Place & { remote: string } | { not: string });

// Its repo on GitHub and its commit, or what to do about there being none, and
// either way the files that would be seen: as they are in that commit, as what's
// in the folder can be something else with nothing to say so, or in the folder
// while there's more of it to commit.
function whereFrom(dir: string, wanted: string | undefined): Here {
  const top = repoTop(dir);
  const make = (from: string, name: string) => `gh repo create ${shellWord(name.replace(/[^\w.-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'my-plugin')} --public --source ${shellWord(from)} --push`;
  if (!fs.existsSync(path.join(top, '.git'))) {
    const names = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
    return { files: inFolder(dir, names), not: `It isn't in a git repo. Put it in one of its own and that on GitHub, where everybody can see it:\n  cd ${shellWord(dir)}\n  git init\n  git add .\n  git commit -m 'First version'\n  ${make('.', path.basename(dir))}` };
  }
  const git = (what: string, args: string[], opts?: UntrustedGitOptions) => {
    const r = untrustedGitRunSync(dir, args, opts);
    // Said, never taken for there being nothing.
    if (!r.ok) throw new Stop(`git can't ${what} in ${dir}: ${shownLine(r.stderr, 300) ?? 'it gave no reason'}`);
    return r;
  };
  const names = (said: string) => said.split('\0').filter(Boolean);
  // Each is two letters for how it changed, a space, and its name.
  const changed = names(git('say what has changed', ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', '.']).stdout).map((l) => l.slice(3)).sort();
  const commit = untrustedGitRunSync(dir, ['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim();
  const at = path.relative(top, dir).split(path.sep).join('/');
  const working = () => inFolder(dir, names(git('list the files', ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).stdout));
  const files = changed.length || !commit ? working() : committed(git, commit, at);

  const remotes = git('say what remotes there are', ['remote']).stdout.split('\n').filter(Boolean).flatMap((name) => {
    const from = parseGithubRepoUrl(untrustedGitRunSync(dir, ['remote', 'get-url', name]).stdout);
    return from ? [{ name, repo: `${from.owner}/${from.repo}` }] : [];
  });
  const each = remotes.map((r) => `\n  ${shownLine(r.name, 60)}: github.com/${r.repo}`).join('');
  if (!remotes.length) return { files, not: `Its repo isn't on GitHub: ${top} has no remote there. ${at ? 'Everybody would see all of it there, and everything ever committed to it. To share only the plugin, copy it to a folder of its own and run this again there' : `Make one and push to it, where everybody can see all of it, and everything ever committed to it:\n  ${make(top, path.basename(top))}`}` };
  const same = new Set(remotes.map((r) => r.repo.toLowerCase())).size === 1;
  const from = wanted === undefined ? (remotes.find((r) => same && r.name === 'origin') ?? (same ? remotes[0] : undefined)) : remotes.find((r) => r.name === wanted);
  if (!from) return { files, not: wanted === undefined ? `It has more than one repo on GitHub. Say which one everybody gets it from, with --remote and its name here:${each}` : `There's no remote called ${JSON.stringify(shownLine(wanted, 60) ?? '')} on GitHub here. There's:${each}` };
  if (changed.length) return { files, not: `${changed.length === 1 ? 'This file has' : 'These files have'} changes that aren't on GitHub:\n${few(changed)}\nCommit and push them first` };
  if (!commit) return { files, not: 'It has no commits yet. Commit it and push it first' };
  return { files, repo: from.repo, path: at, commit, remote: from.name };
}

// Not so much as read when there's more of it than there can be.
function notTooMuch(count: number, bytes: number): void {
  if (count > MAX_FILES || bytes > MAX_BYTES) throw new Stop(`It's ${count} files and ${size(bytes)}, and one on the list is at most ${MAX_FILES} files and ${size(MAX_BYTES)}. Keep the plugin in a folder with nothing else in it.`);
}

function inFolder(dir: string, names: string[]): Found[] {
  const files = names.flatMap((name) => {
    const st = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    return st?.isFile() ? [{ name, size: st.size }] : [];
  });
  notTooMuch(files.length, files.reduce((n, f) => n + f.size, 0));
  return files.map(({ name }) => ({ path: name, bytes: fs.readFileSync(path.join(dir, name)) }));
}

// A commit's own files, each held to the id git has for it, as GitHub will give them.
function committed(git: (what: string, args: string[], opts?: UntrustedGitOptions) => { stdout: string; bytes?: Buffer }, commit: string, at: string): Found[] {
  // git can be told to give one thing for another, and GitHub wouldn't know of it.
  const env = { GIT_NO_REPLACE_OBJECTS: '1' };
  const what = `give the files as they are at ${commit.slice(0, 8)}, so they can't be looked through,`;
  const items = git(what, ['ls-tree', '-r', '-z', '-l', '--full-tree', `${commit}:${at}`], { env }).stdout.split('\0').flatMap((line) => {
    const [, sha, bytes, name] = /^\d+ blob ([0-9a-f]+) +(\S+)\t([^]+)$/.exec(line) ?? [];
    return sha && name ? [{ sha, size: Number(bytes), name }] : [];
  });
  notTooMuch(items.length, items.reduce((n, f) => n + (f.size || 0), 0));
  if (!items.length) return [];
  const all = git(what, ['cat-file', '--batch'], { env, bytes: true, input: `${items.map((i) => i.sha).join('\n')}\n` }).bytes ?? Buffer.alloc(0);
  let from = 0;
  return items.map(({ sha, size: bytes, name }) => {
    // Its id, what it is and how long, on a line, then itself and a line's end.
    const start = all.indexOf('\n', from) + 1;
    const body = all.subarray(start, start + bytes);
    from = start + bytes + 1;
    if (!start || crypto.createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex') !== sha) throw new Stop(`git can't ${what} as ${JSON.stringify(shownLine(name, 120) ?? '')} isn't there or isn't whole. Fetch it again first`);
    return { path: name, bytes: body };
  });
}

// What the list has now, if there's a list: one that's just been made has
// nothing built from it yet, and can still be sent to.
export async function theList(ask: Ask, how?: { every: boolean }): Promise<{ there: boolean; list: ListFolder }> {
  const file = async ({ at, most }: { at: string; most: number }) => {
    const { status, body } = await ask(`https://raw.githubusercontent.com/${at}`, most);
    if (status !== 200 && status !== 404) throw new Error(`GitHub answered ${status} for the list. Try again in a few minutes`);
    return status === 200 ? body.toString('utf8') : undefined;
  };
  const blocked = await file(LIST_FILES.blocked);
  const index = blocked === undefined ? undefined : await file(LIST_FILES.index);
  return { there: blocked !== undefined, list: { files: [], had: index === undefined ? new Map() : readEntries(index, how), blocked: blocked === undefined ? new Map() : readBlocked(blocked) } };
}

// ---- Sending it ----

type Account = { id: number; login: string };

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

/** One question or change to GitHub, as whoever gh is signed in as: what it said, or its number for why not (0 for none) and the words. */
export async function api(gh: Gh, method: Method, at: string, body?: object): Promise<{ said: Record<string, unknown> } | { status: number; why: string }> {
  const r = await gh(['api', '--hostname', 'github.com', '--method', method, at, ...(body ? ['--input', '-'] : [])], body && JSON.stringify(body));
  if (!r.ok) return { status: Number(/\(HTTP (\d{3})\)/.exec(r.err)?.[1] ?? 0), why: r.err.trim().slice(0, 300) };
  // A list comes as one, under `all`, so an answer is always something with names.
  const said: unknown = JSON.parse(r.out || '{}');
  return { said: Array.isArray(said) ? { all: said as unknown[] } : (said as Record<string, unknown>) };
}

// The account gh is signed in to, or what to do about there being none.
async function whoAmI(gh: Gh): Promise<Account | string> {
  const r = await api(gh, 'GET', 'user');
  if ('said' in r && typeof r.said.login === 'string' && Number.isSafeInteger(r.said.id)) return { login: r.said.login, id: r.said.id as number };
  return `To send it, gh (GitHub's own command, cli.github.com) has to be signed in as you: gh auth login${'why' in r && r.why ? `\n  It said: ${r.why}` : ''}`;
}

const isListOwner = (login: string) => LIST_REPO.split('/')[0]!.toLowerCase() === login.toLowerCase();
const branchFor = (p: Pick<Listing, 'name'>, { commit }: Pick<Place, 'commit'>) => `plugin-${p.name}-${commit.slice(0, 8)}`;

function pullRequest(id: string, p: Listing, newer: boolean): { title: string; body: string } {
  return { title: `${newer ? 'Update' : 'Add'} ${id}`, body: `${newer ? 'A newer version of' : 'Adds'} ${id}, as it is at ${listingUrl(p)}` };
}

// Only ever adds: a fork if there's none, a branch of a name nothing has, a file
// on it, a pull request. What's there by another's hand, or from a time it got
// no further, is left as it is.
async function send({ gh, wait }: SubmitDeps, login: string, place: Place, p: Listing, pull: { title: string; body: string }): Promise<string> {
  const must = async (what: string, method: Method, at: string, body?: object) => {
    const r = await api(gh, method, at, body);
    if ('why' in r) throw new Stop(`GitHub wouldn't ${what}: ${r.why}`);
    return r.said;
  };
  const file = `contents/${listingAt(p.id)}`;
  const text = listingText(place);
  // The one pull request there can be from a branch, if it's this. By what's in it, as a name can be any pull request's.
  const sent = async (head: string) => {
    const open = (await must('say which pull requests are open', 'GET', `repos/${LIST_REPO}/pulls?state=open&base=main&head=${encodeURIComponent(head)}`)).all as { html_url?: unknown; head?: { sha?: unknown } }[] | undefined;
    const sha = open?.[0]?.head?.sha;
    const its = typeof sha === 'string' ? await api(gh, 'GET', `repos/${LIST_REPO}/${file}?ref=${encodeURIComponent(sha)}`) : undefined;
    return its && 'said' in its && typeof its.said.content === 'string' && sameListing(Buffer.from(its.said.content, 'base64').toString('utf8'), text) ? String(open![0]!.html_url) : undefined;
  };
  const first = branchFor(p, place);
  const already = (url: string) => `It's been sent already: ${url}`;
  const before = await sent(`${login}:${first}`);
  if (before) return already(before);

  const main = (await must('say where the list is up to', 'GET', `repos/${LIST_REPO}/git/ref/heads/main`)).object as { sha?: unknown } | undefined;
  const sha = String(main?.sha);
  const was = await api(gh, 'GET', `repos/${LIST_REPO}/${file}?ref=${sha}`);
  if ('why' in was && was.status !== 404) throw new Stop(`GitHub wouldn't say whether it's listed: ${was.why}`);

  // A copy of the list in your account, or the list itself when it's yours.
  const own = isListOwner(login);
  const to = own ? LIST_REPO : String((await must('copy the list to your account', 'POST', `repos/${LIST_REPO}/forks`, { default_branch_only: true })).full_name);
  let branch = first;
  // One from a time ago hasn't got the commit to start from until it's brought up to date.
  let upToDate = own;
  let behind = '';
  for (let tries = 1, names = 1; ; ) {
    if (!upToDate) {
      const synced = await api(gh, 'POST', `repos/${to}/merge-upstream`, { branch: 'main' });
      upToDate = 'said' in synced;
      behind = 'why' in synced ? synced.why : '';
    }
    const r = await api(gh, 'POST', `repos/${to}/git/refs`, { ref: `refs/heads/${branch}`, sha });
    if ('said' in r) break;
    if (r.status === 422 && /already exists/i.test(r.why) && names < BRANCH_TRIES) {
      branch = `${first}-${++names}`;
      const other = await sent(`${login}:${branch}`);
      if (other) return already(other);
      continue;
    }
    // A fork that was only just made isn't all there yet.
    if (own || ++tries > FORK_TRIES) throw new Stop(`GitHub wouldn't start the change: ${r.why}${behind ? `\nYour copy of the list, github.com/${to}, can't be brought up to date: ${behind}` : ''}`);
    await wait(FORK_WAIT_MS);
  }
  await must('take the listing', 'PUT', `repos/${to}/${file}`, { message: pull.title, content: Buffer.from(text).toString('base64'), branch, ...('said' in was ? { sha: was.said.sha } : {}) });
  const made = await must('open the pull request', 'POST', `repos/${LIST_REPO}/pulls`, { ...pull, head: `${login}:${branch}`, base: 'main' });
  return `Sent: ${String(made.html_url)}\nIts checks say there if anything needs putting right. Once your plugin is on the list, this pull request is closed, not merged.`;
}

// However it's spaced: somebody could have sent the same by hand.
function sameListing(a: string, b: string): boolean {
  try {
    const [x, y] = [a, b].map((text) => JSON.parse(text) as Partial<Place> & { withdrawn?: string });
    return (['repo', 'path', 'commit', 'withdrawn'] as const).every((k) => x![k] === y![k]);
  } catch {
    return false;
  }
}
