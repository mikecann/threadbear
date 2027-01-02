// The owner of the public list of plugins letting one in
// (docs/protocol/plugins.md, "The list's repo"), run on their own computer by
// runner/scripts/plugin-list.ts. What GitHub shows beside a pull request is
// partly its sender's to say: a workflow in it can put a green tick there. So
// this goes by none of that. It runs the list's check itself, on one commit, and
// has GitHub merge that commit or nothing.
import { TooBig } from './plugin-downloads.ts';
import { fileOn, itemOn, treeOn, type Ask } from './plugin-github.ts';
import { addsLines, changeOf, checkChange, partsOf, reachLines, type Checked, type ListFolder } from './plugin-list.ts';
import { LIST_REPO, listingUrl, type Listing } from './plugin-listing.ts';
import { api, theList, type Gh } from './plugin-submit.ts';
import { newReach, shownLine } from './plugin-ui.ts';

const API = 'https://api.github.com/';
const LINE_MAX = 500;
const REACH_LINE_MAX = 4000;
const FILES_SHOWN = 40;

/** `ask` is for files, which GitHub gives anybody as often as they like, and `gh` for the rest. */
export type AcceptDeps = { ask: Ask; gh: Gh; say: (line: string) => void };

/**
 * Shows what letting pull request `number` in would put on the list. With `yes`,
 * the commit that was looked at, it's merged as long as that's still what it is.
 * 0: shown, or merged. 1: it can't go in. Throws when GitHub can't be asked.
 */
