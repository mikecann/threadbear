// The Plugins page (src/plugins.html): "What would you like Threadbear to do?", over the plugins
// other people share. Mike picked it over a page of plugins shown working and a plain list (2 Jan
// 2027). The list is /plugins.json, which the Worker has checked (site/plugin-list.mjs).
//
// What you type stays here. It's matched in the page, on words, and it's never in an address that
// goes to a server: only in the threadbear:// link, which your own computer opens.
//
// Everything in the list is a stranger's words, so it's only ever set as text, and its links go to
// GitHub or to Threadbear. The app has a small model to find one with (docs/protocol/plugins.md,
// "Finding one, or having it made"). This has the words people use for the same thing (ALIKE) and no
// more, so Make it stays under whatever it finds.
//
// The finding is plain functions with no DOM, for runner/test/unit/site-plugins.test.ts.

/** The most of your words the app takes from a link (desktop/core/src/thread_link.rs), and the fewest it makes one from. */
const ASK_MAX = 300;
const ASK_MIN = 4;
const LIST_REPO = "https://github.com/mikecann/threadbear-plugins";

// -------------------------------------------------------------------- finding one

// Said of anything, so they're no help in finding it.
const EMPTY = new Set(("a about all also am an and any are as at be been being but by can could did do does each every few for from get gets getting give"
  + " go going got had has have having help how i id if im in into is it its just keep know let lets like ll make makes making me my need needs new of off on one"
  + " or our out please s see show shows so some something start t tell than that the their them there they thing things this threadbear to too up us use using"
  + " ve want wants was way we what whats when whenever where whether which while who whose will with without would you your").split(" "));
// What most plugins are, so a match on one of these alone says little.
const WEAK = new Set(["agent", "beside", "button", "check", "list", "open", "panel", "plugin", "press", "project", "section", "thread", "turn", "wait", "work"]);

// One name however it's written, so "request" alone isn't half of it.
const NAMES = [
  [/\b(?:pull|merge)[\s-]?requests?\b|\b(?:prs?|mrs?)\b/g, "pullrequest"],
  [/\bstory[\s-]books?\b/g, "storybook"],
  [/\bdesign systems?\b/g, "component"],
  [/\be-mails?\b/g, "email"],
];

// Words people use for the same thing. Each line is written as people write them, and stemmed below.
const ALIKE = [
  "server service uptime status health healthy outage down offline online alive monitor ping",
  "weight weigh heavy heavier size big bigger large larger bloat bloated bundle kb mb kilobytes",
  "pullrequest review reviewer approve approval merge",
  "storybook story stories component gallery",
  "test tests testing spec ci",
  "comment reply replies feedback",
  "error crash exception bug fault broken",
  "issue ticket todo task linear jira",
  "deploy deployment release ship publish production live",
  "spelling spell typo typos grammar proofread",
  "site website web page webpage browser preview localhost",
  "git branch worktree commit",
  "video youtube clip film",
  "cost price spend spending money bill invoice",
  "fast faster slow slower speed performance perf lag",
  "chart graph stats statistics metrics analytics numbers dashboard",
  "calendar meeting event agenda schedule",
  "doc docs documentation readme",
  "email mail inbox gmail",
].map((line) => new Set(line.split(" ").map(stemWord)));

/** A word without its ending, near enough: "weighs" and "weighing" are "weigh". */
export function stemWord(word) {
  let w = word;
  if (w.length > 4 && /ie[sdr]$/.test(w)) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && /(?:ss|sh|ch|x)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && /[^sui]s$/.test(w)) w = w.slice(0, -1);
  // "shipping" is "ship", but "spell" stays as it is.
  if (w !== word && /([bdgmnprt])\1$/.test(w)) w = w.slice(0, -1);
  return w.length > 3 && w.endsWith("e") ? w.slice(0, -1) : w;
}

