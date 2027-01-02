#!/usr/bin/env node
// The public list of plugins' own check and build (src/plugin-list.ts), run by
// the workflows in github.com/mikecann/threadbear-plugins on a checkout of its
// main branch, and a folder with what its built branch has, which isn't there
// before anything has been built. Nothing of a pull request or a plugin is
// checked out or run.
//
//   node runner/scripts/plugin-list.ts check <the list's folder> <the built folder> <the event's file>
//     Whether a pull request can go in, for whoever sent it. 0: yes, and what the
//     person who lets it in should look at. 1: there's something to put right. 3:
//     GitHub couldn't be asked.
//   node runner/scripts/plugin-list.ts accept <the pull request's number> [--yes <what it said to say>]
//     For the list's owner, on their own computer, with gh signed in. The same
//     check, and all there is to decide on. Only --yes does anything: it puts that
//     file on main, if nothing has changed since it was shown, and closes the pull
//     request. 0: shown, or done. 1: it can't go in. 3: GitHub couldn't be asked, or
//     wouldn't close it.
//   node runner/scripts/plugin-list.ts build <the list's folder> <the built folder> [look]
//     Writes index.json and site.json in the built folder, and nothing in the
//     list's. 0: done. 1: it couldn't, and wrote neither. 2: done, and something
//     was left out or is as it was before. `look` also asks whether what's on it
//     can still be had, and 2 is for that as well.
//
// GITHUB_TOKEN, if it's set, is only for asking GitHub more often.
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { atomicWriteFileSync } from '../src/fsutil.ts';
import { acceptPull } from '../src/plugin-accept.ts';
import { askGitHub } from '../src/plugin-github.ts';
import { buildList, changeOf, checkChange, MADE, readListFolder } from '../src/plugin-list.ts';
import { runGh } from '../src/plugin-submit.ts';
import { shownOrCut } from '../src/plugin-ui.ts';

// Where it can be seen on the pull request itself, without opening the log. Much
// of a line can be a stranger's words, so it's cleaned and cut as the app does
// with those, and never let be a command to GitHub.
const LINE_MAX = 500;
const inActions = process.env.GITHUB_ACTIONS === 'true';
const say = (how: 'error' | 'warning', line: string) => {
  const plain = shownOrCut(line, LINE_MAX).replaceAll('##[', '## [');
  console.log(inActions ? `::${how}::${plain.replaceAll('%', '%25')}` : `- ${plain}`);
};

async function check(dir: string, built: string, eventFile: string): Promise<number> {
  const ask = askGitHub(process.env.GITHUB_TOKEN);
  const list = readListFolder(dir, built);
  const { fix, person } = await checkChange(await changeOf(JSON.parse(fs.readFileSync(eventFile, 'utf8')) as unknown, ask), list, ask);
  if (fix.length) {
    console.log('To put right, in the plugin or its listing, before this can go in:');
    for (const line of fix) say('error', line);
  } else console.log("The listing is filled in properly. That's all this looks at: nobody has read what the plugin does.");
  console.log(`A person looks at each one before it goes in${person.length ? ', and will see this:' : '.'}`);
  for (const line of person) say('warning', line);
  return fix.length ? 1 : 0;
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

function jobOf([what, one, two, three, ...more]: (string | undefined)[]): (() => Promise<number>) | undefined {
  if (what === 'check' && one && two && three) return () => check(one, two, three);
  if (what === 'build' && one && two && (!three || three === 'look')) return () => build(one, two, three === 'look');
  if (what === 'accept' && /^[1-9]\d{0,8}$/.test(one ?? '') && (!two || two === '--yes')) return () => acceptPull(one!, two && [three, ...more].join(' '), { ask: askGitHub(), gh: runGh, say: console.log, wait: sleep });
  return undefined;
}

const job = jobOf(process.argv.slice(2));
if (!job) {
  console.error("plugin-list.ts check <the list's folder> <the built folder> <the event's file>, plugin-list.ts build <the list's folder> <the built folder> [look], or plugin-list.ts accept <the pull request's number> [--yes <what it said to say>]");
  process.exitCode = 1;
} else {
  process.exitCode = await job().catch((e: unknown) => {
    say('error', (e as Error).message);
    return process.argv[2] === 'build' ? 1 : 3;
  });
}
