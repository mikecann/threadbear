// What's in a plugin's files that its author might not want everybody to see
// (`tb plugin submit`): a home folder, a computer's name, an account's id, an
// email address, a key. It knows the shapes it knows, so it's a help before
// sharing and never a promise. What it finds is named by where it is, and a key
// is never said.
import { redactSecrets } from './redaction.ts';

/** Whose computer this is, which their files may name. */
export type Me = { home: string; computers: readonly string[] };

// Names a guide uses for anybody.
const ANYBODY = /^(?:you|me|user|users|username|name|yourname|your-name|someone|example|shared|runner|alice|bob|jane|john|x|\.{3}|…)$/i;
// By itself, not the end of a web address, where /users/ is anybody's.
const HOMES = /(?:(?<![\w.])\/(?:Users|home)\/|\b[A-Za-z]:[\\/]+[Uu]sers[\\/]+)([^\\/\s"'`)<>{}$%*:;,]+)/g;
// A host at home: by name, on a tailnet, or by a number that's only a private network's.
const AT_HOME = /(?<![\w.-])(?:[a-z0-9][a-z0-9-]*\.local(?![\w.-])|(?:[a-z0-9-]+\.)+ts\.net\b|(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\w.]))/i;
const ACCOUNT = /\barn:aws[\w-]*:[^:\s]*:[^:\s]*:\d{12}:|\bacct_[A-Za-z0-9]{10,}|\b(?:account|team|org(?:ani[sz]ation)?|customer|tenant)[ _-]?id\b["']?\s*[:=]\s*["']?(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{8,}/i;
const EMAIL = /(?<![\w.+-])(?!git@|no-?reply@)[\w.+-]{1,64}@(?!(?:[\w-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost|noreply\.github\.com)\b)(?:[\w-]{1,63}\.){1,5}[a-z]{2,24}\b/i;

const plain = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'");

// Said of a line, or of a name. `words` is whether it's text, where the looser shapes mean something.
function inLine(line: string, me: Me, words: boolean): string[] {
  const out: string[] = [];
  const low = plain(line);
  const homes = [...line.matchAll(HOMES)].filter((m) => !ANYBODY.test(m[1]!));
  if (me.home.length > 3 && low.includes(plain(me.home))) out.push(`your home folder (${me.home})`);
  else if (homes.length) out.push(`somebody's home folder (${homes[0]![0]})`);
  const named = me.computers.find((c) => c.length > 4 && low.includes(plain(c)));
  if (named) out.push(`this computer's name (${named})`);
  if (!words) return out;
  const host = named ? undefined : AT_HOME.exec(line)?.[0];
  if (host) out.push(`a computer on your own network (${host})`);
  if (ACCOUNT.test(line)) out.push("what looks like an account's id");
  const mail = EMAIL.exec(line)?.[0];
  if (mail) out.push(`an email address (${mail})`);
  return out;
}

/** Each thing in `files` worth a look before they're shared, as "where: what". */
export function privateThings(files: readonly { path: string; bytes: Buffer }[], me: Me): string[] {
  const out: string[] = [];
  for (const { path, bytes } of files) {
    for (const what of inLine(path, me, false)) out.push(`${path}: its name has ${what}`);
    // A picture's own notes can hold a path too.
    if (bytes.includes(0)) {
      for (const what of inLine(bytes.toString('latin1'), me, false)) out.push(`${path}: ${what}`);
      continue;
    }
    const text = bytes.toString('utf8');
    const before = out.length;
    for (const [i, line] of text.split('\n').entries()) {
      const at = `${path}, line ${i + 1}`;
      for (const what of inLine(line, me, true)) out.push(`${at}: ${what}`);
      if (redactSecrets(line).redacted) out.push(`${at}: what looks like a key or a password`);
    }
    // One over several lines, as a private key is.
    if (!out.slice(before).some((s) => s.endsWith('a key or a password')) && redactSecrets(text).redacted) out.push(`${path}: what looks like a key or a password`);
  }
  return out;
}
