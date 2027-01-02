import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { engineProblem } from '../../src/plugin-engine.ts';
import { pluginCommand, previewPage } from '../../src/plugin-cli.ts';
import { privateThings } from '../../src/plugin-private.ts';
import { readIndex } from '../../src/plugin-listing.ts';
import { buildList, readListFolder } from '../../src/plugin-list.ts';
import type { Gh, SubmitDeps } from '../../src/plugin-submit.ts';
import { FakeGitHub, pluginFiles } from '../helpers/fake-github.ts';
import { tmpDir } from '../helpers/tmp.ts';

// tb plugin new, check and preview (docs/writing-plugins.md).
async function run(args: string[], flags: Record<string, unknown> = {}, deps?: SubmitDeps): Promise<{ code: number; out: string; err: string }> {
  const { log, error } = console;
  const out: string[] = [];
  const err: string[] = [];
  console.log = (...a: unknown[]) => void out.push(a.join(' '));
  console.error = (...a: unknown[]) => void err.push(a.join(' '));
  try {
    return { code: await pluginCommand(args, flags, deps), out: out.join('\n'), err: err.join('\n') };
  } finally {
    Object.assign(console, { log, error });
  }
}
const ui = (dir: string) => path.join(dir, 'app.mikecann.threadbear', 'ui.json');

test('the example it starts from passes its own check and draws a page', { skip: process.platform === 'win32' || engineProblem() }, async () => {
  const root = tmpDir();
  const dir = path.join(root, 'Build times');
  assert.equal((await run(['new', dir])).code, 0);
  const again = await run(['new', dir]);
  assert.equal(again.code, 1);
  assert.match(again.err, /already has files/);

  const check = JSON.parse((await run(['check', dir], { json: true })).out) as { name: string; access: string; adds: unknown[]; problems: string[] };
  assert.deepEqual([check.name, check.access, check.adds.length, check.problems], ['build-times', 'limited', 2, []]);

  const repo = path.join(root, 'repo');
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'pipe' });
  fs.mkdirSync(repo);
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'first <b>one</b>');
  const out = path.join(root, 'page.html');
  // Through tb itself, which reads the options before any of this does.
  const tb = path.join(import.meta.dirname, '../../src/cli.ts');
  const shown = execFileSync(process.execPath, [tb, 'plugin', 'preview', dir, '--in', repo, '--panel', 'recent', '--out', out], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, THREADBEAR_HOME: path.join(root, 'home') } });
  assert.match(shown, /first <b>one<\/b>/);
  const page = fs.readFileSync(out, 'utf8');
  assert.match(page, /first &#60;b&#62;one/);
  assert.doesNotMatch(page, /<b>one/);
});

