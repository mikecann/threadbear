// The website's Plugins page (docs/protocol/plugins.md, "On the website"): what the Worker lets
// through of the list on GitHub (site/plugin-list.mjs), and how the page finds one from what you
// type (site/src/plugins.js). Everything in the list is a stranger's words.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
// @ts-expect-error plain .mjs without types
import { createSiteServer } from '../../../site/scripts/serve.mjs';
// @ts-expect-error plain .mjs without types
import worker from '../../../site/worker.mjs';
// @ts-expect-error plain .mjs without types
import { LIST_MAX_BYTES, LIST_URL, fetchPluginList, readPluginList } from '../../../site/plugin-list.mjs';
// @ts-expect-error plain .js without types
import { makeAddLink, makeAskLink, makeReportLink, nameRepo, pickAsks, rankPlugins, splitReach } from '../../../site/src/plugins.js';

type Shown = { id: string; by: string; title: string; line: string; adds: string[]; reach: string[]; icon?: string; color?: string; find: string; listedAt: string; url: string };
/** A Worker has one and Node hasn't. */
const workerGlobals = globalThis as unknown as { caches: unknown };

const SITE = join(import.meta.dirname, '..', '..', '..', 'site');
const sample = readFileSync(join(SITE, 'scripts', 'sample-plugins.json'), 'utf8');
const four: Shown[] = readPluginList(sample).plugins;
const one = (over: Record<string, unknown> = {}) => ({ ...JSON.parse(sample).plugins[2], ...over });
const read = (...plugins: unknown[]): Shown[] => readPluginList(JSON.stringify({ plugins })).plugins;

// ------------------------------------------------------------ what's let through

test('the sample is a list the site would serve, every one of it', () => {
  assert.deepEqual(four.map((p) => p.title), ['Storybook', 'Pull requests', 'Page weight', 'Server status']);
  assert.equal(four.length, JSON.parse(sample).plugins.length);
});

test('one that reaches nothing, which is how a plugin that only draws something comes, is on the page', () => {
  const quiet = one({ reach: [] });
  assert.deepEqual(read(quiet).map((p) => p.reach), [[]]);
  assert.deepEqual(splitReach([]), { shown: [], rest: [] });
});

test("an entry that isn't right in any part is left out, and the rest stay", () => {
  const good = one({ id: 'ann/ok', by: 'Ann', url: `https://github.com/Ann/ok/tree/${'a'.repeat(40)}` });
  const wrong: Record<string, unknown>[] = [
    { id: 'Northwind-Labs/page-weight' },
    { id: 'northwind-labs/../x' },
    { id: 'northwind-labs/page-weight/more' },
    { id: 7 },
    // Somebody else's name on it.
    { by: 'mikecann' },
    { by: '<b>northwind-labs</b>' },
    { title: '' },
    { title: 'x'.repeat(101) },
    { title: { toString: 'no' } },
    { title: 'Page\u202eweight' },
    { title: 'Page\nweight' },
    { title: 'Page\u200bweight' },
    { line: 'x'.repeat(161) },
    { line: undefined },
    { adds: 'A panel' },
    { adds: [] },
    { adds: ['A panel', 7] },
    { reach: undefined },
    { reach: ['x'.repeat(4001)] },
    { reach: Array.from({ length: 101 }, () => 'Runs it') },
    { icon: '"><script>' },
    { color: 'red' },
    { color: '#fff;background:url(//x)' },
    { find: 'x'.repeat(1501) },
    { find: undefined },
    { listedAt: 'yesterday' },
    { listedAt: 1 },
    { url: 'javascript:alert(1)' },
    { url: 'https://evil.example/northwind-labs/page-weight' },
    { url: `https://github.com/evil/page-weight/tree/${'a'.repeat(40)}` },
    { url: 'https://github.com/northwind-labs/page-weight/tree/main' },
    { url: `https://github.com/northwind-labs/page-weight/tree/${'a'.repeat(40)}/../../../../settings` },
    { url: `https://github.com/northwind-labs/page-weight/tree/${'a'.repeat(40)}/x?y=1` },
  ];
  for (const over of wrong) {
    assert.deepEqual(read(one(over), good).map((p) => p.id), ['ann/ok'], JSON.stringify(over).slice(0, 90));
  }
  assert.deepEqual(read(null, 7, 'x', [], good).map((p) => p.id), ['ann/ok']);
  // Without a picture of its own it's still one.
  const plain = one();
  delete plain.icon;
  delete plain.color;
  assert.equal(read(plain).length, 1);
});

