// A GitHub that's only in memory, for what reads a plugin from there
// (src/plugin-github.ts): repos, each with its commits and their files.
import crypto from 'node:crypto';
import { TooBig } from '../../src/plugin-downloads.ts';
import type { Ask } from '../../src/plugin-github.ts';

const sha1 = (b: string | Buffer) => crypto.createHash('sha1').update(b).digest('hex');
const gitBlob = (b: Buffer) => sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b]));

/** A file's own bytes, or an entry of another mode: a program, a link, another repo. */
type FakeFile = string | Buffer | { mode: string; body?: string };
export type FakeCommit = { files: Record<string, FakeFile>; /** Only in a fork, or on another branch. */ off?: boolean; /** What a file was called before: new name, old name. */ was?: Record<string, string>; /** The commit its branch started at, which is what GitHub compares it with, wherever main is now. */ start?: string };
export type FakeRepo = { id: number; owner: { id: number; type?: 'User' | 'Organization' }; main?: string; private?: boolean; /** What it's a fork of. */ fork?: string; commits: Record<string, FakeCommit> };

export class FakeGitHub {
  repos: Record<string, FakeRepo>;
  /** Every address asked for, in order. */
  asked: string[] = [];
  /** What it answers everything with while it's having trouble. */
  trouble?: number;
  /** Says a tree is longer than it gave. */
  cutShort = false;
  /** What a file turns into on its way here. */
  swap = new Map<string, string>();
  moved = new Set<string>();
  /** Files and repos it never answers about, until it's told to stop waiting. */
  slow = new Set<string>();
  /** How many of those it was told to stop waiting for. */
  stopped = 0;

  constructor(repos: Record<string, FakeRepo>) {
    this.repos = repos;
  }

  ask: Ask = async (url, most, signal) => {
    this.asked.push(url);
    if (this.trouble) return { status: this.trouble, body: Buffer.alloc(0) };
    const u = new URL(url);
    if ([...this.slow].some((name) => decodeURIComponent(u.pathname).includes(name))) {
      await new Promise((_, reject) => signal?.addEventListener('abort', () => (this.stopped++, reject(new Error('stopped'))), { once: true }));
    }
    const found = u.host === 'raw.githubusercontent.com' ? this.raw(u) : this.api(u);
    if (found === undefined) return { status: 404, body: Buffer.alloc(0) };
    if (found === 'moved') return { status: 301, body: Buffer.alloc(0) };
    const body = Buffer.isBuffer(found) ? found : Buffer.from(JSON.stringify(found));
    if (body.length > most) throw new TooBig("it's bigger than it should be");
    return { status: 200, body };
  };

  private repo(owner = '', name = ''): [string, FakeRepo] | undefined {
    return Object.entries(this.repos).find(([at]) => at.toLowerCase() === `${owner}/${name}`.toLowerCase());
  }

  private raw(u: URL): Buffer | undefined {
    const [owner, name, commit, ...rest] = u.pathname.slice(1).split('/').map(decodeURIComponent);
    const at = rest.join('/');
    const file = this.repo(owner, name)?.[1].commits[commit!]?.files[at];
    return file === undefined ? undefined : Buffer.from(this.swap.get(at) ?? bytesOf(file));
  }

  private api(u: URL): unknown {
    const [repos, owner, name, ...rest] = u.pathname.slice(1).split('/').map(decodeURIComponent);
    const found = repos === 'repos' ? this.repo(owner, name) : undefined;
    if (!found) return undefined;
    const [full, repo] = found;
    if (this.moved.has(full)) return 'moved';
    const main = repo.main ?? 'main';
    const what = rest.slice(0, 2).join('/');
    if (!rest.length) return { id: repo.id, full_name: full, private: repo.private ?? false, default_branch: main, owner: { id: repo.owner.id, login: full.split('/')[0], type: repo.owner.type ?? 'User' }, fork: repo.fork !== undefined, ...(repo.fork ? { parent: { full_name: repo.fork } } : {}) };
    if (what === 'git/commits') return repo.commits[rest[2]!] && { sha: rest[2], tree: { sha: `${rest[2]}:` } };
    if (rest[0] === 'compare') return this.compare(repo, rest[1]!, main);
    if (what === 'git/trees') return this.tree(repo, rest[2]!, u.searchParams.has('recursive'));
    return undefined;
  }