/** Text as the stems of its words, without the ones that say nothing. */
function listStems(text) {
  let words = text.toLowerCase().replace(/['\u2019]/g, "");
  for (const [pattern, name] of NAMES) words = words.replace(pattern, name);
  return (words.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !EMPTY.has(w)).map(stemWord);
}

// Where a word is, and how much it says about what the plugin's for.
const FIELDS = [
  [1, (p) => `${p.title} ${p.id.split("/")[1]}`],
  [0.95, (p) => p.line],
  [0.9, (p) => p.by],
  [0.8, (p) => [...p.adds, ...p.reach, p.find].join(" ")],
];
const ALIKE_COUNTS = 0.65;
const START_COUNTS = 0.8;
/** How much of what you asked a plugin has to answer to be one that does it. */
const CLEAR = 0.5;

const wordsOf = new WeakMap();
/** A plugin's words, each with the most it counts for. Read once, as it's asked for on every key. */
function readWords(plugin) {
  let words = wordsOf.get(plugin);
  if (!words) {
    words = new Map();
    for (const [counts, read] of FIELDS) for (const stem of listStems(read(plugin))) if (!words.has(stem)) words.set(stem, counts);
    wordsOf.set(plugin, words);
  }
  return words;
}

/** How well a plugin has one word of what you asked, 0 to 1. `unfinished`: it's still being typed. */
function matchWord(words, stem, unfinished) {
  let best = words.get(stem) ?? 0;
  const startMin = unfinished ? 1 : 4;
  for (const [word, counts] of words) {
    if (counts * START_COUNTS > best && stem.length >= startMin && word.startsWith(stem)) best = counts * START_COUNTS;
  }
  for (const group of ALIKE) {
    if (!group.has(stem)) continue;
    for (const other of group) best = Math.max(best, (words.get(other) ?? 0) * ALIKE_COUNTS);
  }
  return best;
}

/**
 * The plugins that do what `text` asks, best first, or all of them in the list's order when it
 * asks nothing. `typing` is while the last word may not be finished.
 */
export function rankPlugins(plugins, text, typing = false) {
  const stems = [...new Set(listStems(text.slice(0, 1000)))];
  if (!stems.length) return plugins;
  // The last word's only a start until there's a space after it.
  const start = typing ? stemWord(/[\p{L}\p{N}]*$/u.exec(text.toLowerCase())[0]) : undefined;
  const all = plugins.map(readWords);
  const asks = stems.map((stem) => {
    const matches = all.map((words) => matchWord(words, stem, stem === start));
    // In a long list, a word most of them have says as little as "panel" does.
    const common = plugins.length >= 8 && matches.filter((m) => m > 0).length > plugins.length / 2;
    return { matches, counts: WEAK.has(stem) || common ? 0.25 : 1, unknown: stem === start && !matches.some((m) => m > 0) };
  });
  // A word that's half typed and like nothing yet doesn't count against the rest.
  const known = asks.filter((a) => !a.unknown);
  const most = known.reduce((sum, a) => sum + a.counts, 0);
  return plugins
    .map((plugin, i) => ({ plugin, score: known.reduce((sum, a) => sum + a.counts * a.matches[i], 0) / (most || 1) }))
    .filter(({ score }) => score >= CLEAR)
    .sort((a, b) => b.score - a.score)
    .map(({ plugin }) => plugin);
}

// Things to ask, in the order they'd be offered. Only ones the list answers are.
const ASKS = [
  "Pull requests to review", "See if my servers are up", "My Storybook beside the thread", "Comments on my videos", "How heavy my page got",
  "Errors from my live site", "Whether the last deploy worked", "Tickets assigned to me", "Spelling in my docs",
];

/** Up to three examples, each answered first by a plugin of its own. */
export function pickAsks(plugins) {
  const answered = new Set();
  return ASKS.filter((ask) => {
    const first = answered.size < 3 && rankPlugins(plugins, ask)[0];
    return first && !answered.has(first.id) && answered.add(first.id);
  });
}

// -------------------------------------------------------------------- its links

export const makeAddLink = (id) => `threadbear://plugins?listing=${encodeURIComponent(id)}`;

/** Your words, for the box in the app. Cut by character, as the app counts them. */
export function makeAskLink(text) {
  return `threadbear://plugins?ask=${encodeURIComponent([...text.trim().toWellFormed()].slice(0, ASK_MAX).join(""))}`;
}

export const makeReportLink = (id) => `${LIST_REPO}/issues/new?title=${encodeURIComponent(`Report: ${id}`)}`;

/**
 * Whose it is and where, as its code's address has it: github.com/owner/repo. A title can be
 * anybody's, even one that copies another plugin's, so a row always has this, and has it whole.
 */
export const nameRepo = (url) => url.split("/").slice(2, 5).join("/");

/** What it can reach as a card shows it. None of it is ever cut short: what there's no room for is behind a button that says how many. */
export function splitReach(reach) {
  const shown = [];
  for (const line of reach) {
    if (shown.length === 3 || shown.join("").length + line.length > 220) break;
    shown.push(line);
  }
  const rest = reach.slice(shown.length);
  return rest.length === 1 && rest[0].length <= 100 ? { shown: reach, rest: [] } : { shown, rest };
}

// -------------------------------------------------------------------- the page

/** An element with a class and what's in it. Strings go in as text. */
function make(tag, className, ...inside) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...inside.filter((x) => x !== null));
  return element;
}

