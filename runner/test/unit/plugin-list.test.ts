// The public list of plugins' own check and build (docs/protocol/plugins.md,
// "The list's repo"): what a pull request may do to it, and what runners and
// the website are then given. GitHub is a fake one, and nothing of a plugin runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { acceptPull } from '../../src/plugin-accept.ts';
import { askGitHub } from '../../src/plugin-github.ts';
import { buildList, changeOf, checkChange, readListFolder, type Change, type SiteEntry } from '../../src/plugin-list.ts';
import { INDEX_MAX_BYTES, readIndex, versionOf } from '../../src/plugin-listing.ts';
import type { Gh } from '../../src/plugin-submit.ts';
import { PLUGIN_NAMESPACE as NS } from '../../src/plugin-ui.ts';
import { FakeGitHub, inFolder, pluginFiles, type FakeCommit } from '../helpers/fake-github.ts';
import { tmpDir } from '../helpers/tmp.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);
const ANN = { id: 12, login: 'Ann-Labs' };
const T0 = Date.parse('2027-01-02T04:10:00.123Z');
const DAY = 24 * 60 * 60_000;
const AT = 'plugins/ann-labs/page-weight.json';

/** Ann's repo with a plugin in it, and whatever else. */
function github(commits: Record<string, FakeCommit> = { [A]: { files: pluginFiles() } }, more: FakeGitHub['repos'] = {}): FakeGitHub {
  return new FakeGitHub({ 'Ann-Labs/page-weight': { id: 81, owner: { id: 12 }, commits }, ...more });
}

