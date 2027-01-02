#!/usr/bin/env node
// The public list of plugins' own check and build (src/plugin-list.ts), run by
// the workflows in github.com/mikecann/threadbear-plugins on a checkout of its
// main branch, and a folder with what its built branch has, which isn't there
// before anything has been built. Nothing of a pull request or a plugin is
// checked out or run.
//
//   node runner/scripts/plugin-list.ts check <the list's folder> <the built folder> <the event's file>
//     Whether a pull request can go in. 0: yes. 1: there's something for whoever
//     sent it to put right. 2: a person has to look at it. 3: GitHub couldn't be asked.
//   node runner/scripts/plugin-list.ts build <the list's folder> <the built folder> [look]
//     Writes index.json and site.json in the built folder, and nothing in the
//     list's. 0: done. 1: it couldn't, and wrote neither. 2: done, and something
//     was left out or is as it was before. `look` also asks whether what's on it
//     can still be had, and 2 is for that as well.
//
// GITHUB_TOKEN, if it's set, is only for asking GitHub more often.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../src/fsutil.ts';
import { askGitHub } from '../src/plugin-github.ts';
import { buildList, changeOf, checkChange, MADE, readListFolder } from '../src/plugin-list.ts';

// Where it can be seen on the pull request itself, without opening the log. A
// line there could be a stranger's, so it's never let be a command to GitHub.
const inActions = process.env.GITHUB_ACTIONS === 'true';
const say = (how: 'error' | 'warning', line: string) => {
  const plain = line.replace(/[\r\n]+/g, ' ').replaceAll('##[', '## [');
  console.log(inActions ? `::${how}::${plain.replaceAll('%', '%25')}` : `- ${plain}`);
};

async function check(dir: string, built: string, eventFile: string): Promise<number> {
  const ask = askGitHub(process.env.GITHUB_TOKEN);
  const list = readListFolder(dir, built);
  const { fix, person } = await checkChange(await changeOf(JSON.parse(fs.readFileSync(eventFile, 'utf8')) as unknown, ask), list, ask);
  if (fix.length) {
    console.log('To put right, in the plugin or its listing, before this can go in:');
    for (const line of fix) say('error', line);
    if (person.length) console.log('And then a person has to look at it:');
    for (const line of person) say('warning', line);
    return 1;
  }
  if (person.length) {
    console.log('Nothing to put right. A person has to look at it:');
    for (const line of person) say('warning', line);
    return 2;
  }
  console.log("The listing is filled in properly. That's all this looks at: nobody has read what the plugin does.");
  return 0;
}

async function build(dir: string, built: string, look: boolean): Promise<number> {
  const made = await buildList(readListFolder(dir, built), askGitHub(process.env.GITHUB_TOKEN), Date.now(), { look });
  const files: Record<string, string> = { 'index.json': made.index, 'site.json': made.site };
  fs.mkdirSync(built, { recursive: true });
  for (const name of MADE) atomicWriteFileSync(path.join(built, name), files[name]!, 0o644);
  const count = (text: string) => (JSON.parse(text) as { plugins: unknown[] }).plugins.length;
  console.log(`${count(made.index)} on the list, ${count(made.site)} on the website.`);
  for (const line of made.left) say('warning', line);
  return made.left.length ? 2 : 0;
}

const [what, dir, built, more] = process.argv.slice(2);
const job = !dir || !built ? undefined : what === 'check' && more ? () => check(dir, built, more) : what === 'build' && (!more || more === 'look') ? () => build(dir, built, more === 'look') : undefined;
if (!job) {
  console.error("plugin-list.ts check <the list's folder> <the built folder> <the event's file>, or plugin-list.ts build <the list's folder> <the built folder> [look]");
  process.exitCode = 1;
} else {
  process.exitCode = await job().catch((e: unknown) => {
    say('error', (e as Error).message);
    return what === 'check' ? 3 : 1;
  });
}