/** A stranger's words beside ours: right-to-left ones, or marks that turn text round, stay inside. */
const makeTheirs = (words) => make("bdi", "", words);

function makeLink(href, className, ...inside) {
  const link = make("a", className, ...inside);
  link.href = href;
  return link;
}

/** A plugin's icon from the ones the build put in the page (site/plugin-icons.json), or a puzzle piece. */
function drawIcon(name) {
  const named = [name, name?.replace(/\.fill$/, "")].find((n) => n && document.getElementById(`plugin-icon-${n}`));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("class", "icon");
  use.setAttribute("href", `#plugin-icon-${named ?? "plain"}`);
  svg.append(use);
  return svg;
}

// A phone has no desktop app to open, and Threadbear on an iPhone takes these links and can do
// nothing with them. An iPad says it's a Mac, but one with a touch screen.
const onPhone = typeof navigator !== "undefined" && (/iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1));

/**
 * A link that opens the app, and what to do if it didn't, which shows under its card once it's
 * pressed. A page can't tell whether the app opened, so it says so either way.
 */
function makeAppLink(card, href, className, label, ...opens) {
  const link = makeLink(href, className, label);
  link.addEventListener("click", (event) => {
    if (onPhone) event.preventDefault();
    const note = make("p", "plug-note");
    note.setAttribute("role", "status");
    card.querySelector(".plug-note")?.remove();
    card.append(note);
    // After it's in the page, or a screen reader says nothing of it.
    note.append(...(onPhone
      ? ["Plugins go in Threadbear on your computer. Open this page there to carry on."]
      : [...opens, " ", document.getElementById("plug-nothing-happened").content.cloneNode(true)]));
  });
  return link;
}

function makeReach(plugin) {
  // One that reaches nothing says so, in the app's words.
  const { shown, rest } = splitReach(plugin.reach.length ? plugin.reach : ["Only shows what it adds"]);
  const list = make("ul", "plug-reach", ...[...plugin.adds, ...shown].map((line) => make("li", "", makeTheirs(line))));
  if (!rest.length) return list;
  const more = make("button", "plug-more", shown.length ? `${rest.length} more` : "What it can reach");
  more.type = "button";
  const item = make("li", "", more);
  more.addEventListener("click", () => item.replaceWith(...rest.map((line) => make("li", "", makeTheirs(line)))));
  list.append(item);
  return list;
}

