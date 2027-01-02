// The public list of plugins' own check and build (docs/protocol/plugins.md,
// "The list's repo"): what a pull request may do to it, and what runners and
// the website are then given. GitHub is a fake one, and nothing of a plugin runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { askGitHub } from '../../src/plugin-github.ts';
import { buildList, changeOf, checkChange, readListFolder, type Change, type SiteEntry } from '../../src/plugin-list.ts';
import { readIndex, versionOf } from '../../src/plugin-listing.ts';
import { PLUGIN_NAMESPACE as NS } from '../../src/plugin-ui.ts';
import { FakeGitHub, inFolder, pluginFiles, type FakeCommit } from '../helpers/fake-github.ts';
import { tmpDir } from '../helpers/tmp.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const ANN = { id: 12, login: 'Ann-Labs' };
const T0 = Date.parse('2027-01-02T04:10:00.123Z');
const DAY = 24 * 60 * 60_000;
const AT = 'plugins/ann-labs/page-weight.json';

/** Ann's repo with a plugin in it, and whatever else. */
function github(commits: Record<string, FakeCommit> = { [A]: { files: pluginFiles() } }, more: FakeGitHub['repos'] = {}): FakeGitHub {
  return new FakeGitHub({ 'Ann-Labs/page-weight': { id: 81, owner: { id: 12 }, commits }, ...more });
}

