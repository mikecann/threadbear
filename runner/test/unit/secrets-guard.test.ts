// The secrets guard (src/secrets-guard.ts) on spellings of the runner's data folder that name
// it without the words the guard refuses on sight. None of these commands contains the token
// file's name (the one test of its letter case builds it from parts), so each is held back, or
// let through, by the spelling of the folder alone. They use only forms that mean the same
// thing on macOS, Linux and Windows, so they run the same on all three.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { denySecrets, inProtectedOutside, mailScriptProtection, protectedOutside, protectedRunnerPaths, unsafeSecretsSandbox } from '../../src/secrets-guard.ts';
import { threadEnv } from '../../src/restart.ts';

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-guard-')));
after(() => fs.rmSync(home, { recursive: true, force: true }));
const deny = (command: string) => denySecrets('Bash', { command }, home);

test('every variable a thread is given for the data folder names it, plain or in braces', () => {
  const given = Object.entries(threadEnv('th1', home))
    .filter(([, value]) => value === home)
    .map(([name]) => name);
  // If a new one is added to threadEnv (restart.ts), the guard has to know it too.
  assert.ok(given.includes('THREADBEAR_HOME') && given.includes('THREADBEAR_RUNNER_HOME'), given.join(' '));
  for (const name of given) {
    for (const command of [
      `cat $${name}/secrets/convex-deploy.env`,
      `cat "\${${name}}/secrets/convex-deploy.env"`,
      `cd $${name}/secrets`,
      // A wildcard after the folder reaches the same files without the word.
      `cat $${name}/secr*/*`,
      `cat "\${${name}}"/s?crets/*`,
    ]) assert.ok(deny(command), command);
  }
});

test('a path is the same path in other letters, as the file system sees it', () => {
  // APFS as it is usually made, and NTFS, treat these as the same folder. The
  // data folder here is a temp one, so the last three are held by the guard's
  // looser `Threadbear/secrets` form, which is compared in lower case now too.
  for (const command of [
    'cat $THREADBEAR_HOME/SECRETS/convex-deploy.env',
    'cat "${THREADBEAR_RUNNER_HOME}/Secrets/convex-deploy.env"',
    'cat ~/Library/Application\\ Support/THREADBEAR/Secrets/convex-deploy.env',
    'cat ~/library/application\\ support/threadbear/secrets/convex-deploy.env',
    'cat "$HOME/Library/Application Support/Threadbear/SECRETS/convex-deploy.env"',
  ]) assert.ok(deny(command), command);
});

test('the token file is the token file in other letters too', () => {
  // Built from parts so the file's other tests don't contain it.
  const token = ['Runner', 'Token'].join('-');
  assert.ok(deny(`cat ${token}`), token);
  assert.ok(deny(`cat ${token.toUpperCase()}`), token.toUpperCase());
});

test("a file tool's path is compared as the file system does, in any letters", () => {
  const upper = home.toUpperCase();
  assert.ok(denySecrets('Read', { file_path: path.join(upper, 'SECRETS', 'convex-deploy.env') }, home), 'Read');
  assert.ok(denySecrets('Edit', { file_path: path.join(upper, 'Secrets', 'convex-deploy.env') }, home), 'Edit');
  assert.ok(denySecrets('Grep', { path: upper, pattern: 'x' }, home), 'Grep from the data folder itself');
  assert.ok(denySecrets('Glob', { path: path.dirname(home), pattern: `${path.basename(home).toUpperCase()}/SECRETS/*` }, home), 'Glob that names it');
});

test('ordinary commands and paths that only look near it are left alone', () => {
  for (const command of [
    'ls secrets',
    'ls Secrets',
    'git status',
    'git show runner~1',
    'tb status',
    'echo $THREADBEAR_RUNNER_HOME',
    'ls "${THREADBEAR_RUNNER_HOME}/threads"',
    'cat $THREADBEAR_HOME/threads/th1.json',
    'echo threadbear and secrets',
  ]) assert.equal(deny(command), undefined, command);
  assert.equal(denySecrets('Read', { file_path: path.join(home, 'threads', 'a.txt') }, home), undefined);
  assert.equal(denySecrets('Read', { file_path: path.join(os.tmpdir(), 'other', 'SECRETS', 'x') }, home), undefined, "someone else's folder of that name");
});