test("only what the page shows goes on, the first of two with one name, newest first", () => {
  const older = one({ id: 'ann/older', by: 'ann', url: `https://github.com/ann/x/tree/${'a'.repeat(40)}`, listedAt: '2026-01-01T00:00:00Z' });
  const [first, second, ...more] = read(older, one({ verified: true, html: '<b>' }), one({ title: 'Again' }));
  assert.equal(more.length, 0);
  assert.deepEqual([first.id, second.id], ['northwind-labs/page-weight', 'ann/older']);
  assert.equal(first.title, 'Page weight');
  assert.deepEqual(Object.keys(first).sort(), ['adds', 'by', 'color', 'find', 'icon', 'id', 'line', 'listedAt', 'reach', 'title', 'url']);
});

test("what isn't a list, or is one with nothing right in it, is refused rather than served as empty", () => {
  for (const text of ['', '<html>', '[]', '{}', '{"plugins":{}}', '{"plugins":[7]}']) assert.throws(() => readPluginList(text), Error, text);
  assert.deepEqual(readPluginList('{"plugins":[]}').plugins, []);
});

// ------------------------------------------------------------ asking GitHub

/** What Cloudflare's cache does for it, and a GitHub that says what it's told to. */
function atTheWorker(answer: () => Response | Promise<Response>) {
  const asked: { url: string; init: RequestInit }[] = [];
  const kept = new Map<string, Response>();
  const clock = { now: 1_000_000 };
  const deps = {
    fetch: async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      return answer();
    },
    cache: {
      match: async (key: string) => kept.get(key)?.clone(),
      put: async (key: string, value: Response) => void kept.set(key, value.clone()),
    },
    now: () => clock.now,
    timeoutMs: 50,
  };
  const titles = async () => {
    const text = await fetchPluginList(deps);
    return text === null ? null : JSON.parse(text).plugins.map((p: Shown) => p.title);
  };
  return { asked, clock, deps, kept, titles };
}
const list = (...titles: string[]) => new Response(JSON.stringify({ plugins: titles.map((title, i) => one({ id: `northwind-labs/p${i}`, title })) }));
const MINUTE = 60_000;

test('the list is asked for once in five minutes, from one address, with nothing of the visitor in it', async () => {
  let says = () => list('One');
  const { asked, clock, titles } = atTheWorker(() => says());
  assert.deepEqual(await titles(), ['One']);
  says = () => list('One', 'Two');
  clock.now += 5 * MINUTE - 1;
  assert.deepEqual(await titles(), ['One']);
  assert.equal(asked.length, 1);
  clock.now += 1;
  assert.deepEqual(await titles(), ['One', 'Two']);
  assert.equal(asked.length, 2);
  for (const { url, init } of asked) {
    assert.equal(url, 'https://raw.githubusercontent.com/mikecann/threadbear-plugins/built/site.json');
    assert.equal(url, LIST_URL);
    assert.deepEqual(Object.keys(init).sort(), ['redirect', 'signal']);
    // Workers have no "error", so one is turned away by its status.
    assert.equal(init.redirect, 'manual');
  }
});