/** The list's repo, checked out. */
function list(files: Record<string, unknown> = {}): string {
  const dir = tmpDir();
  put(dir, { 'blocked.json': { blocked: [] }, ...files });
  return dir;
}
function put(dir: string, files: Record<string, unknown>): void {
  for (const [at, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
    fs.writeFileSync(path.join(dir, at), typeof body === 'string' ? body : JSON.stringify(body));
  }
}
const listing = (over: object = {}) => ({ repo: 'Ann-Labs/page-weight', commit: A, ...over });
const change = (body: unknown = listing(), over: Partial<Change['files'][number]> = {}, author = ANN): Change => ({ author, files: [{ path: AT, status: 'added', mode: '100644', text: typeof body === 'string' ? body : JSON.stringify(body), ...over }] });
const check = (c: Change, gh = github(), dir = list()) => checkChange(c, readListFolder(dir), gh.ask);

/** Builds the list there, as its run does, and keeps what it made. */
async function build(dir: string, gh: FakeGitHub, now = T0) {
  const made = await buildList(readListFolder(dir), gh.ask, now);
  put(dir, { 'index.json': made.index, 'site.json': made.site });
  return { ...made, listed: readIndex(made.index), site: (JSON.parse(made.site) as { plugins: SiteEntry[] }).plugins };
}

test('a good listing passes, in capitals or not, and in a folder of its repo', async () => {
  assert.deepEqual(await check(change()), { fix: [], person: [] });
  assert.deepEqual(await check(change(listing({ repo: 'ann-labs/Page-Weight' }))), { fix: [], person: [] });
  const gh = github({ [A]: { files: { 'src/big.ts': 'x', ...inFolder('tools/weight', pluginFiles()) } } });
  assert.deepEqual(await check(change(listing({ path: 'tools/weight' })), gh), { fix: [], person: [] });
  assert.match((await check(change(), gh)).fix.join(), /no plugin\.json.*"path"/);
  assert.match((await check(change(listing({ path: 'tools/other' })), gh)).fix.join(), /no folder "tools\/other"/);
});

test('a pull request changes one listing file, and nothing else', async () => {
  const one = change().files[0]!;
  const gh = github();
  for (const files of [[one, { ...one, path: 'README.md' }], [one, { ...one, path: 'plugins/ann-labs/other.json' }]]) assert.match((await check({ author: ANN, files }, gh)).fix.join(), /one listing file and nothing else/);
  for (const at of ['plugins/Ann-Labs/page-weight.json', 'plugins/page-weight.json', 'plugins/ann-labs/a/page-weight.json', 'plugins/ann-labs/page-weight.JSON', 'plugins/ann-labs/Page.json', 'plugins/ann-labs/../page-weight.json']) assert.match((await check(change(listing(), { path: at }), gh)).fix.join(), /plugins\/<owner>\/<name>\.json/, at);
  assert.match((await check(change(listing(), { status: 'removed' }), gh)).fix.join(), /"withdrawn"/);
  assert.match((await check(change(listing(), { status: 'renamed' }), gh)).fix.join(), /one listing file/);
  // A link to somewhere else would be read as whatever's there.
  assert.match((await check(change(listing(), { mode: '120000' }), gh)).fix.join(), /ordinary file/);
  assert.deepEqual(gh.asked, [], 'and GitHub is asked nothing for any of them');
  for (const files of [[{ ...one, path: 'index.json' }, one], [{ ...one, path: 'site.json' }]]) assert.match((await check({ author: ANN, files }, gh)).fix.join(), /made from the listings/);
  // Not a listing at all: somebody improving the README, say.
  const other = await check({ author: ANN, files: [{ ...one, path: 'README.md' }, { ...one, path: '.github/workflows/check.yml' }] }, gh);
  assert.deepEqual([other.fix, other.person.length], [[], 1]);
  assert.equal((await check({ author: ANN, files: [] }, gh)).person.length, 1);
});

test('a listing says where a plugin is, and nothing else', async () => {
  const wrong: [unknown, RegExp][] = [
    ['not json', /JSON/], ['[]', /JSON/], [{ commit: A }, /"repo"/], [listing({ repo: 'https://github.com/a/b' }), /"repo"/], [listing({ repo: 'ann-labs/..' }), /"repo"/],
    [listing({ commit: 'main' }), /40/], [listing({ commit: A.toUpperCase() }), /40/], [listing({ path: '../x' }), /"path"/], [listing({ path: '' }), /"path"/], [listing({ path: '/abs' }), /"path"/],
    [listing({ title: 'Verified' }), /"title"/], [listing({ listedAt: '2020-01-01T00:00:00Z' }), /"listedAt"/], [listing({ withdrawn: '' }), /"withdrawn"/], [`${' '.repeat(5000)}{}`, /4 KB/],
  ];
  const gh = github();
  for (const [body, said] of wrong) assert.match((await check(change(body), gh)).fix.join(), said, JSON.stringify(body).slice(0, 80));
  assert.deepEqual(gh.asked, []);
  assert.match((await check(change(listing(), { text: undefined }), gh)).fix.join(), /4 KB/);
});

test("the file's folder and name are the repo's owner and the plugin's own name", async () => {
  assert.match((await check(change(listing(), { path: 'plugins/mikecann/page-weight.json' }))).fix.join(), /plugins\/ann-labs\//);
  assert.match((await check(change(listing(), { path: 'plugins/ann-labs/weight.json' }))).fix.join(), /page-weight/);
});

test("only a repo's owner can list what's in it, and an organisation's waits for a person", async () => {
  const other = await check(change(listing(), {}, { id: 13, login: 'bob' }));
  assert.match(other.fix.join(), /Ann-Labs.*bob/);
  // By GitHub's number: a name can be somebody else's by now.
  assert.equal((await check(change(listing(), {}, { id: 13, login: 'Ann-Labs' }))).fix.length, 1);
  const gh = github();
  gh.repos['Ann-Labs/page-weight']!.owner.type = 'Organization';
  const org = await check(change(listing(), {}, { id: 13, login: 'bob' }), gh);
  assert.deepEqual(org.fix, []);
  assert.match(org.person.join(), /organisation/);
});

test("a repo that isn't there, isn't public or has moved can't be listed", async () => {
  const gone = new FakeGitHub({});
  assert.match((await check(change(), gone)).fix.join(), /no public repo at github\.com\/Ann-Labs\/page-weight/);
  const hidden = github();
  hidden.repos['Ann-Labs/page-weight']!.private = true;
  assert.match((await check(change(), hidden)).fix.join(), /no public repo/);
  const moved = github();
  moved.moved.add('Ann-Labs/page-weight');
  assert.match((await check(change(), moved)).fix.join(), /moved/);
});

test("the commit has to be on the repo's main branch, as GitHub shows a fork's commits in it too", async () => {
  const gh = github({ [A]: { files: pluginFiles() }, [B]: { files: pluginFiles(), off: true } });
  assert.match((await check(change(listing({ commit: B })), gh)).fix.join(), /isn't on main/);
  assert.match((await check(change(listing({ commit: C })), gh)).fix.join(), /no commit cccccccc/);
  // Whatever its main branch is called.
  gh.repos['Ann-Labs/page-weight']!.main = 'release/v1';
  assert.deepEqual((await check(change(), gh)).fix, []);
  assert.ok(gh.asked.some((u) => u.includes(`/compare/${A}...release%2Fv1`)));
});

test('links, other repos inside it, bad names and too much of it are refused before any of it is fetched', async () => {
  const with_ = (more: object) => github({ [A]: { files: { ...pluginFiles(), ...more } } });
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, 'x']));
  const cases: [object, RegExp][] = [
    [{ 'notes.md': { mode: '120000', body: '/etc/passwd' } }, /"notes\.md" is a link/],
    [{ vendor: { mode: '160000' } }, /"vendor" is another repo/],
    [{ 'a:b.txt': 'x' }, /some computers can't have/], [{ 'Plugin.json': 'x' }, /one name on some computers/], [{ 'a/.git/config': 'x' }, /can't be in a plugin/],
    [many, /over 200 files/], [{ 'big.bin': Buffer.alloc(10 * 1024 * 1024) }, /10 MB/],
    [{ 'skills/a/SKILL.md': 'x' }, /Limited/], [{ 'mcp.json': '{}' }, /Limited/], [{ 'MCP.json': '{}' }, /Limited/],
  ];
  for (const [more, said] of cases) {
    const gh = with_(more);
    assert.match((await check(change(), gh)).fix.join(), said);
    assert.deepEqual(gh.asked.filter((u) => u.startsWith('https://raw.')), []);
  }
  const cut = github();
  cut.cutShort = true;
  assert.match((await check(change(), cut)).fix.join(), /too many files/);
  const long = with_(Object.fromEntries(Array.from({ length: 45_000 }, (_, i) => [`a-file-with-quite-a-long-name-${i}`, ''])));
  assert.match((await check(change(), long)).fix.join(), /too much of it/);
  // A folder that's a link, or another repo, on the way to it.
  const linked = with_({ tools: { mode: '120000', body: 'src' } });
  assert.match((await check(change(listing({ path: 'tools/weight' })), linked)).fix.join(), /"tools" isn't a folder/);
});

test("what the plugin's own files get wrong is said in words, all of it at once where it can be", async () => {
  const said = async (files: Parameters<typeof pluginFiles>[0]) => (await check(change(), github({ [A]: { files: pluginFiles(files) } }))).fix.join('\n');
  assert.match(await said({ more: { 'plugin.json': '{' } }), /plugin\.json isn't JSON/);
  assert.match(await said({ manifest: { extensions: {} } }), /adds nothing/);
  assert.match(await said({ manifest: { $schema: 'x' } }), /\$schema/);
  assert.match(await said({ ui: { reach: { files: ['~'] }, contributions: [{ id: 'a', kind: 'button', title: 'A', prompt: 'x' }] } }), /newer Threadbear/);
  assert.match(await said({ page: { about: 'x'.repeat(33_000) } }), /32 KB/);
  assert.match(await said({ more: { [`${NS}/page.json`]: Buffer.from([0x7b, 0xff, 0x7d]) } }), /page\.json" isn't plain text/);
  const several = await said({ manifest: { description: undefined }, ui: { contributions: [{ id: 'web', kind: 'panel', title: 'Web', url: 'http://localhost:1/', read: { script: `${NS}/weight.js` } }, { id: 'odd', kind: 'hologram', title: 'Odd' }] }, page: { icon: 'checkmark.seal', pictures: [{ file: 'none.png', text: 'Gone' }] } });
  for (const r of [/"description"/, /Web: list "panel\.url\.read"/, /Odd: .*hologram/, /icon can't be a tick/, /none\.png/]) assert.match(several, r);
});

test('a listing that would be the 21st of an owner is refused, and a newer version of one of the 20 is not', async () => {
  const names = Array.from({ length: 20 }, (_, i) => `p${i}`);
  const commits = Object.fromEntries([...names.map((name, i) => [String(i).padStart(40, '0'), { files: pluginFiles({ name }) }]), [A, { files: pluginFiles() }], [B, { files: pluginFiles({ name: 'p3', more: { x: 'new' } }) }]]) as Record<string, FakeCommit>;
  const gh = github(commits);
  const dir = list(Object.fromEntries(names.map((n, i) => [`plugins/ann-labs/${n}.json`, listing({ commit: String(i).padStart(40, '0') })])));
  assert.equal((await build(dir, gh)).listed.length, 20);
  assert.match((await check(change(), gh, dir)).fix.join(), /20 plugins/);
  assert.deepEqual(await check(change(listing({ commit: B }), { path: 'plugins/ann-labs/p3.json', status: 'modified' }), gh, dir), { fix: [], person: [] });
  // Merged all the same, it's the new one that's left out.
  put(dir, { 'plugins/ann-labs/a.json': listing(), [AT]: listing() });
  const made = await build(dir, gh);
  assert.deepEqual(made.listed.map((p) => p.name).sort(), [...names].sort());
  assert.match(made.left.join('\n'), /ann-labs\/page-weight: .*20 plugins/);
});

test("a changed repo or owner, and anyone or anything that's blocked, waits for a person", async () => {
  const gh = github();
  const dir = list({ [AT]: listing() });
  const key = (await build(dir, gh)).listed[0]!.key;
  const again = change(listing(), { status: 'modified' });
  const repo = gh.repos['Ann-Labs/page-weight']!;
  repo.id = 99;
  assert.match((await check(again, gh, dir)).person.join(), /isn't the same repo/);
  repo.id = 81;
  repo.owner.id = 13;
  assert.match((await check({ ...again, author: { id: 13, login: 'Ann-Labs' } }, gh, dir)).person.join(), /another owner/);
  repo.owner.id = 12;
  put(dir, { 'blocked.json': { blocked: [{ files: key, why: 'It phoned home' }] } });
  assert.match((await check(again, gh, dir)).person.join(), /blocked.*It phoned home/);
  put(dir, { 'blocked.json': { blocked: [{ ownerId: 12, why: 'All of them did' }] } });
  assert.match((await check(again, gh, dir)).person.join(), /blocked.*All of them did/);
});

test("taking one off is its owner's to do, even once the repo is gone, and people who have it are told", async () => {
  const gh = github();
  const dir = list({ [AT]: listing() });
  const { listed } = await build(dir, gh);
  const off = listing({ withdrawn: 'It no longer  works' });
  gh.repos = {};
  assert.deepEqual(await check(change(off, { status: 'modified' }), gh, dir), { fix: [], person: [] });
  const bob = await check(change(off, { status: 'modified' }, { id: 13, login: 'bob' }), gh, dir);
  assert.deepEqual([bob.fix, bob.person.length], [[], 1]);
  assert.match((await check(change(listing({ withdrawn: 'x', commit: B }), { status: 'modified' }), gh, dir)).fix.join(), /only add "withdrawn"/);
  assert.match((await check(change(off), gh)).fix.join(), /isn't on the list/);
  put(dir, { [AT]: off });
  const made = await build(dir, gh, T0 + DAY);
  assert.deepEqual([made.left, made.site], [[], []]);
  assert.deepEqual(made.listed, [{ ...listed[0]!, withdrawn: 'It no longer works' }]);
  // And back again.
  put(dir, { [AT]: listing() });
  assert.deepEqual((await build(dir, gh, T0 + DAY)).listed, listed);
});

test('the index is what a runner reads, and what GitHub says is all there is in it', async () => {
  const gh = github({ [A]: { files: { 'README.md': 'outside', ...inFolder('plugin', pluginFiles({ more: { 'bin/go.sh': { mode: '100755', body: '#!/bin/sh\n' } } })) } } });
  const made = await build(list({ [AT]: listing({ repo: 'ann-labs/page-weight', path: 'plugin' }) }), gh);
  assert.deepEqual(made.left, []);
  const [p] = made.listed;
  assert.deepEqual([p!.id, p!.by, p!.repo, p!.repoId, p!.ownerId, p!.path, p!.commit, p!.listedAt], ['ann-labs/page-weight', 'Ann-Labs', 'Ann-Labs/page-weight', 81, 12, 'plugin', A, Date.parse('2027-01-02T04:10:00Z')]);
  assert.deepEqual(p!.files.map((f) => [f.path, f.exec]).sort(), [[`${NS}/page.json`, undefined], [`${NS}/ui.json`, undefined], [`${NS}/weight.js`, undefined], ['bin/go.sh', true], ['plugin.json', undefined]]);
  assert.equal(p!.key, versionOf(p!.files));
  assert.equal(p!.page?.about, 'Weighs each page after a build.');
});

test('when a version went in is kept while its files are the same', async () => {
  const gh = github({ [A]: { files: pluginFiles() }, [B]: { files: pluginFiles() }, [C]: { files: pluginFiles({ more: { 'new.txt': 'x' } }) } });
  const dir = list({ [AT]: listing() });
  const first = (await build(dir, gh)).listed[0]!;
  put(dir, { [AT]: listing({ commit: B }) });
  const same = (await build(dir, gh, T0 + DAY)).listed[0]!;
  assert.deepEqual([same.commit, same.listedAt], [B, first.listedAt]);
  put(dir, { [AT]: listing({ commit: C }) });
  const newer = (await build(dir, gh, T0 + 2 * DAY)).listed[0]!;
  assert.equal(newer.listedAt, first.listedAt + 2 * DAY);
});

test("one that hasn't changed is left exactly as it was, with no need of GitHub", async () => {
  const gh = github();
  const dir = list({ [AT]: listing() });
  const { index } = await build(dir, gh);
  gh.asked = [];
  for (const broken of [() => (gh.trouble = 503), () => ((gh.trouble = undefined), (gh.repos = {}))]) {
    broken();
    const made = await build(dir, gh, T0 + DAY);
    assert.deepEqual([made.index, made.left, gh.asked], [index, [], []]);
  }
});

test("one that's wrong is left out and said, and a newer version that's wrong leaves the one before it", async () => {
  const gh = github({ [A]: { files: pluginFiles() }, [B]: { files: pluginFiles({ more: { 'mcp.json': '{}' } }) } }, { 'bob/tool': { id: 5, owner: { id: 13 }, commits: { [A]: { files: pluginFiles({ name: 'tool' }) } } } });
  const dir = list({ [AT]: listing(), 'plugins/bob/tool.json': { repo: 'bob/tool', commit: A }, 'plugins/bob/gone.json': { repo: 'bob/gone', commit: A }, 'plugins/bob/odd.json': 'nope', 'plugins/README.md': 'hello', 'plugins/.gitkeep': '' });
  if (process.platform !== 'win32') fs.symlinkSync('tool.json', path.join(dir, 'plugins/bob/link.json'));
  const made = await build(dir, gh);
  assert.deepEqual(made.listed.map((p) => p.id), ['ann-labs/page-weight', 'bob/tool']);
  for (const r of [/bob\/gone: .*no public repo/, /bob\/odd: .*JSON/, /plugins\/README\.md/, ...(process.platform === 'win32' ? [] : [/bob\/link/])]) assert.match(made.left.join('\n'), r);
  assert.doesNotMatch(made.left.join('\n'), /gitkeep/);
  put(dir, { [AT]: listing({ commit: B }) });
  const after = await build(dir, gh, T0 + DAY);
  assert.deepEqual(after.listed.map((p) => [p.id, p.commit]), [['ann-labs/page-weight', A], ['bob/tool', A]]);
  assert.match(after.left.join('\n'), /ann-labs\/page-weight: .*Limited.*version before/);
  // Its file gone, it's off the list.
  fs.rmSync(path.join(dir, AT));
  assert.deepEqual((await build(dir, gh)).listed.map((p) => p.id), ['bob/tool']);
});

test("a file that isn't what its commit has is never listed, and GitHub having trouble is nobody's fault", async () => {
  const gh = github();
  gh.swap.set(`${NS}/weight.js`, 'something else');
  await assert.rejects(check(change(), gh), /GitHub/);
  const made = await build(list({ [AT]: listing() }), gh);
  assert.equal(made.listed.length, 0);
  assert.equal(made.left.length, 1);
  for (const trouble of [500, 403, 429]) {
    const down = github();
    down.trouble = trouble;
    await assert.rejects(check(change(), down), /GitHub.*again/);
  }
});

test('an index or a list of blocked ones that cannot be read stops the build', () => {
  for (const files of [{ 'index.json': '{' }, { 'index.json': '[]' }, { 'blocked.json': 'x' }]) assert.throws(() => readListFolder(list(files)), /json/);
});

test('the website gets a few words of each, newest first, without the blocked and withdrawn', async () => {
  const shared = { reach: { run: { a: ['npm', 'run', 'stats'] }, git: true, links: ['github.com'], fetch: ['api.example.com'], thread: ['title'] } };
  const all = [
    { id: 's', kind: 'panel', title: 'Stories', url: 'http://localhost:{port}', server: { run: ['npx', 'storybook', '-p', '{port}'] }, needs: ['panel.server'] },
    { id: 'p', kind: 'panel', title: 'Other', read: { script: `${NS}/weight.js` } }, { id: 'a', kind: 'panel', scope: 'app', title: 'Always', read: { script: `${NS}/weight.js` }, run: { x: ['gh', 'api', 'user'] }, needs: ['panel.app'] },
    { id: 'b', kind: 'button', title: 'Ship', run: ['make', 'ship'] }, { id: 'c', kind: 'afterTurn', title: 'Lint', run: ['npm', 'run', 'lint'] }, { id: 'l', kind: 'section', title: 'Reviews', read: { script: `${NS}/weight.js` }, run: { x: ['gh', 'search', 'prs'] }, needs: ['threadSection'] },
  ];
  const long = pluginFiles({ name: 'tool', manifest: { description: `<b>Watch</b> ${'word '.repeat(50)}` }, ui: { ...shared, contributions: all }, page: { about: Array.from({ length: 90 }, (_, i) => `distinct${i}`).join(' ') } });
  const gh = github(undefined, { 'bob/tool': { id: 5, owner: { id: 13 }, commits: { [A]: { files: long }, [B]: { files: { ...long, x: 'y' } } } } });
  const dir = list({ [AT]: listing() });
  await build(dir, gh);
  put(dir, { 'plugins/bob/tool.json': { repo: 'bob/tool', commit: A } });
  const { site, listed, left } = await build(dir, gh, T0 + DAY);
  assert.deepEqual([left, site.map((p) => p.id)], [[], ['bob/tool', 'ann-labs/page-weight']]);
  const [tool, weight] = site as [SiteEntry, SiteEntry];
  assert.deepEqual(weight, {
    id: 'ann-labs/page-weight', by: 'Ann-Labs', title: 'Page weight', line: 'How heavy each page is', adds: ['A panel in a thread'], reach: ['Reads git branches, history and worktrees, and which files have changed'], icon: 'gauge', color: '#d93f72',
    find: weight.find, listedAt: '2027-01-02T04:10:00Z', url: `https://github.com/Ann-Labs/page-weight/tree/${A}`,
  });
  for (const word of ['page', 'weight', 'heavy', 'build', 'ann', 'git']) assert.ok(weight.find.split(' ').includes(word), word);
  assert.equal(weight.find, weight.find.toLowerCase());
  assert.ok(tool.line.startsWith('<b>Watch</b>') && tool.line.length <= 160, tool.line);
  assert.ok(tool.find.length <= 1500);
  assert.deepEqual([tool.icon, tool.color], [undefined, undefined]);
  assert.deepEqual(tool.adds, ['A panel in a thread', "A panel that's always there", 'A button above the message box', 'A check after each turn', 'A section in the thread list']);
  for (const line of ['Runs npm run stats in the project', 'Runs npx storybook -p {port} in the project, when you press Start', 'Shows a page from this computer', 'Runs make ship in the project, when you press its button', 'Runs npm run lint in the project, after a turn', 'Runs gh search prs, in none of your projects', 'Runs gh api user, in none of your projects', 'Shows links to github.com', 'Talks to api.example.com, and can send it what it reads', "Sees the thread's title"]) assert.ok(tool.reach.includes(line), `${line}\n${tool.reach.join('\n')}`);
  assert.equal(new Set(tool.reach).size, tool.reach.length);
  put(dir, { 'blocked.json': { blocked: [{ files: listed.find((p) => p.name === 'tool')!.key, why: 'x' }] } });
  const after = await build(dir, gh, T0 + 2 * DAY);
  assert.deepEqual([after.site.map((p) => p.id), after.listed.length], [['ann-labs/page-weight'], 2]);
});

test('a pull request is read from the very commits GitHub says it has, as data', async () => {
  const base = { 'README.md': 'x', 'plugins/bob/tool.json': '{}' };
  const body = JSON.stringify(listing());
  const gh = github(undefined, { 'mikecann/threadbear-plugins': { id: 1, owner: { id: 2 }, commits: { [B]: { files: base }, [C]: { files: { ...base, [AT]: body } }, [A]: { files: { ...base, [AT]: { mode: '120000', body: '/etc/passwd' } } } } } });
  const event = (head: string) => ({ repository: { full_name: 'mikecann/threadbear-plugins' }, pull_request: { number: 7, title: '$(touch x)', user: ANN, base: { sha: B }, head: { sha: head, ref: '`x`' } } });
  const read = await changeOf(event(C), gh.ask);
  assert.deepEqual(read, change());
  assert.deepEqual(await check(read, gh), { fix: [], person: [] });
  assert.equal((await changeOf(event(A), gh.ask)).files[0]!.text, undefined);
  for (const bad of [{}, { ...event(C), pull_request: { ...event(C).pull_request, head: { sha: '$(x)' } } }, { ...event(C), repository: { full_name: '../x' } }]) await assert.rejects(changeOf(bad, gh.ask), /pull request/);
});

test("GitHub's answers are held to a size, and its token goes to its API alone", async (t) => {
  const real = globalThis.fetch;
  t.after(() => void (globalThis.fetch = real));
  const sent: [string, string | null][] = [];
  const server = http.createServer((_, res) => res.end('x'.repeat(1000)));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const local = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  globalThis.fetch = (url, init) => {
    sent.push([String(url), new Headers(init?.headers).get('authorization')]);
    return real(local, { ...init, headers: {} });
  };
  const ask = askGitHub('secret');
  assert.equal((await ask('https://api.github.com/repos/a/b', 1000)).body.length, 1000);
  await assert.rejects(ask('https://raw.githubusercontent.com/a/b/c/d', 999), /bigger/);
  assert.deepEqual(sent.map(([, token]) => token), ['Bearer secret', null]);
  await assert.rejects(ask('https://example.com/', 10), /GitHub/);
});