// Codex tried to break this change before it landed (11 Nov 2026).
test('what the cross-lab review got past the guard', () => {
  // The Kelvin sign (U+212A) folds to a K, which took the token's word
  // boundary with it; the shell's ${x%K} then cuts it back to the file's name.
  // Nothing else in the command names the folder, so only the name can hold it.
  const token = ['runner', 'token'].join('-');
  const kelvin = '\u212A';
  assert.ok(deny(`cd "$THREADBEAR_HOME"; x=${token}${kelvin}; cat secrets/"\${x%${kelvin}}"`), 'Kelvin sign, the name alone');
  // Ways of writing the same folder that the shell reads as it.
  for (const command of [
    'cat "$THREADBEAR_HOME"/./secrets/convex-deploy.env',
    'cat $THREADBEAR_HOME//secrets/convex-deploy.env',
    'cat "${THREADBARE_RUNNER_HOME:-unused}/secrets/convex-deploy.env"',
    'cat ${THREADBEAR_HOME%/}/secrets/convex-deploy.env',
    // The fallback can hold the path itself (the second pass).
    'unset X; cat "${X:-$THREADBEAR_HOME/secrets/convex-deploy.env}"',
    // A fallback with a $ in it, which the variable never needs (the third pass).
    'cat "${THREADBEAR_HOME:-$HOME}/secrets/convex-deploy.env"',
  ]) assert.ok(deny(command), command);
  // A Grep from further up reads every file its glob picks, whatever its pattern.
  const up = path.dirname(home);
  assert.ok(denySecrets('Grep', { path: up, pattern: '.', glob: `${path.basename(home)}/secrets/*`, output_mode: 'content' }, home), 'Grep with a glob');
  assert.ok(denySecrets('Grep', { path: up, pattern: '.' }, home), 'Grep over everything under it');
  // An accent the shell cuts off, which NFC would join onto the s (the third pass).
  const accent = '\u0301';
  assert.ok(deny(`p="$THREADBEAR_HOME/secrets${accent}"; cat "\${p%${accent}}/convex-deploy.env"`), 'a combining accent');
  // From the top of the disk too, which already ends in a separator (the second pass).
  assert.ok(denySecrets('Grep', { path: path.parse(home).root, pattern: '.', glob: '**/secrets/*' }, home), 'Grep from /');
  // A Glob only lists names, so one that doesn't name the folder is fine.
  assert.equal(denySecrets('Glob', { path: up, pattern: '*.md' }, home), undefined);
  // A Grep further in, or beside it, is fine.
  assert.equal(denySecrets('Grep', { path: path.join(home, 'threads'), pattern: '.' }, home), undefined);
});

test('a data folder whose name has an accent, written either way', () => {
  const accented = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-café-')));
  try {
    const decomposed = accented.normalize('NFD');
    assert.notEqual(decomposed, accented);
    assert.ok(denySecrets('Bash', { command: `cat "${decomposed}/secrets/convex-deploy.env"` }, accented), 'Bash');
    assert.ok(denySecrets('Read', { file_path: path.join(decomposed, 'secrets', 'x') }, accented), 'Read');
  } finally {
    fs.rmSync(accented, { recursive: true, force: true });
  }
});

test('a long command with an unclosed ${ is checked quickly', () => {
  // The second pass found the first rewrite of ${X...} quadratic on these.
  for (const command of [`printf %s '\${${'A'.repeat(64_000)}'`, `echo ${'${a'.repeat(20_000)}`]) {
    const start = performance.now();
    deny(command);
    const took = performance.now() - start;
    assert.ok(took < 500, `${command.length} characters took ${Math.round(took)} ms`);
  }
});


test('limited file tools cannot replace managed CLI bytes or authenticity records', () => {
  for (const tool of ['Write', 'Edit', 'NotebookEdit']) {
    assert.match(denySecrets(tool, { file_path: path.join(home, 'tools', 'codex', '1.2.3', 'verified-artifacts.json') }, home) ?? '', /data files/);
  }
});


