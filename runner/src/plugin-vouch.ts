// Words and signs that would pass somebody's plugin off as Threadbear's own, or
// as one that's been looked at (docs/protocol/plugins.md, "Other people's, from
// the directory"). What's on the list was let in and never looked into, so none may
// say it was. Words have other meanings ("trusted certificates"), so these are only
// pointed out to whoever lets one in.
import { LIST_REPO, type Listing } from './plugin-listing.ts';
import { shownLine } from './plugin-ui.ts';

const TICKS = /[\u2705\u2611\u2713\u2714\u{1f5f8}\u{1f5f9}\u{1f6e1}\u{1f3c5}\u{1f396}\u{1f510}\u{1f512}\u{1f43b}\u{1f43e}]/u;

// Letters that look like one of ours, by ours. i, l and 1 are one letter here,
// as they are in most fonts.
const ALIKE: Record<string, string> = {
  '0': 'o', '1': 'i', l: 'i', '3': 'e', '4': 'a', '5': 's', '7': 't',
  // Cyrillic and Greek.
  '\u0430': 'a', '\u0432': 'b', '\u0435': 'e', '\u0451': 'e', '\u0456': 'i', '\u0457': 'i', '\u04cf': 'i', '\u0458': 'j', '\u043a': 'k', '\u043c': 'm', '\u043d': 'h', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0455': 's', '\u0442': 't', '\u0443': 'y', '\u0445': 'x', '\u0501': 'd', '\u051b': 'q', '\u051d': 'w', '\u04bb': 'h',
  '\u03b1': 'a', '\u03b2': 'b', '\u03b5': 'e', '\u03b7': 'n', '\u03b9': 'i', '\u03ba': 'k', '\u03bd': 'v', '\u03bf': 'o', '\u03c1': 'p', '\u03c4': 't', '\u03c5': 'u', '\u03c7': 'x',
};
/** As it looks at a glance: no capitals, accents or width, and one letter for all that look like it. */
const glance = (words: string) => [...words.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()].map((c) => ALIKE[c] ?? c).join('').replaceAll('rn', 'm');

const SAYS = new RegExp(`\\b(?:${['official', 'officially', 'verified', 'trusted'].map(glance).join('|')})\\b`);
const OURS = glance('threadbear');
// In a description it's what nearly every one is for, so only as who made it.
const BY_US = new RegExp(`\\bby\\s+(?:the\\s+)?${OURS}|${OURS}(?:['\u2019]s)?\\s+(?:own|team|staff|makers?)\\b`);
const MAKER = LIST_REPO.split('/')[0]!;

// A letter more or less, or another one, is how a name is usually faked.
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
}

/** What the person who lets a listing in should read first, in words for both them and whoever sent it. */
export function vouching(p: Pick<Listing, 'by' | 'name' | 'title' | 'description' | 'page' | 'ui'>): string[] {
  const out: string[] = [];
  const said: [string, string | undefined, boolean][] = [
    ['Its title', p.title, true],
    ['Its name', p.name, true],
    ['Its description', p.description, false],
    ['What its page says', p.page?.about, false],
    ...p.ui.contributions.map((c): [string, string, boolean] => ['A title in it', c.title, false]),
  ];
  for (const [what, words, name] of said) {
    if (!words) continue;
    const seen = glance(words);
    const odd = SAYS.test(seen) || BY_US.test(seen) || TICKS.test(words) || (name && seen.replace(/[^\p{L}\p{N}]/gu, '').includes(OURS));
    if (odd) out.push(`${what} could read as Threadbear vouching for it, or having made it: \u201c${shownLine(words, 80) ?? ''}\u201d.`);
  }
  if (p.by.toLowerCase() !== MAKER.toLowerCase()) {
    const seen = glance(p.by);
    const plain = seen.replaceAll('-', '');
    if (SAYS.test(seen) || plain.includes(OURS) || nearly(plain, OURS) || nearly(plain, glance(MAKER))) out.push(`Its owner's name, ${p.by}, looks like Threadbear's own or its maker's.`);
  }
  return out;
}
