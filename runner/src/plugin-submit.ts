// `tb plugin submit <folder>`: asking for a plugin of yours to be on the public
// list (docs/protocol/plugins.md, "The list's repo"). It's posting in public
// under your name, so by itself it only says what would be seen and sent, and
// `--yes` is what sends it. It goes by the list's own check (plugin-github.ts),
// asked as anybody would be, so what passes here passes there, and a repo only
// you can see is found out now.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseGithubRepoUrl } from './github-pr.ts';
import { repoTop } from './module-scan.ts';
import { askGitHub, CantList, pluginOn, repoOn, sentence, type Ask, type Place, type Repo } from './plugin-github.ts';
import { listingAt, listingText } from './plugin-list.ts';
import { LIST_REPO, listingUrl, MAX_BYTES, MAX_FILES, readIndex, type Listing } from './plugin-listing.ts';
import { privateThings, type Me } from './plugin-private.ts';
import { trueName } from './plugin-suggestions.ts';
import { untrustedGitRunSync } from './safe-git.ts';

const INDEX_MAX = 8 * 1024 * 1024;
const GH_TIMEOUT_MS = 30_000;
const SHOWN_MAX = 20;
/** How often a fork that was only just made is asked for, and how long between. */
const FORK_TRIES = 15;
const FORK_WAIT_MS = 2_000;

/** Runs `gh` with these words, and `input` typed in. */
export type Gh = (args: string[], input?: string) => Promise<{ ok: boolean; out: string; err: string }>;
/** What it reaches, and whose computer it's on: all of it a test's own in a test. */
export type SubmitDeps = Me & { ask: Ask; gh: Gh; wait: (ms: number) => Promise<unknown> };

export const submitDeps = (): SubmitDeps => ({ ask: askGitHub(), gh: runGh, wait: sleep, home: os.homedir(), computers: computerNames() });

const runGh: Gh = (args, input) =>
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

