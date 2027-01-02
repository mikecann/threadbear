#!/usr/bin/env node
// Writes the Phosphor icons the site uses (regular weight unless it says, MIT, LICENSE-Phosphor) into
// src/icons as plain SVGs, from any @phosphor-icons/react install on this Mac. Only needed when
// adding an icon: the SVGs are committed. `node scripts/icons.mjs <path to @phosphor-icons/react>`
// The agent-*.svg logos (the hero line) are not Phosphor's and not written here: they are LobeHub's
// icons (MIT), copied from the desktop app's desktop/gpui/src/icons.rs (agent-gemini.svg from
// @lobehub/icons-static-svg, as the desktop app has no Gemini logo yet).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pkg = process.argv[2];
if (!pkg) throw new Error("Pass the path to an @phosphor-icons/react folder");
const ICONS = {
  "puzzle-piece": "PuzzlePiece", "device-mobile": "DeviceMobile", "link": "Link", "lightning": "Lightning",
  "key": "Key", "lock": "Lock", "shield-check": "ShieldCheck", "terminal-window": "TerminalWindow",
  "github-logo": "GithubLogo", "bell": "Bell", "database": "Database", "moon-stars": "MoonStars",
  "qr-code": "QrCode", "coins": "Coins", "code": "Code", "cursor-click": "CursorClick", "wrench": "Wrench",
  "user-circle": "UserCircle", "git-fork": "GitFork", "desktop": "Desktop", "copy": "Copy", "check": "Check",
  "columns": "Columns", "books": "Books",
  // The platforms under the hero's copy button, filled (Mike picked filled over outline, 17 Nov).
  // apple-logo.svg isn't made here: Phosphor's filled apple has a flat bottom that looks cut off,
  // so it's Simple Icons' Apple mark (CC0), padded to Phosphor's margins by hand.
  "windows-logo": ["WindowsLogo", "fill"], "linux-logo": ["LinuxLogo", "fill"],
  // The Android badge beside the App Store one in the install section.
  "android-logo": ["AndroidLogo", "fill"],
  // The docs pages' own icons (site/docs-icons.json).
  "chats-circle": "ChatsCircle", "paper-plane-tilt": "PaperPlaneTilt", "archive": "Archive", "push-pin": "PushPin",
  "stack": "Stack", "clock": "Clock", "users-three": "UsersThree", "keyboard": "Keyboard", "flask": "Flask",
  "plugs-connected": "PlugsConnected", "envelope": "Envelope", "warning-circle": "WarningCircle", "hard-drives": "HardDrives",
  "lifebuoy": "Lifebuoy", "compass": "Compass", "book-open": "BookOpen",
  // The docs search box (src/docs-search.js).
  "magnifying-glass": "MagnifyingGlass",
  // What a shared plugin can have on its tile (site/plugin-icons.json).
  "app-window": "AppWindow", "arrow-clockwise": "ArrowClockwise", "book": "Book", "briefcase": "Briefcase", "bug": "Bug", "calendar": "Calendar",
  "camera": "Camera", "chart-bar": "ChartBar", "chart-line": "ChartLine", "chart-pie": "ChartPie", "chat-circle": "ChatCircle", "cloud": "Cloud",
  "cpu": "Cpu", "eye": "Eye", "file-text": "FileText", "film-strip": "FilmStrip", "fire": "Fire", "flag": "Flag", "folder": "Folder",
  "game-controller": "GameController", "gauge": "Gauge", "git-branch": "GitBranch", "git-merge": "GitMerge", "git-pull-request": "GitPullRequest",
  "globe": "Globe", "hammer": "Hammer", "hash": "Hash", "headphones": "Headphones", "heart": "Heart", "house": "House", "image": "Image",
  "leaf": "Leaf", "list": "List", "list-checks": "ListChecks", "map-trifold": "MapTrifold", "money": "Money", "monitor-play": "MonitorPlay",
  "music-note": "MusicNote", "package": "Package", "paint-brush": "PaintBrush", "paw-print": "PawPrint", "pencil": "Pencil", "play": "Play",
  "scales": "Scales", "shopping-cart": "ShoppingCart", "sparkle": "Sparkle", "squares-four": "SquaresFour", "sun": "Sun", "table": "Table",
  "tag": "Tag", "text-aa": "TextAa", "trend-up": "TrendUp", "users": "Users", "video-camera": "VideoCamera", "waveform": "Waveform",
};
for (const [file, entry] of Object.entries(ICONS)) {
  const [name, weight] = Array.isArray(entry) ? entry : [entry, "regular"];
  const src = readFileSync(join(pkg, "dist/defs", `${name}.es.js`), "utf8");
  // Each weight is a list of elements; every one of these icons is plain paths.
  const regular = src.split(`"${weight}"`)[1].split(/\n\s*\],?\n\s*\[/)[0];
  const paths = [...regular.matchAll(/d: "([^"]+)"/g)].map((m) => `<path d="${m[1]}"/>`).join("");
  if (!paths) throw new Error(`No paths for ${name}`);
  writeFileSync(join("src/icons", `${file}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor">${paths}</svg>\n`);
}
console.log(`Wrote ${Object.keys(ICONS).length} icons.`);
