// The owner of the public list of plugins letting one in
// (docs/protocol/plugins.md, "The list's repo"), run on their own computer by
// runner/scripts/plugin-list.ts. What GitHub shows beside a pull request is
// partly its sender's to say: a workflow in it can put a green tick there, and
// where it's to can be changed after it was looked at. So this goes by none of
// that, and has GitHub merge nothing. It runs the list's check itself, on the
// file at one commit, and puts that very file on main.
import { TooBig } from './plugin-downloads.ts';
import { fileOn, FOLDER, treeOn, type Ask, type Item } from './plugin-github.ts';
import { addsLines, changeOf, checkChange, partsOf, reachLines, readListingFile, type Change, type Checked } from './plugin-list.ts';
import { LIST_REPO, listingUrl, OWNER_RE, type Listing } from './plugin-listing.ts';
import { api, theList, type Gh } from './plugin-submit.ts';
import { newReach, shownOrCut } from './plugin-ui.ts';

const API = 'https://api.github.com/';
const LIST_URL = `https://github.com/${LIST_REPO}`;
/** What's decided on is as good as never cut, a warning is. */
const LINE_MAX = 4000;
const WARNING_MAX = 500;
const LINES_SHOWN = 40;
/** How often main is looked at for what was just put there, and how long between. */
const LOOKS = 3;
const LOOK_WAIT_MS = 2_000;

/** `ask` is for files, which GitHub gives anybody as often as they like, and `gh` for the rest. */
export type AcceptDeps = { ask: Ask; gh: Gh; say: (line: string) => void; wait: (ms: number) => Promise<unknown> };

/**
 * Shows what letting pull request `number` in would put on the list. With `yes`,
 * which is what it then said to say, it puts that file on main, if neither it nor
 * what it's instead of has changed since, and closes the pull request.
 * 0: shown, or done. 1: it can't go in, or what main then has isn't what was
 * shown. 3: it's in, and couldn't be closed.
 * Throws when GitHub can't be asked.
 */