test('a section starts from a working example too, and is read in an empty folder', { skip: process.platform === 'win32' || engineProblem() }, async () => {
  const root = fs.realpathSync(tmpDir());
  const dir = path.join(root, 'reviews');
  assert.equal((await run(['new', dir], { section: true })).code, 0);
  const checked = await run(['check', dir]);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /section "Review requests" \(reviews\)/);
  assert.match(checked.out, /every 5 minutes while Threadbear is open, in no project, gh search prs --review-requested=@me/);
  assert.match(checked.out, /in your thread list, not in a project: .*no Start to press/);
  assert.doesNotMatch(checked.out, /waits until you press Start/);
  // The same script, told by something that isn't GitHub.
  const written = JSON.parse(fs.readFileSync(ui(dir), 'utf8')) as { contributions: { run: Record<string, string[]>; needs?: string[] }[] };
  const pr = (n: number, title: string, url: string) => ({ number: n, title, url, repository: { nameWithOwner: 'acme/app' }, author: { login: 'ian' }, createdAt: '2020-01-01T00:00:00Z' });
  written.contributions[0]!.run = { waiting: ['printf', '%s', JSON.stringify([pr(72, 'Keep the <draft>', 'https://github.com/acme/app/pull/72'), pr(9, 'Elsewhere', 'https://evil.example/9')])] };
  delete written.contributions[0]!.needs;
  fs.writeFileSync(ui(dir), JSON.stringify(written));
  assert.match((await run(['check', dir])).out, /list "threadSection" in its needs/);
  const out = path.join(root, 'page.html');
  const shown = await run(['preview', dir], { out });
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.out, /Keep the <draft>: acme\/app #72 \u00b7 ian \(\d+d\) -> github\.com/);
  assert.match(shown.out, /Elsewhere.* -> nowhere/);
  assert.match(fs.readFileSync(out, 'utf8'), /Review requests \u00b7 2.*Keep the &#60;draft/s);
  // A repo's own can't have one: none is started there, and one moved there is told.
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  const its = path.join(repo, '.threadbear', 'plugins', 'reviews');
  const refused = await run(['new', its], { section: true });
  assert.deepEqual([refused.code, fs.existsSync(its)], [1, false]);
  assert.match(refused.err, /~\/\.threadbear\/plugins\/reviews instead/);
  assert.equal(fs.existsSync(path.join(repo, '.threadbear')), false, 'nor any of the folders on the way');
  // However it's spelled, on a disk that doesn't mind, or whatever link leads there.
  const other = path.join(root, 'linked');
  execFileSync('git', ['init', '-q', other]);
  fs.mkdirSync(path.join(other, 'tools'));
  fs.symlinkSync('./tools', path.join(other, '.threadbear'));
  fs.symlinkSync(path.join(other, '.threadbear'), path.join(root, 'link'));
  const reached = [path.join(other, '.threadbear', 'plugins', 'a'), path.join(other, 'tools', 'plugins', 'a'), path.join(root, 'link', 'a'), ...(fs.existsSync(path.join(repo, '.GIT')) ? [its.replace('.threadbear', '.Threadbear')] : [])];
  for (const at of reached) assert.deepEqual([(await run(['new', at], { section: true })).code, fs.existsSync(at)], [1, false], at);
  assert.deepEqual([fs.readdirSync(path.join(other, 'tools')), fs.readdirSync(repo)], [[], ['.git']]);
  // An empty folder that was there stays.
  fs.mkdirSync(its, { recursive: true });
  assert.deepEqual([(await run(['new', its], { section: true })).code, fs.existsSync(its)], [1, true]);
  fs.cpSync(dir, its, { recursive: true });
  const moved = await run(['check', its]);
  assert.deepEqual([moved.code, /Review requests: A repo's own plugin is on only in that repo/.test(moved.out)], [1, true]);
});

test("new and check say when a plugin is where the Plugins page won't list it", { skip: process.platform === 'win32' }, async () => {
  const root = fs.realpathSync(tmpDir());
  const dir = path.join(root, 'notes', '.threadbear', 'plugins', 'p');
  const said = /notes isn't in a git repo.*~\/\.threadbear\/plugins\/p .*"where" with a file only .*notes has/;
  assert.match((await run(['new', dir])).out, said);
  assert.match((await run(['check', dir])).out, said);
  execFileSync('git', ['init', '-q', path.join(root, 'notes')], { stdio: 'pipe' });
  assert.doesNotMatch((await run(['check', dir])).out, /git repo/);
  // Anywhere else is for Add a folder, which works wherever it is.
  assert.match((await run(['new', path.join(root, 'q')])).out, /add the folder/);
});

test("check says what's wrong and runs none of it; preview stays in the plugin's reach", { skip: process.platform === 'win32' || engineProblem() }, async () => {
  const root = tmpDir();
  const dir = path.join(root, 'p');
  await run(['new', dir]);
  const file = JSON.parse(fs.readFileSync(ui(dir), 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(ui(dir), JSON.stringify({ ...file, reach: { run: { mark: ['touch', path.join(root, 'ran')] } } }));
  assert.equal((await run(['check', dir])).code, 0);
  assert.ok(!fs.existsSync(path.join(root, 'ran')));
  const refused = await run(['preview', dir], { in: root });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /isn't in its reach/);

  fs.writeFileSync(ui(dir), JSON.stringify({ ...file, reach: { files: ['~'] } }));
  const bad = await run(['check', dir]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /files/);
});

test("a button's script is previewed too, and check says what an older Threadbear has to be told", { skip: process.platform === 'win32' || engineProblem() }, async () => {
  const root = tmpDir();
  const dir = path.join(root, 'p');
  await run(['new', dir]);
  const read = { script: 'app.mikecann.threadbear/read.js' };
  fs.writeFileSync(path.join(path.dirname(ui(dir)), 'page.json'), '{}');
  fs.writeFileSync(path.join(path.dirname(ui(dir)), 'read.js'), 'export async function read({ panel }) { return { show: panel === "release", badge: 2 }; }');
  const put = (contributions: unknown[]) => fs.writeFileSync(ui(dir), JSON.stringify({ contributions }));
  put([{ id: 'release', kind: 'button', title: 'Release it', prompt: 'x', read }, { id: 'web', kind: 'panel', title: 'Web', url: 'http://localhost:1/', read }]);
  const told = await run(['check', dir]);
  assert.equal(told.code, 1);
  assert.match(told.out, /Release it: list "button\.read"/);
  assert.match(told.out, /Web: list "panel\.url\.read"/);
  put([{ id: 'release', kind: 'button', title: 'Release it', prompt: 'x', read, needs: ['button.read'] }, { id: 'build', kind: 'button', title: 'Build it', prompt: 'x', read, needs: ['button.read'] }]);
  assert.equal((await run(['check', dir])).code, 0);
  assert.match((await run(['preview', dir], { in: root })).out, /^Release it \(2\): shows, read in/);
  assert.match((await run(['preview', dir], { in: root, panel: 'build' })).out, /^Build it \(2\): hidden just now/);
});

test('a panel in no thread is checked, and previewed as it will be read', { skip: process.platform === 'win32' || engineProblem() }, async () => {
  const root = fs.realpathSync(tmpDir());
  const dir = path.join(root, 'p');
  await run(['new', dir]);
  fs.writeFileSync(path.join(path.dirname(ui(dir)), 'page.json'), '{}');
  fs.writeFileSync(path.join(path.dirname(ui(dir)), 'read.js'), 'export async function read({ run, thread }) { return { items: [{ title: `${(await run("where")).trim()} ${JSON.stringify(thread)}` }] }; }');
  const put = (more: object, reach: object = {}) => fs.writeFileSync(ui(dir), JSON.stringify({ reach: { thread: ['title'], ...reach }, contributions: [{ id: 'tube', kind: 'panel', scope: 'app', title: 'YouTube', read: { script: 'app.mikecann.threadbear/read.js' }, ...more }] }));
  put({ run: { where: ['pwd'] } });
  const told = await run(['check', dir]);
  assert.deepEqual([told.code, /YouTube: list "panel\.app" in its needs.*would make it a thread's/.test(told.out)], [1, true]);
  put({ run: { where: ['pwd'] }, needs: ['panel.app'] });
  const checked = await run(['check', dir]);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /on the right whichever thread is open\. It is in no project/);
  assert.doesNotMatch(checked.out, /waits until you press Start/);
  assert.match((await run(['preview', dir], { in: root })).out, /\/plugin-empty \{\}/);
  put({ where: { files: ['tube.mjs'] }, needs: ['panel.app'] }, { run: { where: ['pwd'] } });
  assert.match((await run(['check', dir])).out, /for the project with tube\.mjs in it.*waits until you press Start/s);
  const shown = await run(['preview', dir], { in: root });
  assert.ok(shown.out.includes(`${root} {}`), shown.out + shown.err);
});

test('a preview page has nothing in it that runs', () => {
  const page = previewPage('<script>x</script>', { items: [{ title: '<img src=x onerror=1>', section: '"\'&' }] as never });
  assert.doesNotMatch(page, /<script|<img/);
  assert.match(page, /default-src 'none'/);
});

// ---- tb plugin submit ----

const LIST = 'mikecann/threadbear-plugins';

/** Ann's plugin in a repo of hers, pushed, with a GitHub and a `gh` that are only here. */
function shared(o: { folder?: string; files?: Record<string, string | Buffer>; origin?: string } = {}) {
  const repo = fs.realpathSync(tmpDir());
  const dir = path.join(repo, o.folder ?? '');
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', o.origin ?? 'git@github.com:ann-labs/page-weight.git');
  const github = new FakeGitHub({ 'Ann-Labs/page-weight': { id: 81, owner: { id: 12 }, commits: {} }, [LIST]: { id: 1, owner: { id: 2 }, commits: { main: { files: { 'blocked.json': '{"blocked":[]}' } }, built: { files: { 'index.json': '{"plugins":[]}' } } } } });
  const write = (files: Record<string, string | Buffer>) => {
    for (const [at, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
      fs.writeFileSync(path.join(dir, at), body);
    }
  };
  const push = () => {
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
    const names = git('ls-files').split('\n');
    github.repos['Ann-Labs/page-weight']!.commits[git('rev-parse', 'HEAD')] = { files: Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(repo, n))])) };
    return git('rev-parse', 'HEAD');
  };
  write(o.files ?? (pluginFiles() as Record<string, string>));
  const commit = push();
  const calls: { args: string[]; input?: unknown }[] = [];
  // What each request is answered with: the first that fits, and a text is gh's own trouble.
  const answers: [RegExp, unknown][] = [[/^GET user$/, { login: 'Ann-Labs', id: 12 }]];
  const gh: Gh = async (args, input) => {
    calls.push({ args, ...(input === undefined ? {} : { input: JSON.parse(input) as unknown }) });
    const found = answers.find(([r]) => r.test(`${args[4]} ${args[5]}`));
    const said = typeof found?.[1] === 'function' ? (found[1] as () => unknown)() : (found?.[1] ?? 'gh: Not Found (HTTP 404)');
    return typeof said === 'string' ? { ok: false, out: '', err: said } : { ok: true, out: JSON.stringify(said), err: '' };
  };
  const waited: number[] = [];
  const deps: SubmitDeps = { ask: github.ask, gh, home: '/Users/annlabs', computers: ['Anns-MacBook-Pro'], has: () => false, wait: async (ms) => void waited.push(ms) };
  const wrote = () => calls.filter((c) => c.args[4] !== 'GET');
  return { repo, dir, git, github, write, push, commit, calls, answers, deps, waited, wrote };
}

const submitTest = { skip: process.platform === 'win32' };

test('submit says exactly what will be seen and sent, and sends nothing', submitTest, async () => {
  const s = shared({ folder: 'tools/weight', files: { ...(pluginFiles() as Record<string, string>), 'pictures/a.png': Buffer.from([0x89, 0x50, 0]) } });
  const r = await run(['submit', s.dir], {}, s.deps);
  assert.equal(r.code, 0, r.out + r.err);
  for (const said of [/Page weight \(page-weight\) 1\.2\.0/, /plugin\.json/, /app\.mikecann\.threadbear\/weight\.js/, /pictures\/a\.png/, /plugins\/ann-labs\/page-weight\.json/, new RegExp(`"commit": "${s.commit}"`), /"path": "tools\/weight"/, /"repo": "Ann-Labs\/page-weight"/, /Ann-Labs/, /it's up to you to check one before you add it/, /Nothing has been sent/, /--yes/, /everything ever committed/]) assert.match(r.out, said);
  assert.match(r.out, /ask/i);
  // All that --yes would do in their name, and where it's all from.
  assert.match(r.out, new RegExp(`a public copy \\(a fork\\) of github\\.com/mikecann/threadbear-plugins in your account.*a branch.*plugin-page-weight-${s.commit.slice(0, 8)}`, 's'));
  assert.match(r.out, /From github\.com\/Ann-Labs\/page-weight, which is the remote "origin" here/);
  assert.deepEqual(s.wrote(), []);
  if (fs.existsSync(path.join(s.repo, 'TOOLS'))) assert.match((await run(['submit', path.join(s.repo, 'TOOLS', 'Weight')], {}, s.deps)).out, /"path": "tools\/weight"/, 'as GitHub spells it, on a disk that takes any capitals');
  // And what it shows is a listing the list takes.
  const text = /\{\n  "repo"[\s\S]*?\n\}/.exec(r.out)![0];
  const list = tmpDir();
  fs.mkdirSync(path.join(list, 'plugins/ann-labs'), { recursive: true });
  fs.writeFileSync(path.join(list, 'blocked.json'), '{"blocked":[]}');
  fs.writeFileSync(path.join(list, 'plugins/ann-labs/page-weight.json'), text);
  assert.equal(readIndex((await buildList(readListFolder(list, path.join(list, 'built')), s.github.ask, 0)).index).length, 1);
});

test("submit stops, with the next step, for one that isn't public, on GitHub or all pushed", submitTest, async () => {
  const refused = async (s: ReturnType<typeof shared>, said: RegExp, flags = { yes: true }) => {
    const r = await run(['submit', s.dir], flags, s.deps);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out + r.err, said);
    assert.deepEqual(s.wrote(), []);
  };
  const plain = fs.realpathSync(tmpDir());
  for (const [at, body] of Object.entries(pluginFiles())) {
    fs.mkdirSync(path.dirname(path.join(plain, at)), { recursive: true });
    fs.writeFileSync(path.join(plain, at), body as string);
  }
  await refused({ ...shared(), dir: plain }, /isn't in a git repo.*gh repo create/s);
  await refused(shared({ origin: 'git@gitlab.com:ann/x.git' }), /isn't on GitHub.*everything ever committed.*gh repo create/s);
  // In a folder of a bigger one, that would be all of it.
  const inside = shared({ folder: 'tools/weight', origin: 'git@gitlab.com:ann/x.git' });
  const r = await run(['submit', inside.dir], {}, inside.deps);
  assert.match(r.err, /all of it.*everything ever committed.*folder of its own/s);
  assert.doesNotMatch(r.err, /gh repo create/);
  const hidden = shared();
  hidden.github.repos['Ann-Labs/page-weight']!.private = true;
  await refused(hidden, /no public repo.*shows everything in it.*ever committed.*repo of the plugin's own/);
  const dirty = shared();
  dirty.write({ 'new.txt': 'x', 'plugin.json': `${pluginFiles()['plugin.json'] as string} ` });
  await refused(dirty, /new\.txt.*plugin\.json.*Commit/s);
  const ahead = shared();
  ahead.write({ 'new.txt': 'x' });
  ahead.git('add', '-A');
  ahead.git('commit', '-q', '-m', 'y');
  await refused(ahead, /no commit .*Push it/);
  const branch = shared();
  branch.github.repos['Ann-Labs/page-weight']!.commits[branch.commit]!.off = true;
  await refused(branch, /isn't on main/);
  const full = shared({ files: { ...(pluginFiles() as Record<string, string>), 'skills/a/SKILL.md': '---\nname: a\ndescription: b\n---\n' } });
  await refused(full, /Limited/);
  await refused(shared({ files: { ...(pluginFiles() as Record<string, string>), ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, ''])) } }), /204 files.*at most 200/);
  const wrong = shared({ files: pluginFiles({ manifest: { description: undefined } }) as Record<string, string> });
  await refused(wrong, /"description"/);
  // Somebody else's, and a gh that's nobody's.
  const theirs = shared();
  theirs.answers.unshift([/^GET user$/, { login: 'bob', id: 13 }]);
  await refused(theirs, /belongs to Ann-Labs.*bob/);
  const out = shared();
  out.answers.unshift([/^GET user$/, 'gh auth login']);
  await refused(out, /gh auth login/);
  assert.equal((await run(['submit', out.dir], {}, out.deps)).code, 0, 'which is only needed to send it');
});

test('submit asks which repo when it has more than one on GitHub, and quotes what it says to run', submitTest, async () => {
  const s = shared();
  s.git('remote', 'add', 'upstream', 'https://github.com/bob/page-weight.git');
  s.git('remote', 'add', 'mirror', 'https://gitlab.com/ann/page-weight.git');
  const which = await run(['submit', s.dir], {}, s.deps);
  assert.equal(which.code, 1);
  assert.match(which.err, /--remote.*origin.*github\.com\/ann-labs\/page-weight.*upstream.*github\.com\/bob\/page-weight/s);
  assert.doesNotMatch(which.err, /mirror|gitlab/);
  const said = await run(['submit', s.dir], { remote: 'origin' }, s.deps);
  assert.equal(said.code, 0, said.err);
  assert.match(said.out, /the remote "origin"/);
  for (const remote of ['nope', 'mirror']) assert.match((await run(['submit', s.dir], { remote }, s.deps)).err, /no remote called .* on GitHub.*origin/s);
  // Two names for one repo leave nothing to ask.
  s.git('remote', 'set-url', 'upstream', 'https://github.com/Ann-Labs/Page-Weight');
  assert.equal((await run(['submit', s.dir], {}, s.deps)).code, 0);

  const odd = path.join(fs.realpathSync(tmpDir()), "it's $(touch x) mine");
  for (const [at, body] of Object.entries(pluginFiles())) {
    fs.mkdirSync(path.dirname(path.join(odd, at)), { recursive: true });
    fs.writeFileSync(path.join(odd, at), body as string);
  }
  const fresh = await run(['submit', odd], {}, s.deps);
  assert.ok(fresh.err.includes(`cd '${odd.replace("'", "'\\''")}'`), fresh.err);
  assert.match(fresh.err, /gh repo create it-s-touch-x-mine --public/);
});

test('submit looks through the very commit it would send, and stops if git cannot give it', submitTest, async () => {
  // The one in its plugin.json is there to be seen.
  const s = shared({ files: { ...(pluginFiles({ manifest: { author: { name: 'Ann', email: 'ann@labs.dev' } } }) as Record<string, string>), 'README.md': 'From ann@labs.dev\n', 'notes.md': 'mail ann.labs@gmail.com\n' } });
  // Not in the folder, so nothing there says it's in the commit.
  s.git('update-index', '--skip-worktree', 'notes.md');
  fs.rmSync(path.join(s.dir, 'notes.md'));
  const r = await run(['submit', s.dir], { yes: true }, s.deps);
  assert.equal(r.code, 1);
  assert.match(r.err, /notes\.md, line 1: an email address/);
  assert.doesNotMatch(r.err, /plugin\.json/);
  // What stands in for it here isn't what GitHub has.
  const sha = s.git('rev-parse', 'HEAD:notes.md');
  fs.writeFileSync(path.join(s.repo, '.git/clean'), 'nothing\n');
  s.git('replace', sha, s.git('hash-object', '-w', '.git/clean'));
  assert.match((await run(['submit', s.dir], { yes: true }, s.deps)).err, /an email address/);
  const blob = path.join(s.repo, '.git/objects', sha.slice(0, 2), sha.slice(2));
  fs.rmSync(blob, { force: true });
  const gone = await run(['submit', s.dir], { yes: true, anyway: true }, s.deps);
  assert.equal(gone.code, 1);
  assert.match(gone.err, /git can't give/i);
  assert.deepEqual(s.wrote(), []);
});

test('submit says what the list itself would, of a blocked one and a fork too', submitTest, async () => {
  const s = shared();
  s.github.repos[LIST]!.commits.main!.files['blocked.json'] = JSON.stringify({ blocked: [{ ownerId: 12, why: 'It phoned home' }] });
  const blocked = await run(['submit', s.dir], {}, s.deps);
  assert.match(blocked.out, /A person looks at it.*blocked.*It phoned home/s);
  s.github.repos[LIST]!.commits.main!.files['blocked.json'] = '{"blocked":[]}';
  s.github.repos['Ann-Labs/page-weight']!.fork = 'bob/page-weight';
  assert.match((await run(['submit', s.dir], {}, s.deps)).out, /A person looks at it.*a fork of github\.com\/bob\/page-weight/s);
});

test('submit finds what you would not want public, and goes on only once you have looked', submitTest, async () => {
  const s = shared({ files: { ...(pluginFiles() as Record<string, string>), 'README.md': 'Hello\nIt is in /Users/annlabs/dev/x\n', 'notes.txt': `token = ghp_${'a1'.repeat(18)}\n` } });
  const r = await run(['submit', s.dir], { yes: true }, s.deps);
  assert.equal(r.code, 1);
  assert.match(r.out + r.err, /README\.md, line 2: your home folder/);
  assert.match(r.out + r.err, /notes\.txt, line 1: .*key/);
  assert.doesNotMatch(r.out + r.err, /ghp_/);
  assert.match(r.out + r.err, /--anyway/);
  assert.deepEqual(s.wrote(), []);
  assert.equal((await run(['submit', s.dir], { anyway: true }, s.deps)).code, 0);
});

test('what gives you away is found by its shape, and what only looks like it is not', () => {
  const me = { home: '/Users/annlabs', computers: ['Anns-MacBook-Pro', 'Ann\u2019s MacBook Pro', 'mac', 'm5', 'Studio'], has: (p: string) => p === path.join('/Users/annlabs', 'dev', 'acme') };
  const found = (text: string) => privateThings([{ path: 'a.md', bytes: Buffer.from(text) }], me);
  for (const text of [
    'see /Users/annlabs/x', '/Users/someoneelse/x', 'C:\\Users\\Ann\\x', '/home/ann/x', 'ssh anns-macbook-pro', 'Ann\u2019s MacBook Pro', 'http://studio-mini.local:3000', 'box.tail1234.ts.net', '192.168.1.20', '10.0.0.12', '100.101.102.103',
    'arn:aws:iam::123456789012:role/x', 'acct_1A2b3C4d5E6f7G', '"accountId": "8f3b2c1d9e"', 'ORG_ID=83920174', 'mail ann.labs@gmail.com', `sk-${'a1b2'.repeat(6)}`,
    'it is in ~/dev/acme/app', 'cd "~/dev/acme"', '/Volumes/Ann Backup/x', 'ssh m5', 'http://m5:3000/x', 'scp a.txt ann@studio:', 'm5.local', 'nas.lan:5000',
    `https://discord.com/api/webhooks/123456789012345678/${'aB3'.repeat(20)}`, `https://hooks.zapier.com/hooks/catch/123456/abc12x/`, `https://acme.webhook.office.com/webhookb2/${'a1-'.repeat(12)}`, `tskey-auth-${'k1'.repeat(8)}-x`, `re_${'a1B2'.repeat(2)}_${'c3D4'.repeat(5)}`, `dckr_pat_${'aB1'.repeat(9)}`, `sntrys_${'aB1_'.repeat(9)}`, `ASIA${'A1B2'.repeat(4)}`, `cookie: session=${'a1B2'.repeat(6)}`, `password = "hunter2"`, `"key": "${'a1B2'.repeat(7)}"`,
  ]) assert.equal(found(text).length, 1, text);
  for (const text of [
    '/Users/you/x', '/home/<name>', '/Users/$USER/x', '~/dev/x', '~/.threadbear/plugins', '~/Library/Logs', '/Volumes/Macintosh HD/x', '/Volumes/<name>', 'a mac', 'an m5 chip', 'Android Studio', 'f0a1m5c3', 'this.studio', 'if (node.local) x', 'spec.lan = 1', 'https://example.com/studio', 'password: string', 'password = "your-password"', 'type="password"', 'key: "weight-panel"', `"sha": "${'a1'.repeat(20)}"`, '"key": "app.mikecann.threadbear/page-weight"', 'cookie: string', '.env.local', 'settings.local.json', '~/.local/bin', '127.0.0.1:3000', '1.10.0.12', 'localhost', 'accountId: string', 'accountId: thread.accountId', '{ userId }', 'git@github.com:a/b.git', 'noreply@anthropic.com', 'you@example.com', 'a@b.test', 'npm run build -- --port {port}',
  ]) assert.deepEqual(found(text), [], text);
  // In a picture's own notes and in a name too, and never with the words themselves for a key.
  assert.equal(privateThings([{ path: 'p.png', bytes: Buffer.concat([Buffer.from([0x89, 0, 1]), Buffer.from('/Users/annlabs/Desktop')]) }], me).length, 1);
  assert.equal(privateThings([{ path: 'anns-macbook-pro/log.txt', bytes: Buffer.from('') }], me).length, 1);
  // The same one all through it is said once, and each key by itself.
  assert.deepEqual(found('ann.labs@gmail.com\nx\nann.labs@gmail.com\nbob@acme.dev ann.labs@gmail.com'), ['a.md, line 1: an email address (ann.labs@gmail.com), and in 2 more places', 'a.md, line 4: an email address (bob@acme.dev)']);
  assert.equal(found(`sk-${'a1b2'.repeat(6)}\nsk-${'c1d2'.repeat(6)}`).length, 2);
  const named = privateThings([{ path: `notes/ghp_${'a1'.repeat(18)}.txt`, bytes: Buffer.from('') }, { path: 'for-ann.labs@gmail.com.txt', bytes: Buffer.from('') }], me);
  assert.equal(named.length, 2);
  assert.doesNotMatch(named.join('\n'), /ghp_a1/);
  // What can be read in a file that isn't text, in two bytes a letter too, and a text file that is all that.
  const zeros = Buffer.from([0, 1, 2, 0, 200]);
  const wide = (words: string) => Buffer.from(words, 'utf16le');
  const binary = (...parts: Buffer[]) => privateThings([{ path: 'a.bin', bytes: Buffer.concat([zeros, ...parts, zeros]) }], me);
  for (const body of [Buffer.from('Author: ann.labs@gmail.com'), wide('Author: ann.labs@gmail.com'), wide('/Users/annlabs/x'), Buffer.from(`x-key sk-${'a1b2'.repeat(6)}`), Buffer.from('http://studio-mini.local:3000/')]) assert.equal(binary(body).length, 1, body.toString('latin1'));
  assert.match(privateThings([{ path: 'a.txt', bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), wide('one\nann.labs@gmail.com')]) }], me).join(), /a\.txt, line 2: an email/);
  // A picture's own bytes say all sorts by chance, and none of it is said.
  let seed = 7;
  const noise = Buffer.from(Array.from({ length: 2_000_000 }, () => (seed = (seed * 1103515245 + 12345) % 2147483648) >> 16 & 255));
  assert.deepEqual(binary(noise), []);
});

test('with --yes it opens one pull request, from your own account, with that file and no other', submitTest, async () => {
  const s = shared();
  let refs = 0;
  s.answers.push(
    [/^GET repos\/mikecann\/threadbear-plugins\/git\/ref\/heads\/main$/, { object: { sha: 'f'.repeat(40) } }],
    [/^GET repos\/mikecann\/threadbear-plugins\/pulls\?/, []],
    [/^POST repos\/mikecann\/threadbear-plugins\/forks$/, { full_name: 'Ann-Labs/threadbear-plugins-1' }],
    [/^POST repos\/Ann-Labs\/threadbear-plugins-1\/merge-upstream$/, {}],
    // A fork takes a moment to be there.
    [/^POST repos\/Ann-Labs\/threadbear-plugins-1\/git\/refs$/, () => (++refs < 3 ? 'gh: Not Found (HTTP 404)' : {})],
    [/^PUT repos\/Ann-Labs\/threadbear-plugins-1\/contents\/plugins\/ann-labs\/page-weight\.json$/, {}],
    [/^POST repos\/mikecann\/threadbear-plugins\/pulls$/, { html_url: 'https://github.com/mikecann/threadbear-plugins/pull/4' }],
  );
  const r = await run(['submit', s.dir], { yes: true }, s.deps);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /https:\/\/github\.com\/mikecann\/threadbear-plugins\/pull\/4/);
  assert.equal(s.waited.length, 2);
  const wrote = s.wrote();
  // One that's from a time ago is brought up to the list as it is now before anything's put on it.
  assert.deepEqual(wrote.slice(0, 3).map((c) => c.args[5]), [`repos/${LIST}/forks`, 'repos/Ann-Labs/threadbear-plugins-1/merge-upstream', 'repos/Ann-Labs/threadbear-plugins-1/git/refs']);
  assert.deepEqual(wrote[1]!.input, { branch: 'main' });
  const [ref, file, pull] = wrote.slice(-3);
  assert.ok(ref && file && pull);
  assert.ok(s.calls.some((c) => c.args[5] === `repos/${LIST}/contents/plugins/ann-labs/page-weight.json?ref=${'f'.repeat(40)}`), 'whether it is listed is asked of the commit the branch starts at');
  const branch = `plugin-page-weight-${s.commit.slice(0, 8)}`;
  assert.deepEqual(ref.input, { ref: `refs/heads/${branch}`, sha: 'f'.repeat(40) });
  const put = file.input as { branch: string; content: string };
  assert.equal(put.branch, branch);
  assert.deepEqual(JSON.parse(Buffer.from(put.content, 'base64').toString()), { repo: 'Ann-Labs/page-weight', commit: s.commit });
  assert.deepEqual([(pull.input as { head: string }).head, (pull.input as { base: string }).base], [`Ann-Labs:${branch}`, 'main']);
  for (const c of s.calls) assert.deepEqual(c.args.slice(0, 4), ['api', '--hostname', 'github.com', '--method']);
});

test("with --yes again it finds the one that's open, and with no list yet, or the same version on it, it sends nothing", submitTest, async () => {
  const s = shared();
  const has = (body: unknown) => ({ encoding: 'base64', content: Buffer.from(JSON.stringify(body)).toString('base64').replace(/(.{20})/g, '$1\n') });
  s.answers.push(
    [/^GET repos\/mikecann\/threadbear-plugins\/git\/ref\/heads\/main$/, { object: { sha: 'f'.repeat(40) } }],
    [/^GET repos\/mikecann\/threadbear-plugins\/pulls\?/, [{ html_url: 'https://github.com/mikecann/threadbear-plugins/pull/4', head: { sha: 'e'.repeat(40) } }]],
    [/^GET repos\/mikecann\/threadbear-plugins\/contents\/plugins\/ann-labs\/page-weight\.json\?ref=e{40}$/, has({ repo: 'Ann-Labs/page-weight', commit: s.commit })],
  );
  const open = await run(['submit', s.dir], { yes: true }, s.deps);
  assert.deepEqual([open.code, s.wrote()], [0, []]);
  assert.match(open.out, /already.*pull\/4/);

  const list = tmpDir();
  fs.mkdirSync(path.join(list, 'plugins/ann-labs'), { recursive: true });
  fs.writeFileSync(path.join(list, 'blocked.json'), '{"blocked":[]}');
  fs.writeFileSync(path.join(list, 'plugins/ann-labs/page-weight.json'), JSON.stringify({ repo: 'Ann-Labs/page-weight', commit: s.commit }));
  s.github.repos[LIST]!.commits.built!.files['index.json'] = (await buildList(readListFolder(list, path.join(list, 'built')), s.github.ask, 0)).index;
  const same = await run(['submit', s.dir], { yes: true }, s.deps);
  assert.deepEqual([same.code, s.wrote()], [1, []]);
  assert.match(same.out + same.err, /on the list already/);
  s.write({ 'new.txt': 'x' });
  s.push();
  assert.match((await run(['submit', s.dir], {}, s.deps)).out, /newer version/);

  // A list nothing has been built from yet is still one to send to.
  delete s.github.repos[LIST]!.commits.built;
  assert.match((await run(['submit', s.dir], {}, s.deps)).out, /opens a pull request/);

  delete s.github.repos[LIST];
  const none = await run(['submit', s.dir], {}, s.deps);
  assert.equal(none.code, 0);
  assert.match(none.out, /no list to send it to yet/);
  const sent = await run(['submit', s.dir], { yes: true }, s.deps);
  assert.deepEqual([sent.code, s.wrote()], [1, []]);
});

test('with --yes a name that is taken is left as it is, and another is used', submitTest, async () => {
  const s = shared();
  const branch = `plugin-page-weight-${s.commit.slice(0, 8)}`;
  const taken = new Set([branch, `${branch}-2`]);
  s.answers.push(
    [/^GET repos\/mikecann\/threadbear-plugins\/git\/ref\/heads\/main$/, { object: { sha: 'f'.repeat(40) } }],
    // One that's open from a branch of that name, and has something else in it.
    [new RegExp(`^GET repos/mikecann/threadbear-plugins/pulls\\?.*${branch}$`), [{ html_url: 'https://github.com/mikecann/threadbear-plugins/pull/9', head: { sha: 'e'.repeat(40) } }]],
    [/^GET repos\/mikecann\/threadbear-plugins\/pulls\?/, []],
    [/^POST repos\/mikecann\/threadbear-plugins\/forks$/, { full_name: 'Ann-Labs/threadbear-plugins' }],
    // One with changes of its own can't be brought up to date, which needn't matter.
    [/merge-upstream$/, 'gh: There are merge conflicts (HTTP 409)'],
    [/^POST repos\/Ann-Labs\/threadbear-plugins\/git\/refs$/, () => (taken.has((s.calls.at(-1)!.input as { ref: string }).ref.slice('refs/heads/'.length)) ? 'gh: Reference already exists (HTTP 422)' : {})],
    [/^PUT repos\/Ann-Labs\/threadbear-plugins\/contents\//, {}],
    [/^POST repos\/mikecann\/threadbear-plugins\/pulls$/, { html_url: 'https://github.com/mikecann/threadbear-plugins/pull/10' }],
  );
  const r = await run(['submit', s.dir], { yes: true }, s.deps);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /pull\/10/);
  const sent = s.wrote();
  assert.ok(sent.every((c) => c.args[4] !== 'PATCH' && c.args[4] !== 'DELETE' && !JSON.stringify(c.input).includes('force')));
  assert.equal((sent.at(-1)!.input as { head: string }).head, `Ann-Labs:${branch}-3`);
  assert.equal((sent.at(-2)!.input as { branch: string }).branch, `${branch}-3`);
  // One that can't be started at all says why its copy of the list couldn't be.
  const stuck = shared();
  stuck.answers.push(...s.answers.filter(([q]) => !/git\\\/refs/.test(q.source)), [/git\/refs$/, 'gh: Object does not exist (HTTP 422)']);
  const no = await run(['submit', stuck.dir], { yes: true }, stuck.deps);
  assert.equal(no.code, 1);
  assert.match(no.err, /github\.com\/Ann-Labs\/threadbear-plugins.*can't be brought up to date.*merge conflicts/s);
});

test('submit tells an agent to ask first, before it does anything', async () => {
  const r = await run(['submit']);
  assert.equal(r.code, 1);
  assert.match(r.err, /tb plugin submit/);
  const tb = path.join(import.meta.dirname, '../../src/cli.ts');
  const help = execFileSync(process.execPath, [tb, 'plugin', '--help'], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, THREADBEAR_HOME: path.join(tmpDir(), 'home') } });
  assert.match(help, /tb plugin submit <folder> \[--yes\].*\n[^]*always asks them first/);
});