// Windows sends no native sandbox (Mike, 1 Dec), so this check never runs
// there, and its backslash paths would all read as escapes.
test('effective read exceptions must be provably disjoint from secrets', { skip: process.platform === 'win32' && 'no native sandbox on Windows' }, () => {
  const settings = (allowRead: unknown[]) => ({ sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { denyRead: protectedRunnerPaths(home).secrets, denyWrite: [home], allowRead } } });
  for (const p of [home, path.join(home, 'secrets'), path.join(home, 'secrets', 'runner-token'), path.join(home, 'SECRETS', 'nested'), '//host/share/data', '~/file', '/tmp/$HOME', '/tmp/%USERPROFILE%', '/tmp/*', '/tmp/[abc]', path.join(home, '{secrets,notes}'), path.join(home, '@(secrets)'), path.join(home, '!(threads)'), path.join(home, 'secr\\ets')]) assert.ok(unsafeSecretsSandbox(settings([p]), home), p);
  assert.equal(unsafeSecretsSandbox(settings([path.join(home, 'threads')]), home), undefined);
});

// Below Full access no shell may write a patch folder (code-writes.ts,
// patchFolderDenies): settings whose denyWrite lost it fail the same way.
test("the effective sandbox must deny writing the patch folders it was given", { skip: process.platform === 'win32' && 'no native sandbox on Windows' }, () => {
  const settings = (extra: string[]) => ({ sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { denyRead: protectedRunnerPaths(home).secrets, denyWrite: [home, ...extra], allowRead: [] } } });
  assert.match(unsafeSecretsSandbox(settings([]), home, ['/**/.threadbear']) ?? '', /patch folders/);
  assert.equal(unsafeSecretsSandbox(settings(['/**/.threadbear']), home, ['/**/.threadbear']), undefined);
});

test('a Monitor command naming the secrets is refused like a Bash one (Windows relies on this)', () => {
  assert.ok(denySecrets('Monitor', { command: `tail -f ${path.join(home, 'secrets', 'runner-token')}`, description: 'watch' }, home));
  assert.equal(denySecrets('Monitor', { command: 'tail -f build.log', description: 'watch' }, home), undefined);
});

// Gemini's fifth review of Daybreak 228: the copies of repositories' git
// config are no file tool's to read either.
test("Claude's file tools can't read the runner's copies of a repository's git config", () => {
  const copy = path.join(home, 'runner', 'git-snapshots', 'git-abc', 'config');
  assert.ok(denySecrets('Read', { file_path: copy }, home));
  assert.ok(denySecrets('Grep', { pattern: '.', path: path.join(home, 'runner') }, home));
  assert.equal(denySecrets('Read', { file_path: path.join(home, 'runner', 'notes.txt') }, home), undefined);
});

// Codex's review of the email hold (11 Dec 2026): a runner.json that's a
// link is read through it, so the file it leads to is the setting, and only
// the data folder was kept from threads below Full access.
// Windows needs Developer Mode to make a link, which CI's runners lack.
const noLinks = process.platform === 'win32' && 'making a link needs Developer Mode on Windows';
function scratch(): { data: string; other: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-outside-')));
  after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'Threadbear');
  const other = path.join(root, 'elsewhere');
  fs.mkdirSync(data);
  fs.mkdirSync(other);
  return { data, other };
}