export async function acceptPull(number: string, yes: string | undefined, { ask: files, gh, say }: AcceptDeps): Promise<number> {
  const print = (words: string, most = LINE_MAX) => say(shownLine(words, most) ?? '');
  const row = (words: string, most = LINE_MAX) => say(`  ${shownLine(words, most) ?? ''}`);
  const rows = (head: string, all: string[], most?: number) => {
    if (all.length) print(head);
    for (const words of all) row(words, most);
  };
  const ask = through(gh, files);

  const pr = await json(ask, `repos/${LIST_REPO}/pulls/${number}`);
  const [base, head] = [pr.base, pr.head] as ({ ref?: unknown; sha?: unknown } | undefined)[];
  const at = String(head?.sha);
  const no = (why: string) => (print(why), 1);
  if (pr.state !== 'open') return no(`Pull request ${number} isn't open.`);
  if (base?.ref !== 'main') return no(`Pull request ${number} isn't to main, where the listings are.`);
  // Against main as it is now, which is what it would be merged into.
  const main = String(((await json(ask, `repos/${LIST_REPO}/git/ref/heads/main`)).object as { sha?: unknown } | undefined)?.sha);
  const change = await changeOf({ repository: { full_name: LIST_REPO }, pull_request: { ...pr, base: { sha: main } } }, ask);
  const { list } = await theList(files, { every: true });
  const checked = await checkChange(change, { ...list, files: await merged(ask, main, change.files[0]?.path) }, ask);

  print(`Pull request ${number}, from ${change.author.login}, at ${at.slice(0, 8)}: https://github.com/${LIST_REPO}/pull/${number}/files`);
  if (checked.fix.length) {
    rows('It can\'t go in. To put right first:', checked.fix);
    return 1;
  }
  const had = list.had.get(checked.id!)?.listing;
  if (checked.withdrawn !== undefined) print(`Takes ${checked.id} off the list: “${checked.withdrawn}”`);
  for (const [title, all, most] of shownOf(checked, had)) rows(title, all, most);
  rows('Look at this:', checked.person);

  if (yes === undefined) {
    print("Nothing has been merged. An agent shows you this and asks you first. To let it in, just as it is here:");
    row(`node runner/scripts/plugin-list.ts accept ${number} --yes ${at}`);
    return 0;
  }
  if (yes !== at) return no(`Nothing has been merged. ${yes ? `You said yes to ${yes.slice(0, 8)}, and it's at ${at.slice(0, 8)} now` : '--yes has to say which commit you looked at'}. Run it without --yes, look, and it says what to run.`);
  const r = await api(gh, 'PUT', `repos/${LIST_REPO}/pulls/${number}/merge`, { sha: at, merge_method: 'squash' });
  if ('why' in r) return no(`GitHub wouldn't merge it: ${r.why}`);
  print(`Merged. It's on the list once it's built, in a few minutes: https://github.com/${LIST_REPO}/actions/workflows/build.yml`);
  return 0;
}

// What a person decides on, a heading and its lines at a time.
function shownOf({ listing: p, repo }: Checked, had: Listing | undefined): [string, string[], number?][] {
  if (!p || !repo) return [];
  const quoted = (what: string, words: string | undefined) => (words ? [`${what}: “${words}”`] : []);
  const reach = reachLines(p.ui.reach);
  const more = had ? reachLines(newReach(p.ui, had.ui.reach.map((r) => r.key))) : [];
  const was = new Map(had?.files.map((f) => [f.path, f]));
  const changed = !had ? [] : [
    ...p.files.flatMap((f) => (!was.has(f.path) ? [`${f.path} (new)`] : was.get(f.path)!.sha256 === f.sha256 && was.get(f.path)!.exec === f.exec ? [] : [`${f.path} (changed)`])),
    ...had.files.filter((f) => !p.files.some((x) => x.path === f.path)).map((f) => `${f.path} (gone)`),
  ];
  return [
    [`${p.id}, ${had ? (had.withdrawn ? 'back after it was taken off' : 'a newer version of one on the list') : 'new on the list'}`, [
      `From ${repo.owner.login}, ${repo.owner.person ? 'a person' : 'an organisation'}: https://github.com/${repo.owner.login}`,
      `Repo: https://github.com/${repo.name}${repo.fork === undefined ? '' : `, a fork of ${repo.fork ? `github.com/${repo.fork}` : 'a repo nobody can see'}`}`,
      `Its ${p.files.length} files: ${listingUrl(p)}`,
    ]],
    ['What it says', [
      ...quoted('Title', p.title), ...quoted('Name', p.name), ...quoted('Version', p.version), ...quoted('Description', p.description), ...quoted('About', p.page?.about),
      ...(p.page?.use ?? []).flatMap((u) => quoted('Use', u.text)), ...(p.page?.how ?? []).flatMap((h) => quoted('How', h)),
      ...partsOf(p.ui).flatMap((c) => quoted('In it', c.title)),
    ], 700],
    ['What it adds', addsLines(p.ui)],
    ['What it can reach', reach.length ? reach : ['Nothing'], REACH_LINE_MAX],
    ...(had ? [
      ['Changed since the version listed', [`https://github.com/${repo.name}/compare/${had.commit}...${p.commit}`, ...changed.slice(0, FILES_SHOWN), ...(changed.length > FILES_SHOWN ? [`and ${changed.length - FILES_SHOWN} more`] : [])]],
      ['New: what it couldn\'t reach before', more, REACH_LINE_MAX],
    ] as [string, string[], number?][] : []),
  ];
}

// The listings of the one owner that are merged, which may not be built yet.
async function merged(ask: Ask, main: string, changing: string | undefined): Promise<ListFolder['files']> {
  const owner = /^plugins\/([^/]+)\//.exec(changing ?? '')?.[1];
  const folder = owner && (await itemOn(ask, LIST_REPO, main, `plugins/${owner}`));
  if (!folder) return [];
  return Promise.all((await treeOn(ask, LIST_REPO, folder.sha)).map(async (i) => {
    const path = `plugins/${owner}/${i.path}`;
    return { path, text: (await fileOn(ask, LIST_REPO, main, path, i)).toString('utf8') };
  }));
}

// GitHub asked as whoever gh is signed in as, as it lets anybody else ask only 60 things an hour.
const through = (gh: Gh, files: Ask): Ask => async (url, most, signal) => {
  if (!url.startsWith(API)) return files(url, most, signal);
  signal?.throwIfAborted();
  const r = await api(gh, 'GET', url.slice(API.length));
  if ('why' in r) {
    if (!r.status) throw new Error(`gh couldn't ask GitHub: ${r.why}`);
    return { status: r.status, body: Buffer.alloc(0) };
  }
  const body = Buffer.from(JSON.stringify(r.said));
  if (body.length > most) throw new TooBig("it's bigger than it should be");
  return { status: 200, body };
};

async function json(ask: Ask, at: string): Promise<Record<string, unknown>> {
  const { status, body } = await ask(`${API}${at}`, 4 * 1024 * 1024);
  if (status === 404) throw new Error(`There's nothing at ${at.replace(/^repos\//, 'github.com/')}`);
  if (status !== 200) throw new Error(`GitHub answered ${status}. Try again in a few minutes`);
  return JSON.parse(body.toString('utf8')) as Record<string, unknown>;
}