export async function acceptPull(number: string, yes: string | undefined, { ask: files, gh, say, wait }: AcceptDeps): Promise<number> {
  const print = (words: string) => say(shownOrCut(words, LINE_MAX));
  const rows = (head: string, all: string[], most = LINE_MAX) => {
    if (all.length) print(head);
    for (const words of all) say(`  ${shownOrCut(words, most)}`);
  };
  const no = (why: string) => (print(why), 1);
  const ask = through(gh, files);
  const mainNow = async () => String(((await json(ask, `repos/${LIST_REPO}/git/ref/heads/main`)).object as { sha?: unknown } | undefined)?.sha);

  const pr = await json(ask, `repos/${LIST_REPO}/pulls/${number}`);
  const [base, head] = [pr.base, pr.head] as ({ ref?: unknown; sha?: unknown } | undefined)[];
  const at = String(head?.sha);
  if (pr.state !== 'open') return no(`Pull request ${number} isn't open.`);
  if (base?.ref !== 'main') return no(`Pull request ${number} isn't to main, where the listings are.`);
  const main = await mainNow();
  const change = await changeOf({ repository: { full_name: LIST_REPO }, pull_request: { ...pr, base: { sha: main } } }, ask);
  print(`Pull request ${number}, from ${change.author.login}, at ${at.slice(0, 8)}: ${LIST_URL}/pull/${number}`);
  // At that commit, as the pull request's own page shows whatever was sent last.
  if (change.files[0]?.text !== undefined) print(`Its file, just as it would go in: ${LIST_URL}/blob/${at}/${change.files[0].path}`);

  const close = async () => {
    const r = await api(gh, 'PATCH', `repos/${LIST_REPO}/pulls/${number}`, { state: 'closed' });
    if ('why' in r) return print(`Pull request ${number} is still open, as GitHub wouldn't close it: ${r.why}. Run this again, or close it there.`), 3;
    print(`Pull request ${number} is closed.`);
    return 0;
  };
  const said = yes?.split(' ')[0];
  const other = () => no(`Nothing has been done. ${said ? `You said yes to ${said.slice(0, 8)}, and it's at ${at.slice(0, 8)} now` : '--yes has to say which commit you looked at'}. Run it without --yes, look, and it says what to run.`);

  // Against main as it is now, which can have had more than the pull request started from.
  const file = change.files[0];
  const [onMain, sent] = file?.text === undefined ? [[], []] : [await beside(ask, main, file.path), await beside(ask, at, file.path)];
  const [was, its] = [onMain, sent].map((all) => all.find((i) => i.path === file?.path));
  if (was && was.sha === its?.sha) {
    print(`It's in already: ${was.path} on main is this very file.`);
    if (yes !== undefined) return said === at ? close() : other();
    rows('All there is to do is close the pull request. An agent asks you first:', [lineFor(number, at)]);
    return 0;
  }
  const alike = [...sent, ...onMain].find((i) => i.path !== file?.path && i.path.toLowerCase() === file?.path);
  if (alike) return no(`It can't go in: there's ${JSON.stringify(alike.path)} too, the same but for its capitals, and on a Mac those are one file.`);

  const { list } = await theList(files, { every: true });
  const merged = await Promise.all(onMain.map(async (i) => ({ path: i.path, text: (await fileOn(ask, LIST_REPO, main, i.path, i)).toString('utf8') })));
  const checked = await checkChange(change, { ...list, files: merged }, ask);
  if (checked.fix.length || !checked.id || file?.text === undefined) {
    rows("It can't go in. To put right first:", few(checked.fix), WARNING_MAX);
    return 1;
  }
  const { id, withdrawn } = checked;
  const before = merged.find((f) => f.path === file.path)?.text;
  if (withdrawn !== undefined) print(`Takes ${id} off the list: “${withdrawn}”`);
  for (const [title, all] of shownOf(checked, list.had.get(id)?.listing, before !== undefined)) rows(title, all);
  if (before !== undefined) rows('What it changes in its file, from what main has now', changesOf(before, file.text));
  rows('Look at this:', checked.person, WARNING_MAX);

  // What it's instead of is part of what was looked at.
  const wanted = [at, ...(was ? [was.sha] : [])].join(' ');
  if (yes === undefined) {
    rows('Nothing has been put on the list. An agent shows you this and asks you first. To let it in, just as it is here:', [lineFor(number, wanted)]);
    return 0;
  }
  if (said !== at) return other();
  if (yes !== wanted) return no(`Nothing has been done: what main has there has changed since you looked at this, or --yes isn't all it said to say. Run it without --yes, look, and it says what to run.`);

  const message = withdrawn !== undefined ? `Take ${id} off` : `${was ? 'Update' : 'Add'} ${id}`;
  // GitHub refuses it if that isn't what main has there any more.
  const r = await api(gh, 'PUT', `repos/${LIST_REPO}/contents/${file.path}`, { message: `${message} (#${number})${creditOf(change.author)}`, content: Buffer.from(file.text).toString('base64'), branch: 'main', ...(was ? { sha: was.sha } : {}) });
  if ('why' in r) return no(`GitHub didn't take it, or didn't say that it did: ${r.why}. Run it again without --yes to see how it is now.`);
  print(`It's on main: ${LIST_URL}/commit/${String((r.said.commit as { sha?: unknown } | undefined)?.sha)}`);
  const thereNow = async () => (await beside(ask, await mainNow(), file.path)).find((i) => i.path === file.path)?.sha;
  for (let looks = 1; (await thereNow()) !== its?.sha; looks++) {
    if (looks === LOOKS) return no(`But what main has there isn't the file you were shown. Look at it before anything else: ${LIST_URL}/blob/main/${file.path}`);
    await wait(LOOK_WAIT_MS);
  }
  print(`The list is made again from that in a few minutes: ${LIST_URL}/actions/workflows/build.yml`);
  return close();
}

const lineFor = (number: string, yes: string) => `node runner/scripts/plugin-list.ts accept ${number} --yes ${yes}`;
const few = (all: string[]) => [...all.slice(0, LINES_SHOWN), ...(all.length > LINES_SHOWN ? [`and ${all.length - LINES_SHOWN} more`] : [])];

// Who sent it, as GitHub credits somebody in a commit. Any other words of theirs there could do something, like stop the build.
const creditOf = ({ id, login }: Change['author']) => (id > 0 && OWNER_RE.test(login) ? `\n\nCo-authored-by: ${login} <${id}+${login}@users.noreply.github.com>` : '');

// What a listing's file says that the one on main doesn't.
function changesOf(before: string, after: string): string[] {
  const [was, now] = [readListingFile(before), readListingFile(after)];
  if (typeof now === 'string') return [now];
  if (typeof was === 'string') return [`What's there can't be read: ${was}`];
  const words = (x: string | undefined) => (x ? `“${x}”` : 'nothing');
  const out = (['repo', 'path', 'commit', 'withdrawn'] as const).flatMap((k) => (was[k] === now[k] ? [] : [`${k}: ${words(was[k])}, and now ${words(now[k])}`]));
  if (was.commit !== now.commit && was.repo.toLowerCase() === now.repo.toLowerCase()) out.push(`https://github.com/${now.repo}/compare/${was.commit}...${now.commit}`);
  return out.length ? out : ["Only how it's written out"];
}

// What a person decides on, a heading and its lines at a time.
function shownOf({ listing: p, repo }: Checked, had: Listing | undefined, onMain: boolean): [string, string[]][] {
  if (!p || !repo) return [];
  const quoted = (what: string, words: string | undefined) => (words ? [`${what}: “${words}”`] : []);
  const reach = reachLines(p.ui.reach, true);
  const was = new Map(had?.files.map((f) => [f.path, f]));
  const changed = !had ? [] : [
    ...p.files.flatMap((f) => (!was.has(f.path) ? [`${f.path} (new)`] : was.get(f.path)!.sha256 === f.sha256 && was.get(f.path)!.exec === f.exec ? [] : [`${f.path} (changed)`])),
    ...had.files.filter((f) => !p.files.some((x) => x.path === f.path)).map((f) => `${f.path} (gone)`),
  ];
  return [
    [`${p.id}, ${had ? (had.withdrawn ? 'back after it was taken off' : 'another version of one on the list') : onMain ? 'on main, and not on the list yet' : 'new on the list'}`, [
      `From ${repo.owner.login}, ${repo.owner.person ? 'a person' : 'an organisation'}: https://github.com/${repo.owner.login}`,
      `Repo: https://github.com/${repo.name}${repo.fork === undefined ? '' : `, a fork of ${repo.fork ? `github.com/${repo.fork}` : 'a repo nobody can see'}`}`,
      `Its ${p.files.length} files: ${listingUrl(p)}`,
    ]],
    ['What it says', [
      ...quoted('Title', p.title), ...quoted('Name', p.name), ...quoted('Version', p.version), ...quoted('Description', p.description), ...quoted('About', p.page?.about),
      ...(p.page?.use ?? []).flatMap((u) => quoted('Use', u.text)), ...(p.page?.how ?? []).flatMap((h) => quoted('How', h)),
      ...partsOf(p.ui).flatMap((c) => quoted('In it', c.title)),
    ]],
    ['What it adds', addsLines(p.ui)],
    ['What it can reach', reach.length ? reach : ['Nothing']],
    ...(had ? [
      [`Files changed since the version on the list, ${had.commit.slice(0, 8)}`, few(changed)],
      ["New: what it couldn't reach before", reachLines(newReach(p.ui, had.ui.reach.map((r) => r.key)), true)],
    ] as [string, string[]][] : []),
  ];
}

// What a commit of the list has of one owner's, whatever the capitals: to git each way of writing it is another.
async function beside(ask: Ask, commit: string, listing: string): Promise<Item[]> {
  // From the top down, as until the first one's on it the list has no folder for them.
  const plugins = (await treeOn(ask, LIST_REPO, commit)).find((i) => i.mode === FOLDER && i.path === 'plugins');
  const folders = (plugins ? await treeOn(ask, LIST_REPO, plugins.sha) : []).filter((i) => i.mode === FOLDER && i.path.toLowerCase() === listing.split('/')[1]);
  return (await Promise.all(folders.map(async (d) => (await treeOn(ask, LIST_REPO, d.sha)).map((i) => ({ ...i, path: `plugins/${d.path}/${i.path}` }))))).flat();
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