function makeCard(plugin) {
  const card = make("li", "plug-card");
  const tile = make("span", "plug-tile", drawIcon(plugin.icon));
  // Checked to be a hex colour by the Worker, and set as one, never as a style of its own.
  if (/^#[0-9a-f]{6}$/i.test(plugin.color ?? "")) tile.style.backgroundColor = plugin.color;
  const repo = nameRepo(plugin.url);
  const code = makeLink(plugin.url.startsWith("https://github.com/") ? plugin.url : LIST_REPO, "", makeTheirs(repo));
  const report = makeLink(makeReportLink(plugin.id), "", "Report");
  // Each row's are the same words, so they say whose they are to a screen reader.
  code.setAttribute("aria-label", `See the code of ${plugin.title}, at ${repo}`);
  report.setAttribute("aria-label", `Report ${plugin.title}`);
  const add = makeAppLink(card, makeAddLink(plugin.id), "btn btn-sm", "Add to Threadbear", "Threadbear opens on ", makeTheirs(plugin.title), ", and asks you there before it's turned on.");
  add.setAttribute("aria-label", `Add ${plugin.title} to Threadbear`);
  card.append(
    tile,
    make("div", "plug-words",
      make("h2", "", makeTheirs(plugin.title), " ", make("span", "plug-by", "by ", makeTheirs(plugin.by))),
      make("p", "", makeTheirs(plugin.line))),
    // Before the button, so what it can reach is read out first.
    make("div", "plug-about", makeReach(plugin), make("p", "plug-links", code, report)),
    add,
  );
  return card;
}

function makePlain(title, line, action) {
  const card = make("li", "plug-card", make("div", "plug-words", make("h2", "", title), make("p", "", line)));
  if (action) card.append(action(card));
  return card;
}

if (typeof document !== "undefined" && document.getElementById("plug-ask")) setUpPage();

function setUpPage() {
  const input = document.getElementById("plug-ask");
  const chips = document.getElementById("plug-chips");
  const results = document.getElementById("plug-results");
  const status = document.getElementById("plug-status");
  /** The list, or null until it's here. */
  let plugins = null;
  let failed = false;
  /** One each, kept, so a row that stays isn't drawn again with what you'd opened in it shut. */
  const cards = new Map();
  const cardOf = (plugin) => cards.get(plugin.id) ?? cards.set(plugin.id, makeCard(plugin)).get(plugin.id);

  const makeIt = (text, title, className) => makePlain(title, "Say it in Threadbear and an agent makes it for you.",
    (card) => makeAppLink(card, makeAskLink(text), className, "Make it", "Threadbear opens with what you typed, ready to make."));

  const tryAgain = () => {
    const button = make("button", "btn btn-sm btn-ghost", "Try again");
    button.type = "button";
    button.addEventListener("click", load);
    return button;
  };

  function show(typing) {
    const text = input.value.trim();
    const canMake = [...text].length >= ASK_MIN;
    const found = plugins ? rankPlugins(plugins, text, typing && !/\s$/.test(input.value)) : [];
    const rows = found.map(cardOf);
    let says = "";
    if (!plugins) {
      const [title, line] = failed
        ? ["The list can't be had right now", "It comes from GitHub, which isn't answering."]
        : ["Getting the list", "One moment."];
      rows.push(makePlain(title, line, failed && tryAgain));
      says = title;
      if (canMake) rows.push(makeIt(text, "Or have it made", "btn btn-sm btn-ghost"));
    } else if (!text) {
      if (!plugins.length) rows.push(makePlain("Nobody has shared one yet", "Say what you'd like, and an agent can make it for you."));
    } else if (!found.length) {
      says = "Nothing does that yet";
      rows.push(canMake ? makeIt(text, says, "btn btn-sm") : makePlain(says, "Say a bit more, and an agent can make it for you."));
    } else {
      says = found.length === 1 ? "1 plugin" : `${found.length} plugins`;
      if (canMake) rows.push(makeIt(text, "Not quite what you meant?", "btn btn-sm btn-ghost"));
    }
    results.replaceChildren(...rows);
    // Once you've stopped, or it'd be read out on every letter.
    if (!typing) status.textContent = says;
  }

  let pause = 0;
  input.addEventListener("input", () => {
    show(true);
    clearTimeout(pause);
    pause = setTimeout(() => show(false), 700);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") show(false);
  });

  function load() {
    failed = false;
    show(false);
    fetch("/plugins.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((list) => {
        plugins = list.plugins;
        chips.replaceChildren(...pickAsks(plugins).map((ask) => {
          const chip = make("button", "", ask);
          chip.type = "button";
          chip.addEventListener("click", () => {
            input.value = ask;
            show(false);
          });
          return chip;
        }));
        show(false);
      })
      .catch(() => {
        // Only for want of the list: one that's here stays.
        failed = !plugins;
        show(false);
      });
  }
  load();
}