  // From a commit to main, or a pull request's: every file that isn't the same in both.
  private compare(repo: FakeRepo, which: string, main: string): unknown {
    const [from, to] = which.split('...');
    const b = repo.commits[to!];
    const a = repo.commits[b?.start ?? from!];
    if (to === main) return a && { status: a.off ? 'diverged' : 'ahead' };
    if (!a || !b) return undefined;
    const was = b.was ?? {};
    const names = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].filter((n) => a.files[n] !== b.files[n] && !Object.values(was).includes(n));
    return { status: 'ahead', files: names.map((filename) => (was[filename] ? { filename, previous_filename: was[filename], status: 'renamed' } : { filename, status: a.files[filename] === undefined ? 'added' : b.files[filename] === undefined ? 'removed' : 'modified' })) };
  }

  // A tree is known by its commit and its folder, as `<commit>:<folder>`, which is one of git's own ways to name it.
  private tree(repo: FakeRepo, sha: string, deep: boolean): unknown {
    const [commit, at = ''] = sha.split(':');
    const folder = at && `${at.replace(/\/$/, '')}/`;
    const files = repo.commits[commit!]?.files;
    if (!files || (folder && !Object.keys(files).some((f) => f.startsWith(folder)))) return undefined;
    const items = new Map<string, unknown>();
    for (const [at, file] of Object.entries(files)) {
      if (!at.startsWith(folder)) continue;
      const parts = at.slice(folder.length).split('/');
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (deep || i === 1) items.set(dir, { path: dir, mode: '040000', type: 'tree', sha: `${commit}:${folder}${dir}/` });
      }
      if (!deep && parts.length > 1) continue;
      const mode = typeof file === 'object' && 'mode' in file ? file.mode : '100644';
      const body = bytesOf(file);
      items.set(parts.join('/'), { path: parts.join('/'), mode, type: mode === '160000' ? 'commit' : 'blob', sha: gitBlob(body), ...(mode === '160000' ? {} : { size: body.length }) });
    }
    return { sha, tree: [...items.values()], truncated: this.cutShort };
  }
}

const bytesOf = (f: FakeFile): Buffer => (typeof f === 'string' ? Buffer.from(f) : Buffer.isBuffer(f) ? f : Buffer.from(f.body ?? ''));

const NS = 'app.mikecann.threadbear';

/** A Limited plugin's files: one panel, reading git. */
export function pluginFiles(o: { name?: string; ui?: object; page?: object; manifest?: object; more?: Record<string, FakeFile> } = {}): Record<string, FakeFile> {
  return {
    'plugin.json': JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: o.name ?? 'page-weight', version: '1.2.0', description: 'How heavy each page is', extensions: { [NS]: { api: 1, title: 'Page weight', ui: `${NS}/ui.json`, page: `${NS}/page.json` } }, ...o.manifest }),
    [`${NS}/ui.json`]: JSON.stringify(o.ui ?? { reach: { git: true }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` } }] }),
    [`${NS}/page.json`]: JSON.stringify(o.page ?? { icon: 'gauge', color: 'pink', about: 'Weighs each page after a build.', use: [{ text: 'Open **Page weight** on the right' }] }),
    [`${NS}/weight.js`]: 'export async function read() { return { items: [] }; }\n',
    ...o.more,
  };
}

/** The same, in a folder of its repo. */
export const inFolder = (folder: string, files: Record<string, FakeFile>) => Object.fromEntries(Object.entries(files).map(([at, f]) => [`${folder}/${at}`, f]));