/** Shows what sharing the plugin in `dir` would do, and with `yes` does it. `name` is what its plugin.json calls it. */
export async function submitPlugin(dir: string, name: string, heading: string, { yes, anyway }: { yes: boolean; anyway: boolean }, d: SubmitDeps): Promise<number> {
  try {
    // As it's spelled on the disk, which is how GitHub has it: a Mac takes any capitals.
    const at = trueName(dir);
    const here = whereFrom(at);
    const bytes = here.files.reduce((n, f) => n + fs.lstatSync(path.join(at, f)).size, 0);
    if (here.files.length > MAX_FILES || bytes > MAX_BYTES) throw new Stop(`It's ${here.files.length} files and ${size(bytes)}, and one on the list is at most ${MAX_FILES} files and ${size(MAX_BYTES)}. Keep the plugin in a folder with nothing else in it.`);
    // Before anything about where it is, as the next step could be making it public.
    const found = privateThings(here.files.map((f) => ({ path: f, bytes: fs.readFileSync(path.join(at, f)) })), d);
    if (found.length && !anyway) {
      console.error(`Look at ${found.length === 1 ? 'this' : 'these'} first. Everybody will be able to see ${found.length === 1 ? 'it' : 'them'}, and what was ever pushed stays in the repo's history:\n${few(found)}\n\nTake out what shouldn't be there. If it's all meant to be, run this again with --anyway.`);
      if ('not' in here) console.error(`\n${here.not}`);
      return 1;
    }
    if ('not' in here) throw new Stop(here.not);
    const repo = await repoOn(d.ask, here.repo);
    const id = `${repo.owner.login.toLowerCase()}/${name}`;
    const place: Place = { repo: repo.name, path: here.path, commit: here.commit };
    const { listing, problems } = await pluginOn(d.ask, repo, place, id, Date.now());
    if (problems.length) throw new Stop(`To put right first:\n${few(problems)}`);
    const list = await onTheList(d.ask, id);
    if (list.had?.commit === place.commit && !list.had.withdrawn) throw new Stop(`It's on the list already, as it is at ${place.commit.slice(0, 8)}.`);
    const me = await whoAmI(d.gh);
    const notMine = typeof me === 'string' ? undefined : notYours(repo, me);
    if (notMine) throw new Stop(notMine);

    const pull = pullRequest(id, listing, list.had !== undefined);
    console.log(heading);
    console.log(`\nEverybody will be able to see these files, as they are at ${place.commit.slice(0, 8)}:\n${listing.files.map((f) => `  ${f.path} (${size(f.size)})`).join('\n')}`);
    console.log(`\nThe rest of github.com/${repo.name}, and everything ever committed to it, is public already.`);
    const pictures = listing.files.filter((f) => /\.(?:png|jpe?g|webp|gif)$/i.test(f.path));
    if (pictures.length) console.log(`Look at ${pictures.length === 1 ? 'the picture' : 'the pictures'} yourself: what's in one isn't looked at here.`);
    console.log(`\n${list.had ? 'A newer version of one on the list. ' : ''}This goes to github.com/${LIST_REPO}, as a pull request from ${typeof me === 'string' ? 'your GitHub account' : `${me.login} on GitHub`}:\n\n${pull.title}\n${pull.body}\n\n${listingAt(id)}\n${listingText(place)}`);
    if (!repo.owner.person) console.log(`${repo.owner.login} is an organisation, so a person asks it first whether you may share this.`);
    console.log(`Where people find it, they're told: "Other people make these, so it's up to you to check one before you add it. Each says what it can reach, and Threadbear asks you before it's turned on."\n`);
    if (typeof me === 'string' && yes) throw new Stop(me);
    if (!list.there) {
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

const few = (all: string[]) => [...all.slice(0, SHOWN_MAX), ...(all.length > SHOWN_MAX ? [`and ${all.length - SHOWN_MAX} more`] : [])].map((x) => `  ${x}`).join('\n');
const size = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// ---- Where it is ----

type Here = { files: string[] } & ({ repo: string; path: string; commit: string } | { not: string });

// Its repo on GitHub and its commit, or what to do about there being none, and
// either way the files that would be seen.
function whereFrom(dir: string): Here {
  const top = repoTop(dir);
  if (!fs.existsSync(path.join(top, '.git'))) {
    const files = (fs.readdirSync(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
    return { files, not: `It isn't in a git repo. Put it in one of its own and that on GitHub, where everybody can see it. In ${dir}: git init, git add ., git commit -m "First version", then gh repo create ${path.basename(dir)} --public --source . --push` };
  }
  const git = (...args: string[]) => {
    const r = untrustedGitRunSync(dir, args);
    return r.ok ? r.stdout : undefined;
  };
  const names = (said: string | undefined) => (said ?? '').split('\0').filter(Boolean);
  const files = names(git('ls-files', '-z', '--cached', '--others', '--exclude-standard')).filter((f) => fs.lstatSync(path.join(dir, f), { throwIfNoEntry: false })?.isFile());
  const from = parseGithubRepoUrl(git('remote', 'get-url', 'origin') ?? '');
  if (!from) return { files, not: `Its repo isn't on GitHub: ${top} has no "origin" there. Make one everybody can see and push to it: gh repo create ${path.basename(top)} --public --source ${JSON.stringify(top)} --push` };
  // Each is two letters for how it changed, a space, and its name.
  const changed = names(git('status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', '.')).map((l) => l.slice(3)).sort();
  if (changed.length) return { files, not: `${changed.length === 1 ? 'This file has' : 'These files have'} changes that aren't on GitHub:\n${few(changed)}\nCommit and push them first` };
  const commit = git('rev-parse', 'HEAD')?.trim();
  if (!commit) return { files, not: 'It has no commits yet. Commit it and push it first' };
  return { files, repo: `${from.owner}/${from.repo}`, path: path.relative(top, dir).split(path.sep).join('/'), commit };
}

// What the list says now of this one, if there's a list.
async function onTheList(ask: Ask, id: string): Promise<{ there: boolean; had?: Listing }> {
  const { status, body } = await ask(`https://raw.githubusercontent.com/${LIST_REPO}/main/index.json`, INDEX_MAX);
  if (status === 404) return { there: false };
  if (status !== 200) throw new Error(`GitHub answered ${status} for the list. Try again in a few minutes`);
  return { there: true, had: readIndex(body.toString('utf8')).find((p) => p.id === id) };
}

// ---- Sending it ----

type Account = { id: number; login: string };

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

async function api(gh: Gh, method: Method, at: string, body?: object): Promise<{ said: Record<string, unknown> } | { status: number; why: string }> {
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

const notYours = (repo: Repo, me: Account) => (repo.owner.person && repo.owner.id !== me.id ? `The repo github.com/${repo.name} belongs to ${repo.owner.login}, and gh is signed in as ${me.login}. Only the owner of a repo can list what's in it.` : undefined);

function pullRequest(id: string, p: Listing, newer: boolean): { title: string; body: string } {
  return { title: `${newer ? 'Update' : 'Add'} ${id}`, body: `${newer ? 'A newer version of' : 'Adds'} ${id}, as it is at ${listingUrl(p)}` };
}

async function send({ gh, wait }: SubmitDeps, login: string, place: Place, p: Listing, pull: { title: string; body: string }): Promise<string> {
  const must = async (what: string, method: Method, at: string, body?: object) => {
    const r = await api(gh, method, at, body);
    if ('why' in r) throw new Stop(`GitHub wouldn't ${what}: ${r.why}`);
    return r.said;
  };
  const branch = `plugin-${p.name}-${place.commit.slice(0, 8)}`;
  const head = `${login}:${branch}`;
  const open = (await must('say which pull requests are open', 'GET', `repos/${LIST_REPO}/pulls?state=open&head=${encodeURIComponent(head)}`)).all as { html_url?: unknown }[] | undefined;
  if (open?.[0]) return `It's been sent already: ${String(open[0].html_url)}`;
  const main = (await must('say where the list is up to', 'GET', `repos/${LIST_REPO}/git/ref/heads/main`)).object as { sha?: unknown } | undefined;
  const sha = String(main?.sha);

  // A copy of the list in your account, or the list itself when it's yours.
  const own = LIST_REPO.split('/')[0]!.toLowerCase() === login.toLowerCase();
  const to = own ? LIST_REPO : String((await must('copy the list to your account', 'POST', `repos/${LIST_REPO}/forks`, { default_branch_only: true })).full_name);
  for (let tries = 1; ; tries++) {
    const r = await api(gh, 'POST', `repos/${to}/git/refs`, { ref: `refs/heads/${branch}`, sha });
    if ('said' in r) break;
    // There from a time it got no further than this: started again from the list as it is now.
    if (r.status === 422 && /already exists/i.test(r.why)) {
      await must('start the change', 'PATCH', `repos/${to}/git/refs/heads/${branch}`, { sha, force: true });
      break;
    }
    // A fork that was only just made isn't all there yet.
    if (own || tries >= FORK_TRIES) throw new Stop(`GitHub wouldn't start the change: ${r.why}`);
    await wait(FORK_WAIT_MS);
  }
  const file = `contents/${listingAt(p.id)}`;
  const was = await api(gh, 'GET', `repos/${LIST_REPO}/${file}?ref=main`);
  if ('why' in was && was.status !== 404) throw new Stop(`GitHub wouldn't say whether it's listed: ${was.why}`);
  await must('take the listing', 'PUT', `repos/${to}/${file}`, { message: pull.title, content: Buffer.from(listingText(place)).toString('base64'), branch, ...('said' in was ? { sha: was.said.sha } : {}) });
  const made = await must('open the pull request', 'POST', `repos/${LIST_REPO}/pulls`, { ...pull, head, base: 'main' });
  return `Sent: ${String(made.html_url)}\nIts checks say there if anything needs putting right.`;
}