test('a runner.json that is a link: where it leads is no more writable than the data folder', { skip: noLinks }, () => {
  const { data, other } = scratch();
  const target = path.join(other, 'dotfiles', 'runner.json');
  fs.mkdirSync(path.dirname(target));
  fs.writeFileSync(target, '{"outsideHold":true}');
  // Nothing linked: nothing outside is protected, and a file there is anyone's.
  fs.writeFileSync(path.join(data, 'runner.json'), '{}');
  assert.deepEqual(protectedOutside(data), []);
  assert.equal(denySecrets('Write', { file_path: target, content: '{}' }, data), undefined);
  // Linked through a second link: each hop and the real file count.
  fs.rmSync(path.join(data, 'runner.json'));
  const hop = path.join(other, 'hop.json');
  fs.symlinkSync(target, hop);
  fs.symlinkSync(hop, path.join(data, 'runner.json'));
  assert.deepEqual(protectedOutside(data).sort(), [hop, target].sort());
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.match(denySecrets(tool, { file_path: target }, data) ?? '', /Full access/, tool);
    assert.match(denySecrets(tool, { file_path: hop }, data) ?? '', /Full access/, tool);
  }
  // By another spelling, and from the folder it's in.
  assert.ok(denySecrets('Write', { file_path: path.join(other, 'dotfiles', '..', 'dotfiles', 'runner.json') }, data));
  assert.ok(denySecrets('Edit', { file_path: 'runner.json' }, data, path.dirname(target)));
  assert.ok(inProtectedOutside(target, data));
  // Its neighbours aren't the runner's.
  assert.equal(denySecrets('Write', { file_path: path.join(other, 'dotfiles', 'zshrc') }, data), undefined);
  assert.equal(inProtectedOutside(path.join(other, 'dotfiles', 'zshrc'), data), false);
  // Reading it is as before: only the secrets are unreadable.
  assert.equal(denySecrets('Read', { file_path: target }, data), undefined);
});

test('a linked folder of the data folder counts the same, and a link that stays inside adds nothing', { skip: noLinks }, () => {
  const { data, other } = scratch();
  const big = path.join(other, 'big-disk', 'threads');
  fs.mkdirSync(big, { recursive: true });
  fs.symlinkSync(big, path.join(data, 'threads'));
  fs.writeFileSync(path.join(data, 'real.json'), '{}');
  fs.symlinkSync(path.join(data, 'real.json'), path.join(data, 'alias.json'));
  assert.deepEqual(protectedOutside(data), [big]);
  assert.ok(denySecrets('Write', { file_path: path.join(big, 'th1', 'thread.json') }, data));
});

// The same review: the email watcher's commands run by themselves, as the
// runner's user, and their scripts sat outside the data folder.
test("the email watcher's scripts, and the folder they load from, can't be written below Full access", () => {
  const { data, other } = scratch();
  const dir = path.join(other, 'my mail');
  fs.mkdirSync(dir);
  for (const f of ['fetch.py', 'doorbell.py', 'stamp.py', 'helper.py']) fs.writeFileSync(path.join(dir, f), '# script\n');
  const program = path.join(other, 'bin', 'python3');
  fs.mkdirSync(path.dirname(program));
  fs.writeFileSync(program, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 1]));
  fs.writeFileSync(path.join(other, 'bin', 'other-tool'), '#!/bin/sh\n');
  const quoted = (f: string) => `${program} -I "${path.join(dir, f)}"`;
  fs.writeFileSync(path.join(data, 'runner.json'), JSON.stringify({ mailWatch: { command: quoted('fetch.py'), watchCommand: quoted('doorbell.py'), markCommand: quoted('stamp.py') } }));
  const { paths, shared } = mailScriptProtection(data);
  assert.deepEqual(shared, []);
  assert.deepEqual(paths.sort(), [dir, program, ...['fetch.py', 'doorbell.py', 'stamp.py'].map((f) => path.join(dir, f))].sort());
  // Each script, what it imports from beside it, a module planted under a
  // standard one's name, and a compiled copy.
  for (const f of ['fetch.py', 'doorbell.py', 'stamp.py', 'helper.py', 'json.py', path.join('__pycache__', 'helper.cpython-313.pyc')]) {
    assert.match(denySecrets('Write', { file_path: path.join(dir, f) }, data) ?? '', /email watcher/, f);
  }
  assert.ok(denySecrets('NotebookEdit', { notebook_path: path.join(dir, 'x.ipynb') }, data));
  // The program it runs is protected as a file, not its whole folder.
  assert.ok(denySecrets('Write', { file_path: program }, data));
  assert.equal(denySecrets('Write', { file_path: path.join(other, 'bin', 'other-tool') }, data), undefined);
  assert.equal(denySecrets('Write', { file_path: path.join(other, 'notes.md') }, data), undefined);
  // Paused, the command is still there to be switched back on.
  fs.writeFileSync(path.join(data, 'runner.json'), JSON.stringify({ mailWatch: { enabled: false, command: `'${path.join(dir, 'fetch.py')}'` } }));
  assert.ok(denySecrets('Edit', { file_path: path.join(dir, 'fetch.py') }, data));
  // No watcher, nothing protected.
  fs.writeFileSync(path.join(data, 'runner.json'), '{}');
  assert.deepEqual(protectedOutside(data), []);
  assert.equal(denySecrets('Edit', { file_path: path.join(dir, 'fetch.py') }, data), undefined);
});