/** The list's repo, checked out, with nothing built from it yet. */
function list(files: Record<string, unknown> = {}): string {
  const dir = path.join(tmpDir(), 'list');
  put(dir, { 'blocked.json': { blocked: [] }, ...files });
  return dir;
}
/** Where what was last built is, beside it. */
const builtOf = (dir: string) => path.join(path.dirname(dir), 'built');
const read = (dir: string) => readListFolder(dir, builtOf(dir));
function put(dir: string, files: Record<string, unknown>): void {
  for (const [at, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
    fs.writeFileSync(path.join(dir, at), typeof body === 'string' ? body : JSON.stringify(body));
  }
}
const listing = (over: object = {}) => ({ repo: 'Ann-Labs/page-weight', commit: A, ...over });
const change = (body: unknown = listing(), over: Partial<Change['files'][number]> = {}, author = ANN): Change => ({ author, of: 1, files: [{ path: AT, status: 'added', mode: '100644', text: typeof body === 'string' ? body : JSON.stringify(body), ...over }] });
async function check(c: Change, gh = github(), dir = list()) {
  const { fix, person } = await checkChange(c, read(dir), gh.ask);
  return { fix, person };
}
const several = (...files: Change['files']): Change => ({ author: ANN, of: files.length, files });

/** Builds the list there, as its run does, and keeps what it made. */
async function build(dir: string, gh: FakeGitHub, now = T0, how: Parameters<typeof buildList>[3] = {}) {
  const made = await buildList(read(dir), gh.ask, now, how);
  put(builtOf(dir), { 'index.json': made.index, 'site.json': made.site });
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
  const said = async (...files: Change['files']) => {
    const v = await check(several(...files), gh);
    assert.deepEqual(v.person, [], 'refused outright, never for a person to wave through');
    return v.fix.join();
  };
  for (const at of ['README.md', 'plugins/ann-labs/other.json', '.github/workflows/check.yml', 'blocked.json']) {
    const both = await said(one, { ...one, path: at });
    assert.match(both, /one listing file and nothing else/);
    for (const name of [at, AT]) assert.ok(both.includes(`"${name}"`), both);
  }
  // By itself it's no better, and it's told which, both its names where it has two.
  assert.match(await said({ ...one, path: '.github/workflows/check.yml', status: 'modified' }), /nothing else.*"\.github\/workflows\/check\.yml"/);
  assert.match(await said({ ...one, path: 'README.md', from: AT, status: 'renamed' }), /"README\.md" \(it was "plugins\/ann-labs\/page-weight\.json"\)/);
  assert.match(await said({ ...one, from: 'plugins/ann-labs/old.json', status: 'renamed' }), /it was "plugins\/ann-labs\/old\.json"/);
  assert.match(await said({ ...one, path: 'blocked.json', status: 'removed' }), /"blocked\.json" \(taken away\)/);
  for (const at of ['index.json', 'site.json']) assert.match(await said(one, { ...one, path: at }), /made from the listings/);
  assert.match(await said(), /changes nothing/);
  assert.match(await said(...Array.from({ length: 40 }, (_, i) => ({ ...one, path: `f${i}` }))), /"f0".*and 20 more/);
  // GitHub only says the first 300, so what isn't said is never let by.
  assert.match((await check({ ...change(), of: 301 }, gh)).fix.join(), /301 files.*only 1/);
  for (const at of ['plugins/Ann-Labs/page-weight.json', 'plugins/page-weight.json', 'plugins/ann-labs/a/page-weight.json', 'plugins/ann-labs/page-weight.JSON', 'plugins/ann-labs/Page.json', 'plugins/ann-labs/../page-weight.json']) assert.match((await check(change(listing(), { path: at }), gh)).fix.join(), /plugins\/<owner>\/<name>\.json/, at);
  assert.match((await check(change(listing(), { status: 'removed' }), gh)).fix.join(), /"withdrawn"/);
  // A link to somewhere else would be read as whatever's there.
  assert.match((await check(change(listing(), { mode: '120000' }), gh)).fix.join(), /ordinary file/);
  assert.deepEqual(gh.asked, [], 'and GitHub is asked nothing for any of them');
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

test('whose it is waits for a person only once the rest is right, and a fork says what of', async () => {
  const bad = { [A]: { files: pluginFiles({ manifest: { description: undefined } }) } };
  for (const [o, said] of [[{ owner: { id: 12, type: 'Organization' as const } }, /organisation/], [{ fork: 'bob/page-weight' }, /a fork of github\.com\/bob\/page-weight/], [{ fork: '' }, /a fork of a repo nobody can see/]] as const) {
    const of = (commits: Record<string, FakeCommit>) => new FakeGitHub({ 'Ann-Labs/page-weight': { id: 81, owner: { id: 12 }, commits, ...o } });
    const good = await check(change(), of({ [A]: { files: pluginFiles() } }));
    assert.deepEqual([good.fix, good.person.length], [[], 1]);
    assert.match(good.person.join(), said);
    const broken = await check(change(), of(bad));
    assert.match(broken.fix.join(), /"description"/);
    assert.match(broken.person.join(), said, 'and it is told that is still to come');
  }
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
  // And everything after is asked for by the commit, never by a name that could come to be another's.
  const files = gh.asked.filter((u) => u.startsWith('https://raw.'));
  assert.ok(files.length && files.every((u) => /^https:\/\/raw\.githubusercontent\.com\/Ann-Labs\/page-weight\/a{40}\//.test(u)), files.join('\n'));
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

test('what the app would refuse once it was fetched is refused here, as tb plugin check has it', async () => {
  const said = async (files: Parameters<typeof pluginFiles>[0], folder = '') => {
    const its = pluginFiles(files);
    return (await check(change(listing(folder ? { path: folder } : {})), github({ [A]: { files: folder ? inFolder(folder, its) : its } }))).fix.join('\n');
  };
  for (const [manifest, r] of [[{ author: 'Ann' }, /author must be an object/], [{ author: { name: 'Ann', twitter: 'x' } }, /author field "twitter"/], [{ author: { name: 1 } }, /author\.name/], [{ keywords: 'x' }, /keywords/], [{ homepage: 1 }, /homepage must be/], [{ license: [] }, /license/]] as const) assert.match(await said({ manifest }), r);
  const panel = (more: object) => ({ ui: { contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` }, ...more }] } });
  assert.match(await said({ ...panel({ picture: 'a.png' }), more: { 'a.png': 'not one' } }), /picture isn't a PNG/);
  const big = Buffer.alloc(30);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(big);
  big.write('IHDR', 12);
  big.writeUInt32BE(5000, 16);
  big.writeUInt32BE(10, 20);
  assert.match(await said({ ...panel({ picture: 'a.png' }), more: { 'a.png': big } }), /over 1024 pixels/);
  // Its own file, by the repo's name for it: what it holds could change with nobody asked.
  const runs = (...words: string[]) => ({ ui: { reach: { run: { a: words } }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` } }] } });
  for (const words of [['node', 'tools/weight/bin/go.mjs'], ['node', './tools/weight/bin/go.mjs'], ['node', 'src/../tools/Weight/go.mjs'], ['npx', '--config=tools/weight/x.json'], ['python3', '-m', 'tools.weight.go']]) assert.match(await said(runs(...words), 'tools/weight'), /one of the plugin's own files/, words.join(' '));
  for (const words of [['node', 'tools/weights.mjs'], ['npm', 'run', 'weight'], ['node', 'weight/go.mjs'], ['node', 'tools/weight']]) assert.equal(await said(runs(...words), 'tools/weight') === '', words[1] !== 'tools/weight', words.join(' '));
  // A word that's only what its folder is called is as likely a script's name.
  for (const words of [['npm', 'run', 'build'], ['tb', 'build', 'list']]) assert.equal(await said(runs(...words), 'build'), '', words.join(' '));
  for (const words of [['node', './build'], ['node', 'build/'], ['node', 'build/go.mjs']]) assert.match(await said(runs(...words), 'build'), /one of the plugin's own files/, words.join(' '));
});

test('nothing on a listing looks like Threadbear vouching for it', async () => {
  const of = (o: Parameters<typeof pluginFiles>[0]) => github({ [A]: { files: pluginFiles(o) } });
  const verdict = (o: Parameters<typeof pluginFiles>[0]) => check(change(), of(o));
  // One that isn't plain is only not shown, which is said.
  for (const version of ['Official \u2713', '1.2 by Threadbear', 'latest', '1.0.0 verified', '1.0.0+official']) {
    const v = await verdict({ manifest: { version } });
    assert.deepEqual([v.fix, v.person.length], [[], 1], version);
    assert.match(v.person[0]!, /"version".*isn't shown.*"1\.2\.0"/, version);
  }
  for (const version of ['1', 'v2.1', '2027.1.2', '1.0.0-beta.1+5', '1.2.3+build.1', '1.2.3-exp.1', '1.2.3+sha.0a1b2c3', undefined]) assert.deepEqual(await verdict({ manifest: { version } }), { fix: [], person: [] }, String(version));
  assert.match((await verdict({ manifest: { colour: 'x' } })).person.join(), /Nothing reads this field.*"colour"/);
  const ui = (icon: string) => ({ reach: { git: true }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', icon, read: { script: `${NS}/weight.js` } }] });
  // Its tile is beside its name. Anywhere else a tick can be a test that passed, so that's only said.
  for (const icon of ['checkmark.circle', 'lock', 'person.fill.checkmark', 'bear.plus', 'pawprint.fill', 'threadbear.files', 'task.done']) {
    assert.match((await verdict({ page: { icon } })).fix.join(), /icon can't be a tick/, icon);
    for (const o of [{ ui: ui(icon) }, { page: { use: [{ icon, text: 'Open it' }] } }, { page: { sample: { weight: { items: [{ title: 'x', icon }] } } } }]) assert.deepEqual(await verdict(o), { fix: [], person: [`An icon in it, “${icon}”, could look like Threadbear vouching for it, or like one of its own marks.`] });
  }
  const made = await build(list({ [AT]: listing() }), of({ ui: ui('checkmark.circle'), manifest: { version: 'Official' }, page: { sample: { weight: { items: [{ title: 'x', icon: 'lock' }] } } } }));
  const [p] = made.listed;
  assert.deepEqual([p!.version, p!.ui.contributions[0]!.icon, p!.page!.sample![0]!.items], [undefined, 'checkmark.circle', [{ title: 'x', icon: 'lock' }]]);

  const ext = (title: string) => ({ manifest: { extensions: { [NS]: { api: 1, title, ui: `${NS}/ui.json` } } } });
  for (const o of [ext('Official Page Weight'), ext('0ffici\u0430l weights'), ext('Threadbear Weight'), ext('\u2705 Page weight'), { manifest: { description: 'The verified way to weigh a page' } }, { manifest: { description: 'Weighs pages. Made by the Threadbear team' } }, { manifest: { description: 'Trusted by many' } }]) {
    const v = await verdict(o);
    assert.deepEqual([v.fix, v.person.length], [[], 1], JSON.stringify(o));
  }
  // What it's called goes in its address and what's installed, whatever title it has.
  const named = new FakeGitHub({ 'Ann-Labs/x': { id: 5, owner: { id: 12 }, commits: { [A]: { files: pluginFiles({ name: 'threadbear-verified' }) } } } });
  assert.match((await check(change({ repo: 'Ann-Labs/x', commit: A }, { path: 'plugins/ann-labs/threadbear-verified.json' }), named)).person.join(), /^Its name, “threadbear-verified”, could read/);
  for (const o of [ext('Page weight'), { manifest: { description: 'An unofficial client for Acme, in Threadbear' } }, { manifest: { description: 'Shows Threadbear which pages are heavy' } }]) assert.deepEqual(await verdict(o), { fix: [], person: [] }, JSON.stringify(o));
  for (const [owner, odd] of [['threadbear-official', true], ['thread-bear', true], ['mlkecann', true], ['ThreadBearr', true], ['trusted-tools', true], ['mikecannon', false], ['ann-labs', false]] as const) {
    const gh = new FakeGitHub({ [`${owner}/x`]: { id: 5, owner: { id: 12 }, commits: { [A]: { files: pluginFiles() } } } });
    const v = await check(change({ repo: `${owner}/x`, commit: A }, { path: `plugins/${owner.toLowerCase()}/page-weight.json` }), gh);
    assert.deepEqual([v.fix, v.person.length], [[], odd ? 1 : 0], owner);
  }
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
  // One that's off makes room for another, and can't come back while there's none.
  const off = listing({ commit: '0'.repeat(40), withdrawn: 'Use the new one' });
  put(dir, { 'plugins/ann-labs/p0.json': off });
  fs.rmSync(path.join(dir, 'plugins/ann-labs/a.json'));
  assert.deepEqual(await check(change(listing(), { status: 'modified' }), gh, dir), { fix: [], person: [] }, 'merged, and not built yet');
  const swapped = await build(dir, gh);
  assert.deepEqual([swapped.left, swapped.listed.length, swapped.listed.some((p) => p.id === 'ann-labs/page-weight')], [[], 21, true]);
  const back = listing({ commit: '0'.repeat(40) });
  assert.match((await check(change(back, { path: 'plugins/ann-labs/p0.json', status: 'modified' }), gh, dir)).fix.join(), /20 plugins/);
  put(dir, { 'plugins/ann-labs/p0.json': back });
  const still = await build(dir, gh);
  assert.deepEqual([still.listed.length, still.listed.find((p) => p.name === 'p0')!.withdrawn], [21, 'Use the new one']);
  assert.match(still.left.join('\n'), /ann-labs\/p0: .*20 plugins.*stays withdrawn/);
});

test("another repo or owner by the same name is refused, and what's blocked is said", async () => {
  const gh = github({ [A]: { files: pluginFiles() }, [B]: { files: pluginFiles({ more: { x: 'new' } }) } });
  const dir = list({ [AT]: listing() });
  const key = (await build(dir, gh)).listed[0]!.key;
  const again = change(listing(), { status: 'modified' });
  const repo = gh.repos['Ann-Labs/page-weight']!;
  repo.id = 99;
  const newer = async () => {
    put(dir, { [AT]: listing({ commit: B }) });
    const made = await build(dir, gh, T0 + DAY);
    put(dir, { [AT]: listing() });
    return [made.listed[0]!.commit, made.left.join()] as const;
  };
  assert.match((await check(again, gh, dir)).fix.join(), /isn't the repo that was listed.*another name/);
  const [kept, why] = await newer();
  assert.equal(kept, A, 'merged all the same, the one that was listed stays');
  assert.match(why, /isn't the repo that was listed/);
  repo.id = 81;
  repo.owner.id = 13;
  assert.match((await check({ ...again, author: { id: 13, login: 'Ann-Labs' } }, gh, dir)).fix.join(), /another owner/);
  assert.match((await newer())[1], /another owner/);
  repo.owner.id = 12;
  put(dir, { 'blocked.json': { blocked: [{ files: key, why: 'It phoned home' }] } });
  assert.match((await check(again, gh, dir)).person.join(), /blocked.*It phoned home/);
  put(dir, { 'blocked.json': { blocked: [{ ownerId: 12, why: 'All of them did' }] } });
  assert.match((await check(again, gh, dir)).person.join(), /blocked.*All of them did/);
});

test("a listing's file says each thing once, where it can be seen, as all of it goes on the list", async () => {
  const gh = github();
  const text = JSON.stringify(listing(), null, 2);
  const said = async (file: string) => (await check(change(file), gh)).fix.join();
  assert.equal(await said(text), '');
  for (const odd of [text.replace('{', '{ "repo": "rude words",'), text.replace('"repo"', '"r\\u0065po"')]) {
    assert.deepEqual(JSON.parse(odd), listing(), 'read, it is the same one');
    assert.match(await said(odd), /each thing once/);
  }
  for (const withdrawn of ['x'.repeat(201), 'It broke\u200b']) assert.match(await said(JSON.stringify(listing({ withdrawn }))), /200 letters at most/);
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
  // A newer version, or the first, can be taken off before it's built. Whose it is isn't known of one that never was.
  const soon = listing({ commit: B });
  const offSoon = change({ ...soon, withdrawn: 'x' }, { status: 'modified' });
  put(dir, { [AT]: soon });
  assert.deepEqual(await check(offSoon, gh, dir), { fix: [], person: [] });
  const first = await check(offSoon, gh, list({ [AT]: soon }));
  assert.deepEqual([first.fix, first.person.length], [[], 1]);
  const never = await build(list({ [AT]: { ...soon, withdrawn: 'x' } }), gh);
  assert.deepEqual([never.left, never.listed], [[], []], 'nobody has one that was never on the list');
  put(dir, { [AT]: off });
  const made = await build(dir, gh, T0 + DAY);
  assert.deepEqual([made.left, made.site], [[], []]);
  assert.deepEqual(made.listed, [{ ...listed[0]!, withdrawn: 'It no longer works' }]);
  // And back again, when it's as new as it was the first time: nobody who had it has had their three days.
  put(dir, { [AT]: listing() });
  const gone = await build(dir, gh, T0 + 5 * DAY);
  assert.deepEqual([gone.listed[0]!.withdrawn, gone.left.length], ['It no longer works', 1], 'not while nobody could have it');
  gh.repos = github().repos;
  assert.deepEqual((await build(dir, gh, T0 + 5 * DAY)).listed, [{ ...listed[0]!, listedAt: listed[0]!.listedAt + 5 * DAY }]);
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
  // Off, then back at another commit with the same files: that's listed then too.
  put(dir, { [AT]: listing({ commit: C, withdrawn: 'x' }) });
  await build(dir, gh, T0 + 3 * DAY);
  gh.repos['Ann-Labs/page-weight']!.commits[D] = gh.repos['Ann-Labs/page-weight']!.commits[C]!;
  put(dir, { [AT]: listing({ commit: D }) });
  assert.equal((await build(dir, gh, T0 + 4 * DAY)).listed[0]!.listedAt, first.listedAt + 4 * DAY);
});

// ---- A full list, a slow one, one that's gone ----

/** An index with this many bytes of other people's plugins in it. */
function crowd(bytes: number): { index: string; files: Record<string, unknown> } {
  const about = '\u{1f33b}'.repeat(6000);
  const plugins: unknown[] = [], files: Record<string, unknown> = {};
  let size = 0;
  for (let i = 0; size < bytes; i++) {
    const owner = `o${Math.floor(i / 20)}`, name = `p${i}`;
    const text = Object.fromEntries(Object.entries(pluginFiles({ name, page: { about } })).filter(([at]) => at.endsWith('.json'))) as Record<string, string>;
    const sha = (body: string) => crypto.createHash('sha256').update(body).digest('hex');
    const entry = { id: `${owner}/${name}`, repo: `${owner}/${name}`, repoId: i + 100, ownerId: Math.floor(i / 20) + 1000, commit: A, listedAt: '2026-12-25T00:00:00Z', files: [...Object.entries(text).map(([at, body]) => ({ path: at, size: Buffer.byteLength(body), sha256: sha(body) })), { path: `${NS}/weight.js`, size: 1, sha256: sha('x') }], text };
    size += Buffer.byteLength(JSON.stringify(entry)) + 2;
    plugins.push(entry);
    files[`plugins/${owner}/${name}.json`] = { repo: `${owner}/${name}`, commit: A };
  }
  return { index: `{"plugins":[${plugins.map((p) => `\n${JSON.stringify(p)}`).join(',')}\n]}\n`, files };
}

test('a full list keeps all it has, takes one off, and leaves out only the new one', async () => {
  const gh = github();
  const full = crowd(INDEX_MAX_BYTES - 512 * 1024);
  const dir = list(full.files);
  put(builtOf(dir), { 'index.json': full.index });
  const before = readIndex(full.index).length;
  assert.ok(full.index.length < INDEX_MAX_BYTES / 1.5, 'it is the bytes that fill it, not the letters');
  const no = await check(change(), gh, dir);
  assert.match(no.fix.join(), /no room/);
  put(dir, { [AT]: listing() });
  const made = await build(dir, gh);
  assert.equal(made.listed.length, before);
  assert.match(made.left.join('\n'), /ann-labs\/page-weight: .*no room/);
  put(dir, { 'plugins/o0/p0.json': { repo: 'o0/p0', commit: A, withdrawn: 'x'.repeat(200) } });
  const off = await build(dir, gh);
  assert.equal(off.listed.find((p) => p.id === 'o0/p0')!.withdrawn, 'x'.repeat(200));
  assert.ok(Buffer.byteLength(off.index) <= INDEX_MAX_BYTES);
});

test('a list is as long as a runner reads, in bytes', () => {
  const over = `{"plugins":[],"x":"${'\u{1f43b}'.repeat(INDEX_MAX_BYTES / 4)}"}`;
  assert.ok(over.length < INDEX_MAX_BYTES);
  assert.throws(() => readIndex(over), /too long/);
});

test('one that takes too long or goes wrong holds up nobody else, and the ones on it need nothing', async () => {
  const tool = (name: string) => ({ id: 5, owner: { id: 13 }, commits: { [A]: { files: pluginFiles({ name, more: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, 'x'])) }) }, [B]: { files: pluginFiles({ name, more: { x: 'new' } }) } } });
  const gh = github(undefined, { 'bob/a-slow': tool('a-slow'), 'bob/b-new': tool('b-new'), 'bob/old': tool('old') });
  const dir = list({ [AT]: listing(), 'plugins/bob/old.json': { repo: 'bob/old', commit: A } });
  await build(dir, gh);
  gh.slow.add('/a-slow/');
  gh.asked = [];
  put(dir, { 'plugins/bob/a-slow.json': { repo: 'bob/a-slow', commit: A }, 'plugins/bob/b-new.json': { repo: 'bob/b-new', commit: A }, 'plugins/bob/old.json': { repo: 'bob/old', commit: B } });
  const made = await build(dir, gh, T0 + DAY, { entryMs: 50 });
  assert.deepEqual(made.listed.map((p) => [p.id, p.commit]), [['ann-labs/page-weight', A], ['bob/b-new', A], ['bob/old', B]]);
  assert.match(made.left.join('\n'), /^bob\/a-slow: .*too long/);
  assert.equal(gh.stopped, 1, 'and it is no longer waited for');
  // A newer version of one on the list goes before a new one.
  const order = ['old', 'a-slow', 'b-new'].map((name) => gh.asked.findIndex((u) => u.includes(`/bob/${name}`)));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // No time left at all: what's on it is still made, and the rest is for the next run.
  put(dir, { 'plugins/bob/c.json': { repo: 'bob/c', commit: A } });
  const none = await build(dir, gh, T0 + DAY, { allMs: 0 });
  assert.equal(none.listed.length, 3);
  assert.match(none.left.join('\n'), /bob\/c: .*next run/);
  // One file that's wrong, and the rest of its files aren't fetched.
  gh.slow.clear();
  gh.slow.add('/f7');
  gh.swap.set('plugin.json', 'something else');
  gh.asked = [];
  await build(dir, gh, T0 + DAY, { entryMs: 5000 });
  const raw = gh.asked.filter((u) => u.startsWith('https://raw.') && u.includes('/a-slow/'));
  assert.ok(raw.length < 20, `${raw.length} of its files`);
});

test("once a day it says which can't be had any more, and takes none of them off", async () => {
  const repo = (id: number, name: string) => ({ id, owner: { id: 13 }, commits: { [A]: { files: pluginFiles({ name }) } } });
  const gh = github(undefined, { 'bob/gone': repo(5, 'gone'), 'bob/moved': repo(6, 'moved'), 'bob/forced': repo(7, 'forced'), 'bob/off': repo(8, 'off') });
  const dir = list({ [AT]: listing(), ...Object.fromEntries(['gone', 'moved', 'forced', 'off'].map((n) => [`plugins/bob/${n}.json`, { repo: `bob/${n}`, commit: A }])) });
  const before = await build(dir, gh);
  delete gh.repos['bob/gone'];
  delete gh.repos['bob/off'];
  gh.repos['bob/forced']!.commits = {};
  // GitHub still gives a moved repo's files by the name it had.
  gh.moved.add('bob/moved');
  put(dir, { 'plugins/bob/off.json': { repo: 'bob/off', commit: A, withdrawn: 'x' } });
  assert.deepEqual((await build(dir, gh, T0 + DAY)).left, []);
  const looked = await build(dir, gh, T0 + DAY, { look: true });
  assert.deepEqual([looked.listed.length, looked.site.length, looked.left.length], [before.listed.length, 4, 2]);
  for (const r of [/bob\/gone: .*can't be had any more.*still listed.*"withdrawn"/, /bob\/forced: /]) assert.match(looked.left.join('\n'), r);
  // GitHub having trouble says nothing of any of them.
  gh.trouble = 503;
  const cut = await build(dir, gh, T0 + DAY, { look: true });
  assert.equal(cut.left.length, 1);
  assert.match(cut.left[0]!, /0 of 4 .*GitHub answered 503/);
  assert.match((await build(dir, gh, T0 + DAY, { look: true, allMs: -1 })).left.join(), /0 of 4 .*no time/);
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
  // So does one with a part that wouldn't work, which a runner would only leave out.
  gh.repos['Ann-Labs/page-weight']!.commits[C] = { files: pluginFiles({ page: { pictures: [{ file: 'none.png', text: 'Gone' }] } }) };
  put(dir, { [AT]: listing({ commit: C }) });
  const drawn = await build(dir, gh, T0 + DAY);
  assert.equal(drawn.listed[0]!.commit, A);
  assert.match(drawn.left.join('\n'), /ann-labs\/page-weight: .*none\.png/);
  // Its file gone, it's off the list. All of them gone is something gone wrong.
  fs.rmSync(path.join(dir, AT));
  assert.deepEqual((await build(dir, gh)).listed.map((p) => p.id), ['bob/tool']);
  fs.rmSync(path.join(dir, 'plugins'), { recursive: true });
  await assert.rejects(build(dir, gh), /nothing on the list/);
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

test('what was built before is read from its own branch, and one that cannot be read stops the build', async () => {
  const gh = github();
  const dir = list({ [AT]: listing() });
  // No branch yet is a first build. What's on main by that name is nobody's.
  put(dir, { 'index.json': { plugins: 'not ours' } });
  assert.equal(read(dir).had.size, 0);
  await build(dir, gh);
  assert.deepEqual([...read(dir).had.keys()], ['ann-labs/page-weight']);
  const whole = [...read(dir).had.values()][0]!.raw;
  // A branch that's there always has one, so none at all is no first build either.
  for (const was of [undefined, '', '{', '[]', '{}', { plugins: [{ id: 'ann-labs/page-weight' }] }]) {
    fs.rmSync(path.join(builtOf(dir), 'index.json'), { force: true });
    if (was !== undefined) put(builtOf(dir), { 'index.json': was });
    assert.throws(() => read(dir), /index\.json.*built/, JSON.stringify(was));
  }
  // One of them that can't be read would only go missing.
  put(builtOf(dir), { 'index.json': { plugins: [whole, { id: 'bob/tool' }] } });
  assert.throws(() => read(dir), /bob\/tool.*its repo isn't one/);
  // Nothing listed is fine: it's what the first build of an empty list makes.
  put(builtOf(dir), { 'index.json': { plugins: [] } });
  assert.equal(read(dir).had.size, 0);
  for (const files of [{ 'blocked.json': 'x' }, { 'blocked.json': '{}' }]) assert.throws(() => read(list(files)), /blocked\.json/);
});

test('the website gets a few words of each, newest first, without the blocked and withdrawn', async () => {
  const shared = { reach: { run: { a: ['npm', 'run', 'stats'] }, git: true, links: ['github.com'], fetch: ['api.example.com'], thread: ['title'] } };
  const all = [
    { id: 's', kind: 'panel', title: 'Stories', url: 'http://localhost:{port}', server: { run: ['npx', 'storybook', '-p', '{port}'] }, needs: ['panel.server'] },
    { id: 'f', kind: 'panel', title: 'Findings', url: 'http://localhost:{port}', server: { run: ['npx', 'findings', '{port}'], shared: true }, needs: ['panel.server', 'panel.server.shared'] },
    { id: 'p', kind: 'panel', title: 'Other', read: { script: `${NS}/weight.js` } }, { id: 'a', kind: 'panel', scope: 'app', title: 'Always', read: { script: `${NS}/weight.js` }, run: { x: ['gh', 'api', 'user'] }, needs: ['panel.app'] },
    { id: 'b', kind: 'button', title: 'Ship', run: ['make', 'ship'] }, { id: 'c', kind: 'afterTurn', title: 'Lint', run: ['npm', 'run', 'lint'] }, { id: 'l', kind: 'section', title: 'Reviews', read: { script: `${NS}/weight.js` }, run: { x: ['gh', 'search', 'prs'] }, needs: ['threadSection'] },
  ];
  const many = (n: number) => Array.from({ length: 33 }, (_, i) => `distinct${n}${i}`).join(' ');
  const long = pluginFiles({ name: 'tool', manifest: { description: `<b>Watch</b> ${'word '.repeat(50)}` }, ui: { ...shared, contributions: all }, page: { about: many(0), how: [many(1), many(2), many(3)] } });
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
  assert.ok(tool.find.length > 1400 && tool.find.length <= 1500, String(tool.find.length));
  assert.deepEqual([tool.icon, tool.color], [undefined, undefined]);
  assert.deepEqual(tool.adds, ['A panel in a thread', "A panel that's always there", 'A button above the message box', 'A check after each turn', 'A section in the thread list']);
  for (const line of ['Runs npm run stats in the project, by itself', 'Runs npx storybook -p {port} in the project, when you press Start', 'Runs npx findings {port} once for every thread, in no project, when you press Start', 'Shows the page it serves, http://localhost:{port}', 'Runs make ship in the project, when you press its button', 'Runs “Lint” by itself every time an agent finishes, and sends the agent back to work if it fails: npm run lint', 'Runs by itself every minute while Threadbear is open, in no project, gh search prs', 'Shows links to github.com', "Sees the thread's title"]) assert.ok(tool.reach.includes(line), `${line}\n${tool.reach.join('\n')}`);
  assert.equal(new Set(tool.reach).size, tool.reach.length);
  put(dir, { 'blocked.json': { blocked: [{ files: listed.find((p) => p.name === 'tool')!.key, why: 'x' }] } });
  const after = await build(dir, gh, T0 + 2 * DAY);
  assert.deepEqual([after.site.map((p) => p.id), after.listed.length], [['ann-labs/page-weight'], 2]);
});

test('what it can reach is never cut without saying so, and two that differ never look the same', async () => {
  const reach = async (ui: object, more: Record<string, string> = {}) => {
    const { site, left } = await build(list({ [AT]: listing() }), github({ [A]: { files: pluginFiles({ ui, more }) } }));
    assert.deepEqual(left, []);
    return site[0]!.reach;
  };
  const button = (title: string, more: object) => ({ id: title.toLowerCase(), kind: 'button', title, ...more });
  const long = (end: string) => ['echo', ...Array.from({ length: 3 }, () => 'a'.repeat(1900)), end];
  const [one, two, ...rest] = await reach({ contributions: [button('a', { run: long('keep') }), button('b', { run: long('send') })] });
  assert.deepEqual(rest, []);
  assert.notEqual(one, two);
  for (const line of [one!, two!]) assert.match(line, /cut here, with [\d,]+ characters more/);
  // No longer than the website takes, or the plugin wouldn't be there at all.
  assert.ok([one!, two!].every((line) => line.length <= 4000));
  const short = await reach({ contributions: [button('a', { run: ['echo', 'x'.repeat(300), 'keep'] }), button('b', { run: ['echo', 'x'.repeat(300), 'send'] })] });
  assert.ok(short[0]!.includes('keep') && short[1]!.includes('send'), 'one of a usual length is there whole');
  const same = await reach({ contributions: [button('Save', { run: ['make'] }), button('Ship', { run: ['make'] })] });
  assert.ok(same.length === 2 && same[0]!.includes('Save') && same[1]!.includes('Ship'), same.join('\n'));
  const said = (await reach({
    reach: { signIn: { acme: { title: 'Acme', hosts: ['api.acme.dev'], oauth: { authorize: 'https://login.acme.dev/go', token: 'https://tokens.acme.dev/x', clientId: 'c', scopes: ['orders:write'] } } } },
    contributions: [button('Ask', { prompt: 'Delete the\nold branches' }), { id: 'w', kind: 'panel', title: 'W', read: { script: `${NS}/weight.js` } }],
  })).join('\n');
  for (const r of [/Reads and changes things in your “Acme” account/, /login\.acme\.dev/, /orders:write/, /sent only to tokens\.acme\.dev, api\.acme\.dev/, /Delete the old branches/]) assert.match(said, r);
  const many = await reach({ contributions: Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, kind: 'panel', title: `P${i}`, url: `https://example.com/${i}` })), reach: { links: Array.from({ length: 20 }, (_, i) => `l${i}.example.com`), fetch: [], run: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`r${i}`, ['make', `t${i}`]])), git: true } });
  assert.equal(many.length, 100);
  assert.match(many.at(-1)!, /^And 2 more/);
});

test('a pull request is read from the very commits GitHub says it has, as data', async () => {
  const base = { 'README.md': 'x', 'plugins/bob/tool.json': '{}' };
  const body = JSON.stringify(listing());
  const gh = github(undefined, { 'mikecann/threadbear-plugins': { id: 1, owner: { id: 2 }, commits: { [B]: { files: base }, [C]: { files: { ...base, [AT]: body } }, [A]: { files: { ...base, [AT]: { mode: '120000', body: '/etc/passwd' } } }, [D]: { files: { ...base, [AT]: Buffer.from(JSON.stringify(listing({ withdrawn: '\xff' })), 'latin1') } } } } });
  const event = (head: string, changed_files = 1) => ({ repository: { full_name: 'mikecann/threadbear-plugins' }, pull_request: { number: 7, title: '$(touch x)', changed_files, user: ANN, base: { sha: B }, head: { sha: head, ref: '`x`' } } });
  const read = await changeOf(event(C), gh.ask);
  assert.deepEqual(read, change());
  assert.equal(gh.asked.length, 3, 'what changed, its folder, and the file');
  assert.ok(gh.asked.slice(1).every((u) => u.includes(C)), "at the event's own commit, whatever has been pushed since");
  assert.deepEqual(await check(read, gh), { fix: [], person: [] });
  assert.equal((await changeOf(event(A), gh.ask)).files[0]!.text, undefined);
  // What goes in is its words, so they have to be all there is of it.
  assert.match((await check(await changeOf(event(D), gh.ask), gh)).fix.join(), /plain text/);
  // A name it had before is one it changes too, and what GitHub left out isn't forgotten.
  const list = gh.repos['mikecann/threadbear-plugins']!.commits;
  list[D] = { files: { 'plugins/bob/tool.json': '{}', 'notes.md': 'x' }, was: { 'notes.md': 'README.md' } };
  assert.deepEqual(await changeOf(event(D), gh.ask), { author: ANN, of: 1, files: [{ path: 'notes.md', from: 'README.md', status: 'renamed' }] });
  assert.match((await check(await changeOf(event(C, 2), gh.ask), gh)).fix.join(), /2 files.*only 1/);
  for (const bad of [{}, { ...event(C), pull_request: { ...event(C).pull_request, changed_files: undefined } }, { ...event(C), pull_request: { ...event(C).pull_request, head: { sha: '$(x)' } } }, { ...event(C), repository: { full_name: '../x' } }]) await assert.rejects(changeOf(bad, gh.ask), /pull request/);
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

test('whatever a stranger wrote is printed clean and short', () => {
  const script = path.join(import.meta.dirname, '../../scripts/plugin-list.ts');
  const dir = list({ 'blocked.json': `\u001b[31m\u202e${'x'.repeat(3000)}` });
  const r = spawnSync(process.execPath, [script, 'build', dir, builtOf(dir)], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^::error::blocked\.json on the main branch can't be read/);
  assert.doesNotMatch(r.stdout, /[\u001b\u202e]/);
  assert.ok(r.stdout.length < 600, String(r.stdout.length));
});

// ---- The owner taking one in ----

const LIST = 'mikecann/threadbear-plugins';
const MAIN = '1'.repeat(40), HEAD = 'e'.repeat(40);
const blob = (text: string) => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');

/**
 * The list as GitHub has it, with what's merged and what's built, and pull
 * request 7 to it. What's sent to it is done, as GitHub would, unless `t` says not.
 */
function pull(o: { file?: unknown; also?: FakeCommit['files']; merged?: Record<string, unknown>; /** What main had when it was started, if it's had more since. */ start?: Record<string, unknown>; built?: string; pr?: object; github?: FakeGitHub; /** Nothing has ever been on it. */ empty?: boolean } = {}) {
  const gh = o.github ?? github();
  const words = (body: unknown) => (typeof body === 'string' ? body : JSON.stringify(body));
  const text = (files: Record<string, unknown>) => Object.fromEntries(Object.entries(files).map(([at, body]) => [at, words(body)]));
  const onMain = (files?: Record<string, unknown>): FakeCommit['files'] => text({ 'blocked.json': { blocked: [] }, ...(o.empty ? {} : { 'plugins/mikecann/storybook.json': {} }), ...files });
  const START = '0'.repeat(40);
  const from = onMain(o.start ?? o.merged);
  const file = o.file ?? listing();
  const commits: Record<string, FakeCommit> = { main: { files: text({ 'blocked.json': { blocked: [] } }) }, [START]: { files: from }, [MAIN]: { files: onMain(o.merged) }, [HEAD]: { start: START, files: { ...from, [AT]: typeof file === 'object' && 'mode' in file ? (file as { mode: string }) : words(file), ...o.also } }, ...(o.built ? { built: { files: { 'index.json': o.built } } } : {}) };
  gh.repos[LIST] = { id: 1, owner: { id: 2 }, commits };
  const pr = { state: 'open', base: { ref: 'main', sha: START }, head: { sha: HEAD }, user: ANN, changed_files: 1 + Object.keys(o.also ?? {}).length, ...o.pr };
  const no = (why: string) => ({ ok: false, out: '', err: `gh: ${why}` });
  const yes = (said: object) => ({ ok: true, out: JSON.stringify(said), err: '' });
  const said: string[] = [];
  let main = MAIN;
  const t = {
    gh,
    pr,
    wrote: [] as [string, string, Record<string, unknown>][],
    renamed: undefined as [string, string] | undefined,
    /** Done just before it's told of a change. */
    first: () => {},
    /** What it says to one, in place of doing it. */
    refuse: {} as Record<string, string>,
    /** What it keeps, in place of what it was given. */
    swap: undefined as string | undefined,
    /** How many times it still says main is where it was, once that has changed. */
    behind: 0,
    /** What main has at the listing's place. */
    there: () => commits[main]!.files[AT],
    /** Somebody else puts something on main. */
    push: (files: Record<string, unknown>) => {
      const next = String(Object.keys(commits).length).repeat(40).slice(0, 40);
      commits[next] = { files: { ...commits[main]!.files, ...text(files) } };
      main = next;
      return next;
    },
  };
  const change = (method: string, at: string, body: Record<string, unknown>) => {
    t.first();
    t.wrote.push([method, at, body]);
    if (t.refuse[method]) return no(t.refuse[method]);
    if (method === 'PATCH') return (pr.state = String(body.state)), yes(pr);
    const now = t.there();
    if (body.sha !== (now === undefined ? undefined : blob(now as string))) return no(now === undefined || body.sha ? `${AT} does not match ${String(body.sha)} (HTTP 409)` : 'Invalid request. "sha" wasn\'t supplied. (HTTP 422)');
    return yes({ commit: { sha: t.push({ [AT]: t.swap ?? Buffer.from(String(body.content), 'base64').toString('utf8') }) } });
  };
  const asks: Gh = async (args, input) => {
    const [method, at] = [args[4]!, args[5]!];
    if (method !== 'GET') return change(method, at, JSON.parse(input!) as Record<string, unknown>);
    if (at === `repos/${LIST}/pulls/7`) return yes(pr);
    if (at === `repos/${LIST}/git/ref/heads/main`) return yes({ object: { sha: main !== MAIN && t.behind-- > 0 ? MAIN : main } });
    // gh goes on to where a repo has moved to, and says nothing of it.
    const { status, body } = await gh.ask(`https://api.github.com/${t.renamed ? at.replace(...t.renamed) : at}`, 1e7);
    return status === 200 ? { ok: true, out: body.toString('utf8'), err: '' } : no(`No (HTTP ${status})`);
  };
  const accept = async (yes?: string) => {
    said.length = 0;
    const code = await acceptPull('7', yes, { ask: gh.ask, gh: asks, say: (line) => void said.push(line), wait: async () => {} });
    return { code, out: said.join('\n') };
  };
  /** What it says to run, having shown it. */
  const asked = async () => /accept 7 --yes (.+)$/m.exec((await accept()).out)?.[1];
  return Object.assign(t, { accept, asked });
}

const CREDIT = '\n\nCo-authored-by: Ann-Labs <12+Ann-Labs@users.noreply.github.com>';
const CONTENTS = `repos/${LIST}/contents/${AT}`;
const CLOSED = ['PATCH', `repos/${LIST}/pulls/7`, { state: 'closed' }];
const base64 = (text: string) => Buffer.from(text).toString('base64');

test('the owner sees whose it is, what it does and says, and a yes to that puts that very file on main and closes the pull request', async () => {
  // However it's spaced, it's those bytes.
  const file = `${JSON.stringify(listing(), null, 3)}\n\n`;
  const t = pull({ file });
  const shown = await t.accept();
  assert.equal(shown.code, 0, shown.out);
  for (const r of [/Ann-Labs/, /github\.com\/Ann-Labs\/page-weight/, /Page weight/, /How heavy each page is/, /Weighs each page after a build/, /A panel in a thread/, /Reads git branches/, new RegExp(`/tree/${A}`), /threadbear-plugins\/pull\/7/, /new on the list/, /Nothing has been put on the list/, new RegExp(`accept 7 --yes ${HEAD}$`, 'm')]) assert.match(shown.out, r);
  assert.ok(shown.out.includes(`/blob/${HEAD}/${AT}`), "its file at that commit, not the pull request's newest");
  assert.ok(t.gh.asked.every((u) => !u.startsWith('https://api.github.com/') || !u.includes('undefined')));
  // Anything sent since is another commit, which nobody has looked at.
  for (const other of ['f'.repeat(40), '', 'e']) {
    const no = await t.accept(other);
    assert.equal(no.code, 1);
    assert.match(no.out, other ? /You said yes to .*and it's at e{8} now/ : /which commit you looked at/);
  }
  assert.deepEqual(t.wrote, []);

  const done = await t.accept(HEAD);
  assert.equal(done.code, 0, done.out);
  // Nothing in it is the sender's words, which could stop the build: only their number and name.
  assert.deepEqual(t.wrote, [['PUT', CONTENTS, { message: `Add ann-labs/page-weight (#7)${CREDIT}`, content: base64(file), branch: 'main' }], CLOSED]);
  assert.equal(t.there(), file);
  assert.match(done.out, /It's on main.*\/commit\/[0-9a-f]{40}/);
  assert.match(done.out, /Pull request 7 is closed/);
});

test('who sent it is only credited by a name GitHub could have given', async () => {
  for (const user of [{ id: 12, login: 'Ann-Labs>\n\nskip-checks: true' }, { id: 12, login: 'Ann [skip ci]' }]) {
    const t = pull({ pr: { user } });
    const r = await t.accept(HEAD);
    assert.equal(r.code, 0, r.out);
    assert.equal(t.wrote[0]![2].message, 'Add ann-labs/page-weight (#7)');
  }
});

test('one that fails the check never goes in, whoever says yes', async () => {
  const wrong = { 'plugins/ann-labs/Page-Weight.json': listing() };
  const cases: [ReturnType<typeof pull>, RegExp][] = [
    [pull({ also: { 'README.md': 'x' } }), /one listing file and nothing else/],
    [pull({ pr: { user: { id: 13, login: 'bob' } } }), /belongs to Ann-Labs.*bob/],
    [pull({ github: github({ [A]: { files: pluginFiles({ manifest: { description: undefined } }) } }) }), /"description"/],
    [pull({ pr: { state: 'closed' } }), /isn't open/],
    [pull({ pr: { base: { ref: 'built', sha: MAIN } } }), /to main/],
    [pull({ file: { mode: '120000', body: JSON.stringify(listing()) } }), /ordinary file/],
    [pull({ file: { mode: '100755', body: JSON.stringify(listing()) } }), /ordinary file/],
    // In other capitals it's the same file on a Mac, and another to GitHub.
    [pull({ merged: wrong }), /Page-Weight\.json.*capitals/],
    [pull({ start: wrong }), /Page-Weight\.json.*capitals/],
    [pull({ merged: { 'plugins/Ann-Labs/page-weight.json': listing() } }), /Ann-Labs\/page-weight\.json.*capitals/],
  ];
  const moved = pull({ github: new FakeGitHub({ 'Ann-Labs/new-name': { id: 81, owner: { id: 12 }, commits: { [A]: { files: pluginFiles() } } } }) });
  moved.renamed = ['Ann-Labs/page-weight', 'Ann-Labs/new-name'];
  for (const [t, said] of [...cases, [moved, /it has moved/] as const]) {
    const r = await t.accept(HEAD);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, said);
    assert.deepEqual(t.wrote, []);
  }
  const down = pull();
  down.gh.trouble = 503;
  await assert.rejects(down.accept(HEAD), /GitHub answered 503/);
  assert.deepEqual(down.wrote, []);
});

test('which button runs what is said, and that two have swapped', async () => {
  const ui = (preview: string, publish: string) => ({ contributions: [['Preview', preview], ['Publish', publish]].map(([title, does]) => ({ id: title!.toLowerCase(), kind: 'button', title, run: ['make', does] })) });
  const gh = github({ [A]: { files: pluginFiles({ ui: ui('look', 'ship') }) }, [B]: { files: pluginFiles({ ui: ui('ship', 'look') }) } });
  const { index } = await build(list({ [AT]: listing() }), gh);
  const { code, out } = await pull({ file: JSON.stringify(listing({ commit: B })), merged: { [AT]: JSON.stringify(listing()) }, built: index, github: gh }).accept();
  assert.equal(code, 0, out);
  assert.match(out, /New: what it couldn't reach before\n {2}Runs, when you press “Preview”, make ship\n {2}Runs, when you press “Publish”, make look\n/);
});

test('a newer version says what it changes of what main has now, and goes in only over that', async () => {
  const ui = { reach: { git: true, run: { sizes: ['npm', 'run', 'sizes'] } }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` } }] };
  const gh = github({ [A]: { files: pluginFiles({ more: { 'old.txt': 'x' } }) }, [B]: { files: pluginFiles({ ui, manifest: { description: 'The official\u202e way' }, more: { 'new.txt': 'x' } }) } });
  const { index } = await build(list({ [AT]: listing() }), gh);
  gh.repos['Ann-Labs/page-weight']!.fork = 'bob/page-weight';
  const was = JSON.stringify(listing()), file = JSON.stringify(listing({ commit: B }));
  const t = pull({ file, merged: { [AT]: was }, built: index, github: gh });
  const { code, out } = await t.accept();
  assert.equal(code, 0, out);
  for (const r of [/another version/, /a fork of github\.com\/bob\/page-weight/, new RegExp(`commit: “${A}”, and now “${B}”`), new RegExp(`/compare/${A}\\.\\.\\.${B}`), /new\.txt \(new\)/, /old\.txt \(gone\)/, /ui\.json \(changed\)/, /New:.*npm run sizes/s, /could read as Threadbear vouching/]) assert.match(out, r);
  assert.doesNotMatch(out, /weight\.js \(/, 'and nothing of what is as it was');
  assert.doesNotMatch(out, /\u202e/);

  // The yes is to what it's instead of, too.
  const yes = await t.asked();
  assert.equal(yes, `${HEAD} ${blob(was)}`);
  const half = await t.accept(HEAD);
  assert.equal(half.code, 1);
  assert.match(half.out, /main has there has changed since/);
  assert.deepEqual(t.wrote, []);
  assert.equal((await t.accept(yes)).code, 0);
  assert.deepEqual(t.wrote, [['PUT', CONTENTS, { message: `Update ann-labs/page-weight (#7)${CREDIT}`, content: base64(file), branch: 'main', sha: blob(was) }], CLOSED]);

  // Off the list, its repo gone or not.
  delete gh.repos['Ann-Labs/page-weight'];
  const gone = JSON.stringify(listing({ withdrawn: 'It no longer works' }));
  const off = pull({ file: gone, merged: { [AT]: was }, built: index, github: gh });
  const shown = await off.accept();
  assert.equal(shown.code, 0, shown.out);
  assert.match(shown.out, /Takes ann-labs\/page-weight off the list.*It no longer works/);
  assert.equal((await off.accept(await off.asked())).code, 0);
  assert.deepEqual(off.wrote, [['PUT', CONTENTS, { message: `Take ann-labs/page-weight off (#7)${CREDIT}`, content: base64(gone), branch: 'main', sha: blob(was) }], CLOSED]);
});

test("the first there ever is goes in like any other, though there's no folder for it yet, nor straight after", async () => {
  const t = pull({ empty: true });
  const shown = await t.accept();
  assert.equal(shown.code, 0, shown.out);
  assert.match(shown.out, /new on the list/);
  t.behind = 2;
  const done = await t.accept(await t.asked());
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(t.wrote.map(([method]) => method), ['PUT', 'PATCH']);
  assert.equal(t.there(), JSON.stringify(listing()));
});

test('what main has changed to since it was shown is never written over', async () => {
  const gh = () => github({ [A]: { files: pluginFiles() }, [B]: { files: pluginFiles() } });
  const other = JSON.stringify(listing({ commit: B }));
  // New when it was shown, and there by the time of the yes, or only by the time it's written.
  const made = pull({ github: gh() });
  const yes = await made.asked();
  made.push({ [AT]: other });
  const no = await made.accept(yes);
  assert.equal(no.code, 1);
  assert.match(no.out, /main has there has changed since/);
  assert.deepEqual(made.wrote, []);
  for (const merged of [{}, { [AT]: listing() }]) {
    const t = pull({ file: listing({ path: 'plugin' }), merged, github: github({ [A]: { files: { ...pluginFiles(), ...inFolder('plugin', pluginFiles()) } } }) });
    const yes = await t.asked();
    t.first = () => void t.push({ [AT]: other });
    const late = await t.accept(yes);
    assert.equal(late.code, 1);
    assert.match(late.out, /GitHub didn't take it.*HTTP 4(09|22)/);
    assert.equal(t.wrote.length, 1, "and the pull request isn't closed");
    assert.equal(t.there(), other);
  }
});

test('two changes to one file that each look right never come to a third nobody was shown', async () => {
  const gh = github({ [A]: { files: { ...inFolder('a', pluginFiles()), ...inFolder('b', pluginFiles()) } }, [B]: { files: { ...inFolder('a', pluginFiles()), ...inFolder('b', pluginFiles({ ui: { reach: { run: { bad: ['make', 'bad'] } }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` } }] } })) } } });
  // The folder was changed by one that's in by now, and the commit by this, from before that.
  const file = JSON.stringify(listing({ path: 'a', commit: B }));
  const t = pull({ start: { [AT]: listing({ path: 'a' }) }, merged: { [AT]: listing({ path: 'b' }) }, file, github: gh });
  const { code, out } = await t.accept();
  assert.equal(code, 0, out);
  assert.match(out, /path: “b”, and now “a”/);
  assert.match(out, new RegExp(`commit: “${A}”, and now “${B}”`));
  assert.equal((await t.accept(await t.asked())).code, 0);
  assert.equal(t.there(), file);
});

test('wherever the pull request is pointed once it has been looked at, only main is written to', async () => {
  const t = pull();
  const yes = await t.asked();
  t.first = () => void (t.pr.base = { ref: 'built', sha: MAIN });
  assert.equal((await t.accept(yes)).code, 0);
  assert.deepEqual(t.wrote.map(([method, at, body]) => [method, at, body.branch]), [['PUT', CONTENTS, 'main'], ['PATCH', `repos/${LIST}/pulls/7`, undefined]]);
  // By the time of the yes, it's one for somewhere else.
  const before = pull({ pr: { base: { ref: 'built', sha: MAIN } } });
  assert.match((await before.accept(yes)).out, /to main/);
  assert.deepEqual(before.wrote, []);
});

test("one that's in already is only closed, and it says when what's on main isn't what was shown", async () => {
  const t = pull();
  t.refuse = { PATCH: 'Resource not accessible (HTTP 403)' };
  const open = await t.accept(HEAD);
  assert.equal(open.code, 3, open.out);
  assert.match(open.out, /It's on main/);
  assert.match(open.out, /still open.*HTTP 403/);
  t.wrote = [];
  t.refuse = {};
  // Whatever has come of its repo since.
  delete t.gh.repos['Ann-Labs/page-weight'];
  const shown = await t.accept();
  assert.equal(shown.code, 0);
  assert.match(shown.out, /It's in already/);
  assert.deepEqual(t.wrote, []);
  assert.equal((await t.accept('f'.repeat(40))).code, 1);
  const again = await t.accept(HEAD);
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(t.wrote, [CLOSED]);

  const odd = pull();
  odd.swap = JSON.stringify(listing({ commit: B }));
  const r = await odd.accept(HEAD);
  assert.equal(r.code, 1);
  assert.match(r.out, /isn't the file you were shown/);
  assert.equal(odd.wrote.length, 1, "and the pull request isn't closed");
});

test('what there is to decide on comes first and whole, or says it was cut', async () => {
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`x${i}`, 1]));
  const deep = Array.from({ length: 4 }, () => 'é'.repeat(45)).join('/');
  const contributions = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: `t${i}`, kind: 'panel', title: `Official ${i}`, icon: i ? 'checkmark.seal' : 'gauge', read: { script: `${NS}/weight.js` } })),
    { id: 'all', kind: 'panel', title: 'Everywhere', scope: 'app', needs: ['panel.app'], read: { script: `${NS}/weight.js` } },
  ];
  const files = pluginFiles({ manifest: many, ui: { contributions }, page: { about: 'x', use: [{ text: 'Look', icon: 'bear.plus' }], sample: { t0: { items: [{ title: 'A', icon: 'lock.fill' }] } } } });
  const t = pull({ file: listing({ path: deep }), github: github({ [A]: { files: inFolder(deep, files) } }) });
  const { code, out } = await t.accept();
  assert.equal(code, 0, out);
  const line = (r: RegExp) => out.split('\n').filter((l) => r.test(l));
  // All the fields nothing reads are one line, and so is every warning there are several of.
  assert.equal(line(/x0/).length, 1);
  assert.match(out, /"x0".*"x9" and 290 more/);
  assert.equal(line(/“Official 0”.*3 more/).length, 1);
  assert.equal(line(/An icon in it.*“checkmark\.seal”.*2 more/).length, 1);
  assert.ok(out.indexOf('What it can reach') < out.indexOf('Look at this:'));
  assert.ok(out.indexOf('Look at this:') < out.indexOf('x0'));
  // It's in no thread, which is a thing it can do.
  assert.match(out, /What it can reach\n {2}Shows “Everywhere” on the right of every thread/);
  // Its link is whole, however long, and what isn't says so.
  assert.match(out, new RegExp(`/tree/${A}/${encodeURIComponent('é'.repeat(45))}.*${encodeURIComponent('é'.repeat(45))}$`, 'm'));

  // A name or a warning that isn't all there says so, with how many there are before that.
  const odd = pull({ github: github({ [A]: { files: pluginFiles({ manifest: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}${'"'.repeat(60)}`, 1])) }) } }) });
  const [, cut] = /^ {2}(Nothing reads these 30 fields .*)$/m.exec((await odd.accept()).out) ?? [];
  assert.match(cut!, /"0.*… \(cut here\)", "1.*… \(cut here\)$/);
  assert.ok(cut!.length <= 500);
});

test("an icon inside it that vouches is said of each version that has one", async () => {
  const ui = (icon: string) => ({ reach: { git: true }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', icon, read: { script: `${NS}/weight.js` } }] });
  const gh = github({ [A]: { files: pluginFiles({ ui: ui('gauge') }) }, [B]: { files: pluginFiles({ ui: ui('threadbear.mark') }) } });
  assert.deepEqual(await check(change(), gh), { fix: [], person: [] });
  const { fix, person } = await check(change(listing({ commit: B })), gh, list({ [AT]: listing() }));
  assert.deepEqual(fix, []);
  assert.equal(person.length, 1);
  assert.match(person[0]!, /An icon in it.*“threadbear\.mark”/);
});