test("while GitHub can't be reached, or says something odd, the last good list is served", async () => {
  let says: () => Response | Promise<Response> = () => list('Kept');
  const { asked, clock, titles } = atTheWorker(() => says());
  assert.deepEqual(await titles(), ['Kept']);
  const bad: (() => Response | Promise<Response>)[] = [
    () => Promise.reject(new Error('no network')),
    () => new Response('not found', { status: 404 }),
    () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
    () => new Response('<html>'),
    () => new Response('{"plugins":[{"id":7}]}'),
    () => new Response(`{"plugins":[],"x":"${'x'.repeat(LIST_MAX_BYTES)}"}`),
    // One that never ends: the time limit's.
    () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"plugins":[')) })),
  ];
  for (const [i, answer] of bad.entries()) {
    says = answer;
    clock.now += 5 * MINUTE;
    assert.deepEqual(await titles(), ['Kept'], `bad answer ${i}`);
    assert.equal(asked.length, i + 2, `bad answer ${i} was asked for`);
    // Nobody else waits on it for a minute.
    clock.now += MINUTE - 1;
    assert.deepEqual(await titles(), ['Kept']);
    assert.equal(asked.length, i + 2);
  }
  says = () => list('New');
  clock.now += 1;
  assert.deepEqual(await titles(), ['New']);
});

test('with none kept it says so, and a cache that will not keep it is no reason not to serve it', async () => {
  const { titles } = atTheWorker(() => new Response('', { status: 500 }));
  assert.equal(await titles(), null);
  const { deps } = atTheWorker(() => list('One'));
  deps.cache.put = () => Promise.reject(new Error('full'));
  deps.cache.match = () => Promise.reject(new Error('gone'));
  assert.deepEqual(JSON.parse((await fetchPluginList(deps))!).plugins.length, 1);
});

test("the Worker serves it at /plugins.json with the site's own headers, whatever's asked with it", async () => {
  const was = { fetch: globalThis.fetch, caches: workerGlobals.caches };
  const { deps, asked } = atTheWorker(() => list('One'));
  globalThis.fetch = deps.fetch as typeof fetch;
  workerGlobals.caches = { default: deps.cache };
  try {
    const ask = (init?: RequestInit) => worker.fetch(new Request('https://threadbear.mikecann.app/plugins.json?q=secret', { headers: { Cookie: 'a=b' }, ...init }), {});
    const got = await ask();
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('Content-Type'), 'application/json');
    assert.equal(got.headers.get('Cache-Control'), 'public, max-age=300');
    assert.equal(got.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal((await got.json()).plugins[0].title, 'One');
    assert.ok(!JSON.stringify(asked).includes('secret'));
    const head = await ask({ method: 'HEAD' });
    assert.deepEqual([head.status, await head.text()], [200, '']);
    assert.equal((await ask({ method: 'POST' })).status, 405);

    workerGlobals.caches = { default: atTheWorker(() => list()).deps.cache };
    globalThis.fetch = (() => Promise.reject(new Error('no network'))) as typeof fetch;
    const none = await ask();
    assert.equal(none.status, 503);
    // Or a visitor's browser would go on saying so once it's back.
    assert.equal(none.headers.get('Cache-Control'), 'no-store');
  } finally {
    globalThis.fetch = was.fetch;
    workerGlobals.caches = was.caches;
  }
});

test('the local server has the sample, an empty list and one that cannot be had', async () => {
  const said = async (plugins?: string) => {
    const server = createSiteServer(undefined, undefined, plugins);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/plugins.json`);
      return [r.status, r.ok ? ((await r.json()) as { plugins: unknown[] }).plugins.length : null, r.headers.get('cache-control')];
    } finally {
      server.close();
    }
  };
  assert.deepEqual(await said(), [200, 4, 'public, max-age=300']);
  assert.deepEqual(await said('empty'), [200, 0, 'public, max-age=300']);
  assert.deepEqual(await said('down'), [503, null, 'no-store']);
});

// ------------------------------------------------------------ finding one

const found = (text: string, typing = false) => rankPlugins(four, text, typing).map((p: Shown) => p.title);

test("nothing typed is all of them, and so is what says nothing of what you're after", () => {
  const all = four.map((p) => p.title);
  for (const text of ['', '   ', 'show me a', 'I want Threadbear to', '???']) assert.deepEqual(found(text), all, text);
});

test('it finds the one that does it from the words people use', () => {
  for (const [text, title] of [
    ['Show me pull requests I need to review', 'Pull requests'],
    ['PRs waiting on me', 'Pull requests'],
    ['open PR', 'Pull requests'],
    ['merge requests', 'Pull requests'],
    ['things to approve', 'Pull requests'],
    ['reviewing', 'Pull requests'],
    ['See if my servers are up', 'Server status'],
    ['is the server down?', 'Server status'],
    ['uptime', 'Server status'],
    ['tell me if a page gets heavier', 'Page weight'],
    ['did my bundle get bigger', 'Page weight'],
    ['weigh my pages', 'Page weight'],
    ['My Storybook beside the thread', 'Storybook'],
    ['see my stories', 'Storybook'],
    ['component gallery', 'Storybook'],
    ['STORYBOOK', 'Storybook'],
  ] as const) assert.equal(found(text)[0], title, text);
});

test('the best comes first, and a word one only mentions comes after one named for it', () => {
  const plugins = read(
    one({ id: 'northwind-labs/a', title: 'Notes', line: 'Write things down', find: 'notes write things down deploys' }),
    one({ id: 'northwind-labs/b', title: 'Live site', line: 'What is live and the last deploy', find: 'live site' }),
    one({ id: 'northwind-labs/c', title: 'Deploys', line: 'What is live', find: 'deploys what is live' }),
  );
  assert.deepEqual(rankPlugins(plugins, 'deploys').map((p: Shown) => p.title), ['Deploys', 'Live site', 'Notes']);
  // Newest first when there's nothing in it.
  assert.deepEqual(found('mikecann'), ['Storybook', 'Pull requests']);
});

test('nothing clear is nothing, not whatever has a word in common', () => {
  for (const text of ['play some music', 'translate my docs into French', 'a weather forecast', 'order a pizza for the team', 'a button that opens the live site', 'qwerty']) {
    assert.deepEqual(found(text), [], text);
  }
});

test("a word that isn't finished doesn't make them all go while it's typed", () => {
  for (const text of ['s', 'serv', 'pull re', 'pull requests i nee', 'storybook bes']) assert.ok(found(text, true).length > 0, text);
  assert.equal(found('pul', true)[0], 'Pull requests');
  // Once you've stopped it's a word like any other.
  assert.equal(found('page spoti', true)[0], 'Page weight');
  assert.deepEqual(found('a spoti'), []);
});

test('nothing in the list or typed can break the looking', () => {
  for (const text of ['constructor', '__proto__', '(', '\\', '%', '\u{1f43b}', 'x'.repeat(5000)]) assert.ok(Array.isArray(found(text)), text);
});

test('the examples are only ones something on the list answers, each its own', () => {
  const asks = pickAsks(four);
  assert.deepEqual(asks, ['Pull requests to review', 'See if my servers are up', 'My Storybook beside the thread']);
  const firsts = asks.map((a: string) => found(a)[0]);
  assert.equal(new Set(firsts).size, asks.length);
  assert.deepEqual(pickAsks(four.slice(0, 1)), ['My Storybook beside the thread']);
  assert.deepEqual(pickAsks([]), []);
});

// ------------------------------------------------------------ its links, and what it can reach

test('its links carry the words whole, and never more than the app takes', () => {
  assert.equal(makeAddLink('mikecann/storybook'), 'threadbear://plugins?listing=mikecann%2Fstorybook');
  assert.equal(makeAskLink('  a button & a panel?#x  '), 'threadbear://plugins?ask=a%20button%20%26%20a%20panel%3F%23x');
  assert.equal(new URL(makeAskLink('\u{1f43b}'.repeat(400))).searchParams.get('ask'), '\u{1f43b}'.repeat(300));
  assert.equal(makeReportLink('mikecann/storybook'), 'https://github.com/mikecann/threadbear-plugins/issues/new?title=Report%3A%20mikecann%2Fstorybook');
  // Half of a pair, which encodeURIComponent throws on.
  assert.ok(makeAskLink('\ud83d').startsWith('threadbear://plugins?ask='));
});

test('a row says whose repo it is, whole, whatever its title says', () => {
  const long = `https://github.com/${'a'.repeat(39)}/${'b'.repeat(100)}/tree/${'c'.repeat(40)}`;
  assert.equal(nameRepo(long), `github.com/${'a'.repeat(39)}/${'b'.repeat(100)}`);
  assert.equal(nameRepo(`https://github.com/mikecann/threadbear-storybook/tree/${'c'.repeat(40)}/plugin/deep`), 'github.com/mikecann/threadbear-storybook');
});

test("what it can reach is never cut short: what there's no room for is counted", () => {
  assert.deepEqual(splitReach(['Runs a', 'Runs b']), { shown: ['Runs a', 'Runs b'], rest: [] });
  const many = ['Runs a', 'Runs b', 'Runs c', 'Runs d', 'Runs e'];
  assert.deepEqual(splitReach(many), { shown: many.slice(0, 3), rest: many.slice(3) });
  const long = `Runs ${'x'.repeat(400)}`;
  assert.deepEqual(splitReach(['Runs a', long, 'Runs b']), { shown: ['Runs a'], rest: [long, 'Runs b'] });
  // One more isn't worth a button.
  assert.deepEqual(splitReach(many.slice(0, 4)).rest, []);
});