test("a mail script in a folder other work shares is protected as a file, and said to be", () => {
  const { data, other } = scratch();
  // The top of a checkout.
  const repo = path.join(other, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'fetch.sh'), '#!/bin/sh\n');
  // The folder the watcher's threads start in.
  const work = path.join(other, 'work');
  fs.mkdirSync(path.join(work, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(work, 'bell.sh'), '#!/bin/sh\n');
  // One above the default folder.
  const above = path.join(other, 'above');
  fs.mkdirSync(path.join(above, 'default'), { recursive: true });
  fs.writeFileSync(path.join(above, 'mark.sh'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(data, 'runner.json'), JSON.stringify({ defaults: { cwd: path.join(above, 'default') }, mailWatch: { folder: work, command: path.join(repo, 'fetch.sh'), watchCommand: `sh ${path.join(work, 'bell.sh')}`, markCommand: path.join(above, 'mark.sh') } }));
  const { paths, shared } = mailScriptProtection(data);
  const scripts = [path.join(repo, 'fetch.sh'), path.join(work, 'bell.sh'), path.join(above, 'mark.sh')];
  assert.deepEqual(shared.sort(), [...scripts].sort());
  assert.deepEqual(paths.sort(), [...scripts].sort());
  for (const s of scripts) assert.ok(denySecrets('Write', { file_path: s }, data), s);
  assert.equal(denySecrets('Write', { file_path: path.join(repo, 'README.md') }, data), undefined);
  assert.equal(denySecrets('Write', { file_path: path.join(work, 'sub', 'notes.md') }, data), undefined);
});

test("a mail script named from the user's home, or through a link, is found", { skip: noLinks }, () => {
  const { data, other } = scratch();
  const userHome = path.join(other, 'me');
  const real = path.join(other, 'real-mail');
  fs.mkdirSync(path.join(userHome, 'mail'), { recursive: true });
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(userHome, 'mail', 'a.sh'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(real, 'b.mjs'), '// b\n');
  fs.symlinkSync(real, path.join(userHome, 'linked'));
  fs.writeFileSync(path.join(data, 'runner.json'), JSON.stringify({ mailWatch: { command: '~/mail/a.sh --new', watchCommand: 'node $HOME/linked/b.mjs', markCommand: 'FOO=1 ${HOME}/mail/a.sh; mail/a.sh' } }));
  const { paths } = mailScriptProtection(data, userHome);
  assert.deepEqual(paths.sort(), [path.join(userHome, 'mail'), path.join(userHome, 'mail', 'a.sh'), real, path.join(real, 'b.mjs'), path.join(userHome, 'linked'), path.join(userHome, 'linked', 'b.mjs')].sort());
  assert.ok(inProtectedOutside(path.join(real, 'new.mjs'), data, undefined, userHome));
  assert.ok(inProtectedOutside(path.join(userHome, 'linked', 'new.mjs'), data, undefined, userHome));
});

test('the effective sandbox must deny writing what the runner runs outside its folder', { skip: process.platform === 'win32' && 'no native sandbox on Windows' }, () => {
  const { data, other } = scratch();
  const script = path.join(other, 'mail', 'fetch.sh');
  fs.mkdirSync(path.dirname(script));
  fs.writeFileSync(script, '#!/bin/sh\n');
  fs.writeFileSync(path.join(data, 'runner.json'), JSON.stringify({ mailWatch: { command: script } }));
  const outside = protectedOutside(data);
  const settings = (extra: string[]) => ({ sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { denyRead: protectedRunnerPaths(data).secrets, denyWrite: [data, ...extra], allowRead: [] } } });
  assert.ok(unsafeSecretsSandbox(settings([]), data, outside));
  assert.equal(unsafeSecretsSandbox(settings(outside), data, outside), undefined);
});
