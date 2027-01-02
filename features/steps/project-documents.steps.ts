import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Given, Then, When } from '@cucumber/cucumber';
import { okValue, type Dump } from '../support/driver.ts';
import { tempFolder } from '../support/temp.ts';
import type { ThreadbearWorld } from '../support/world.ts';

// A project's Documents page (the dump's `project.documents`), over real
// folders the scenario makes, as the demo projects' are on nobody's machine.
type Documents = { folder?: string; path?: string; rows?: string[]; note?: string | null; reading?: boolean };
type FilePanel = { kind: 'file' | 'folder'; path: string; showing: boolean; pane?: { previewMode?: string | null; previewText?: string | null } };
type WithDocuments = Dump & { project?: { subview?: string; documents?: Documents } | null; filePanels?: FilePanel[] };

const documents = (d: Dump) => (d as WithDocuments).project?.documents;
// With / between its parts whatever the system: on Windows a path has backslashes.
const ends = (whole: string | undefined, part: string) => whole?.replaceAll('\\', '/').endsWith(`/${part}`);

// The folder a scenario's project folders are made in, and each project's so far.
const made = new WeakMap<ThreadbearWorld, { root: string; folders: Map<string, string[]> }>();

function madeFor(world: ThreadbearWorld) {
  const found = made.get(world) ?? { root: tempFolder('tb-documents-'), folders: new Map<string, string[]>() };
  made.set(world, found);
  return found;
}

function writeDocument(root: string, relative: string): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# ${path.basename(relative, path.extname(relative))}\n\nWhat ${relative} says.\n`);
}

Given('the project {string} has the folder {string} holding {string}', async function (this: ThreadbearWorld, title: string, name: string, list: string) {
  const { root, folders } = madeFor(this);
  for (const file of list.split(', ')) writeDocument(path.join(root, name), file);
  const all = [...(folders.get(title) ?? []), path.join(root, name)];
  folders.set(title, all);
  await this.app.do({ cmd: 'mock', method: 'project', params: { title, folders: all } });
});

Given('the project {string} has no folders', async function (this: ThreadbearWorld, title: string) {
  await this.app.do({ cmd: 'mock', method: 'project', params: { title, folders: [] } });
});

When('I open {string}\'s Documents from the sidebar', async function (this: ThreadbearWorld, title: string) {
  await this.app.do({ cmd: 'mode', mode: 'projects' });
  await this.app.do({ cmd: 'project', title });
  await this.app.do({ cmd: 'click', tip: `Open ${title}'s Documents` });
});

// Once the folder on the page has been read, so the press finds its row.
When('I press {string} on the Documents page', async function (this: ThreadbearWorld, tip: string) {
  await this.until('the folder to be read', (d) => documents(d)?.reading === false);
  await this.app.do({ cmd: 'click', tip });
});

// Quicker than the page draws again, or with the folder it opened drawn
// before the second press.
When(/^I double-click "(.*)" on the Documents page(, before it draws again|, and it draws in between)$/, async function (this: ThreadbearWorld, tip: string, how: string) {
  const read = () => this.until('the folder to be read', (d) => documents(d)?.reading === false);
  await read();
  const [x, y] = okValue(await this.app.do({ cmd: 'label-point', label: tip })).split(/\s+/).map(Number);
  if (how === ', before it draws again') {
    await this.app.do({ cmd: 'click-at', x, y, count: 2, drawn: false });
    return;
  }
  await this.app.do({ cmd: 'click-at', x, y });
  await read();
  await this.app.do({ cmd: 'click-at', x, y, nth: 2 });
});

When('I pick the folder {string} on the Documents page', async function (this: ThreadbearWorld, name: string) {
  await this.app.do({ cmd: 'click', tipPrefix: `Show ${name}'s documents` });
});

Given('{string} holds only a link to {string} called {string}', function (this: ThreadbearWorld, relative: string, target: string, words: string) {
  fs.writeFileSync(path.join(madeFor(this).root, relative), `[${words}](${target})\n`);
});

When('{string} is written by another app', function (this: ThreadbearWorld, relative: string) {
  writeDocument(madeFor(this).root, relative);
});

Then('the Documents page is in {string}', async function (this: ThreadbearWorld, folder: string) {
  await this.until(`the Documents page in "${folder}"`, (d) => documents(d)?.reading === false && ends(documents(d)?.path, folder));
});

Then('the Documents page lists {string}', async function (this: ThreadbearWorld, list: string) {
  await this.until(`the documents "${list}"`, (d) => documents(d)?.rows?.join(', ') === list);
});

Then('the Documents page says {string}', async function (this: ThreadbearWorld, words: string) {
  await this.until(`the Documents page to say "${words}"`, (d) => documents(d)?.note === words);
});

Then('the Documents page has no way up', async function (this: ThreadbearWorld) {
  await assert.rejects(this.app.do({ cmd: 'click', tipPrefix: 'Up to ' }), /no control with the tip/);
});

Then('the document {string} is open beside the list as {string}', async function (this: ThreadbearWorld, relative: string, mode: string) {
  await this.until(`"${relative}" open as ${mode}, with the list still up`, (d) => {
    const { project, filePanels } = d as WithDocuments;
    const open = filePanels?.find((p) => p.kind === 'file' && ends(p.path, relative));
    return project?.subview === 'documents' && open?.showing && open.pane?.previewMode === mode && open.pane.previewText?.includes('says.');
  });
});

When('I switch the document to {string}', async function (this: ThreadbearWorld, view: string) {
  await this.app.do({ cmd: 'preview', markdownView: view });
});

When('I type {string} at the end of the document', async function (this: ThreadbearWorld, text: string) {
  await this.app.do({ cmd: 'preview', insert: text });
});

When('I type {string} at the end of the document, without waiting', async function (this: ThreadbearWorld, text: string) {
  await this.app.do({ cmd: 'preview', insert: text, wait: false });
});

Then('{string} on disk ends with {string}', async function (this: ThreadbearWorld, relative: string, words: string) {
  const file = path.join(madeFor(this).root, relative);
  await this.until(`${relative} on disk to end with "${words}"`, () => fs.readFileSync(file, 'utf8').trimEnd().endsWith(words));
});
