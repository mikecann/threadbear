// What's in a plugin's files that its author might not want everybody to see
// (`tb plugin submit`): a home folder, a computer's name, an account's id, an
// email address, a key. It knows the shapes it knows, so it's a help before
// sharing and never a promise. One that cried wolf would only teach people to
// pass --anyway, so what's as often nothing is said only where this computer
// bears it out: a `~/dev/x` that's here, a short name where a host's would be.
// What it finds is named by where it is, and a key is never said.
import path from 'node:path';
import { redactSecrets } from './redaction.ts';

/** Whose computer this is, which their files may name, and whether a path is one on it. */
export type Me = { home: string; computers: readonly string[]; has: (path: string) => boolean };

// Names a guide uses for anybody.
const ANYBODY = /^(?:you|me|user|users|username|name|yourname|your-name|someone|example|shared|runner|alice|bob|jane|john|x|\.{3}|…)$/i;
const PART = String.raw`[^\\/\s"'\x60)<>{}$%*:;,]+`;
// By itself, not the end of a web address, where /users/ is anybody's.
const HOMES = new RegExp(String.raw`(?:(?<![\w.])\/(?:Users|home)\/|\b[A-Za-z]:[\\/]+[Uu]sers[\\/]+)(${PART})`, 'g');
// Two folders down, and none that every computer has (~/.ssh, ~/Library).
const IN_HOME = new RegExp(String.raw`(?<![\w.~])~\/(?!\.|Library\/)(${PART})\/(${PART})`, 'g');
const DISKS = new RegExp(String.raw`(?<![\w.])\/Volumes\/(${PART})`, 'g');
// A host at home: by name, on a tailnet, or by a number that's only a private
// network's. A plain word's name has to be where a host goes, as `node.local` is
// code a lot more often than it's a computer.
const AT_HOME = /(?<![\w.-])(?:(?:(?<=\/\/|@)[a-z0-9-]+|(?=[a-z]*[\d-])[a-z0-9-]+|[a-z]+(?=\.[a-z.]+:\d{2,5}\b))\.(?:local|lan|home\.arpa)(?![\w.-])|(?:[a-z0-9-]+\.)+ts\.net\b|(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\w.]))/i;
const ACCOUNT = /\barn:aws[\w-]*:[^:\s]*:[^:\s]*:\d{12}:|\bacct_[A-Za-z0-9]{10,}|\b(?:account|team|org(?:ani[sz]ation)?|customer|tenant)[ _-]?id\b["']?\s*[:=]\s*["']?(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{8,}/i;
const EMAIL = /(?<![\w.+-])(?!git@|no-?reply@)[\w.+-]{1,64}@(?!(?:[\w-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost|noreply\.github\.com)\b)(?:[\w-]{1,63}\.){1,5}[a-z]{2,24}\b/gi;
// Besides those redaction.ts knows, which is what's scrubbed from everything
// sent to Convex, so it can't be as free as this with what it takes for one.
const KEYS = [
  // An address that lets anybody who has it post there.
  /https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/gi,
  /https:\/\/hooks\.zapier\.com\/hooks\/catch\/\d+\/\w+/gi,
  /https:\/\/hook\.[a-z0-9.]{2,12}\.make\.com\/\w{20,}/gi,
  /https:\/\/[\w.-]{1,80}\.webhook\.office\.com\/webhookb2\/[\w@/-]{20,}/gi,
  /https:\/\/maker\.ifttt\.com\/trigger\/\w+\/(?:json\/)?with\/key\/[\w-]{10,}/gi,
  /\btskey-[a-z]+-[A-Za-z0-9-]{10,}/g,
  /\bre_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  /\b(?:dckr_pat|sntry[su]|figd)_[\w-]{20,}/g,
  /\bATATT3x[\w=-]{20,}/g,
  /\bAccountKey=[A-Za-z0-9+/]{40,}={0,2}/g,
  /\bcookie["']?\s*[:=]\s*["']?[\w.-]{1,60}=(?=[^\s;"']*\d)[^\s;"']{16,}/gi,
  /\b(?:password|passwd|passphrase|pwd)["']?\s*[:=]\s*(["'])(?=[^"'\s]*\d)[^"'\s]{6,11}\1/gi,
  // A mix no name of anything has.
  /\b(?:key|Key|KEY)["']?\s*[:=]\s*(["'])(?=[^"']*[a-z])(?=[^"']*[A-Z])(?=[^"']*\d)[A-Za-z0-9+/_-]{24,}={0,2}\1/g,
];

const plain = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'");
// A guide's stand-in for one: "your-api-key", with nothing in it that's anybody's.
const STAND_IN = /(?<=[=:]\s*["']?)(?:your|example|change[-_]?me|insert|placeholder|x{4,})(?![\w-]*\d)[\w-]*/gi;
const hasKey = (words: string) => {
  const own = words.replace(STAND_IN, '');
  return hidden(own) !== own;
};
const hidden = (words: string) => KEYS.reduce((s, r) => s.replace(r, '[REDACTED]'), redactSecrets(words).text);

// A name that's nobody else's word is this computer's wherever it is. Any other
// ("m5", "Studio", the "MacBook Pro" they're all sold as) only where a host goes.
const ITS_OWN = /^(?=.{5})(?!(?:mac|book|i|mini|pro|air|studio|max|ultra|[\s\d-])+$).*[^a-z]/;
function nameIn(low: string, name: string): boolean {
  const its = plain(name);
  if (ITS_OWN.test(its)) return low.includes(its);
  const n = its.replace(/[^\w]/g, '\\$&');
  return new RegExp(String.raw`(?:\w@|:\/\/|\b(?:ssh|scp|sftp|rsync|mosh|ping)\s+|\bhost(?:name)?["']?\s*[:=]\s*["']?)${n}(?![\w-])|(?<![\w.-])${n}\.(?:local|lan)(?![\w.-])`).test(low);
}

// Said of a line, a name, or what can be read in a file that isn't text.
function inLine(line: string, me: Me): string[] {
  const out = places(line, me);
  const low = plain(line);
  const named = me.computers.some((c) => nameIn(low, c));
  const host = named ? undefined : AT_HOME.exec(line)?.[0];
  if (host) out.push(`a computer on your own network (${host})`);
  if (ACCOUNT.test(line)) out.push("what looks like an account's id");
  for (const [mail] of line.matchAll(EMAIL)) out.push(`an email address (${mail})`);
  if (hasKey(line)) out.push(A_KEY);
  return out;
}

// Of those, the ones too long or odd to be there by chance, in any bytes at all.
function places(line: string, me: Me): string[] {
  const out: string[] = [];
  const low = plain(line);
  const theirs = (found: RegExp) => [...line.matchAll(found)].filter((m) => !ANYBODY.test(m[1]!));
  if (me.home.length > 3 && low.includes(plain(me.home))) out.push(`your home folder (${me.home})`);
  else for (const [home] of theirs(HOMES)) out.push(`somebody's home folder (${home})`);
  for (const [at, one, two] of line.matchAll(IN_HOME)) if (one !== '..' && two !== '..' && me.has(path.join(me.home, one!, two!))) out.push(`a folder on this computer (${at})`);
  for (const [disk, name] of theirs(DISKS)) if (name !== 'Macintosh') out.push(`a disk of yours (${disk})`);
  const named = me.computers.find((c) => nameIn(low, c));
  if (named) out.push(`this computer's name (${named})`);
  return out;
}

// What can be read in a file that isn't text: a picture's notes, a program's
// own words, in one byte a letter or two. Shorter than this, it's as likely chance.
function readable(bytes: Buffer): string[] {
  const all = bytes.toString('latin1');
  const wide = [...all.matchAll(/(?:[\x20-\x7e]\0){8,}|(?:\0[\x20-\x7e]){8,}/g)].map(([s]) => s.replaceAll('\0', ''));
  return [...(all.match(/[\x20-\x7e]{16,}/g) ?? []), ...wide];
}

// A file's text, if that's what it is.
function textOf(bytes: Buffer): string | undefined {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(0, bytes.length & ~1)).swap16().toString('utf16le');
  return bytes.includes(0) ? undefined : bytes.toString('utf8');
}

type Found = { where: string; what: string };
const A_KEY = 'what looks like a key or a password';

// The address its plugin.json gives for its author, which is there to be seen.
function authorsOwn(files: readonly { path: string; bytes: Buffer }[]): string | undefined {
  try {
    const { author } = JSON.parse(files.find((f) => f.path === 'plugin.json')?.bytes.toString('utf8') ?? '{}') as { author?: { email?: unknown } };
    return typeof author?.email === 'string' ? author.email.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** Each thing in `files` worth a look before they're shared, as "where: what", with the same one in more places said once. */
export function privateThings(files: readonly { path: string; bytes: Buffer }[], me: Me): string[] {
  const said = new Map<string, Found & { more: number }>();
  const own = `an email address (${authorsOwn(files) ?? ''})`;
  for (const f of everywhere(files, me)) {
    if (f.what.toLowerCase() === own) continue;
    // Which one comes in brackets. It isn't said of a key or an account, so each of those is its own.
    const its = f.what.endsWith(')') ? f.what : `${f.where}: ${f.what}`;
    const had = said.get(its);
    if (had) had.more++;
    else said.set(its, { ...f, more: 0 });
  }
  return [...said.values()].map(({ where, what, more }) => `${where}: ${what}${more ? `, and in ${more} more ${more === 1 ? 'place' : 'places'}` : ''}`);
}

function everywhere(files: readonly { path: string; bytes: Buffer }[], me: Me): Found[] {
  const out: Found[] = [];
  for (const { path: its, bytes } of files) {
    // Its name could be the key.
    const name = hidden(its);
    for (const what of inLine(its, me)) out.push({ where: `${name}, in its name`, what });
    const text = textOf(bytes);
    if (text === undefined) {
      for (const what of new Set([...places(bytes.toString('latin1'), me), ...readable(bytes).flatMap((s) => inLine(s, me))])) out.push({ where: name, what });
      continue;
    }
    const before = out.length;
    for (const [i, line] of text.split('\n').entries()) for (const what of inLine(line, me)) out.push({ where: `${name}, line ${i + 1}`, what });
    // One over several lines, as a private key is.
    if (!out.slice(before).some((f) => f.what === A_KEY) && hasKey(text)) out.push({ where: name, what: A_KEY });
  }
  return out;
}
