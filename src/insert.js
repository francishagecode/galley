// Putting in what's easier picked from a list than typed: symbols, and packages
// from Typst Universe; and bringing the packages in use up to date.

import { fuzzyScore, quickPick } from "./ui.js";

const IMPORT = /^[ \t]*#import\b/;

/**
 * Where a new `#import` goes in `text`: after the ones it starts with, or else
 * at the start, but below the comments there.
 */
export function importPlace(text) {
  let at = 0;
  let place = 0;
  let depth = 0; // of an import's list that goes on over several lines
  for (const line of text.split("\n")) {
    const next = Math.min(at + line.length + 1, text.length);
    const isImport = depth > 0 || IMPORT.test(line);
    if (isImport) {
      for (const ch of line) depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
      depth = Math.max(0, depth);
    }
    if (isImport || /^\s*\/\//.test(line)) place = next;
    else if (line.trim()) break;
    at = next;
  }
  return place;
}

const PACKAGE = /@preview\/([\p{L}\p{N}_-]+):(\d+\.\d+\.\d+)/gu;

/** The packages `text` names, each `{ name, version, from, to }` with where the version is. */
export function packagesIn(text) {
  return [...text.matchAll(PACKAGE)].map((match) => {
    const [all, name, version] = match;
    const to = match.index + all.length;
    return { name, version, from: to - version.length, to };
  });
}

/** Whether version `a` comes before `b`. */
export function isOlder(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  const at = x.findIndex((part, i) => part !== y[i]);
  return at >= 0 && x[at] < y[at];
}

/**
 * What to change in `texts` (by path) for the newest versions, given as a map
 * by name: `{ changes, packages }`, the changes by path and which packages
 * they're of (`{ name, from, to }` with versions).
 */
export function packageUpdates(texts, newest) {
  const changes = new Map();
  const packages = new Map();
  for (const [path, text] of texts) {
    const edits = packagesIn(text)
      .filter(({ name, version }) => newest.has(name) && isOlder(version, newest.get(name)))
      .map(({ name, version, from, to }) => {
        packages.set(`${name}:${version}`, { name, from: version, to: newest.get(name) });
        return { from, to, insert: newest.get(name), expect: version };
      });
    if (edits.length) changes.set(path, edits);
  }
  return { changes, packages: [...packages.values()] };
}

/**
 * How well a package fits what's typed: by its name first, and then by the words
 * about it, which have to be there as they're typed.
 */
export function packageScore(query, { name, description, keywords }) {
  const byName = fuzzyScore(query, name);
  if (byName >= 0) return 100 + byName;
  const about = `${description} ${keywords}`.toLowerCase();
  const words = query.toLowerCase().split(/\s+/);
  return words.every((word) => about.includes(word)) ? 1 : -1;
}

/** Offers the user's snippets; resolves to one's text. */
export function pickSnippet(snippets) {
  return quickPick({
    placeholder: "Insert a snippet…",
    items: snippets.map(({ name, text }) => ({
      label: name,
      detail: text.trim().split("\n")[0],
      value: text,
    })),
    empty: "No snippet matches",
  });
}

/** Offers the packages (as the main process lists them); resolves to one. */
export function pickPackage(packages, placeholder = "Insert a package from Typst Universe…") {
  return quickPick({
    placeholder,
    items: packages.map((it) => ({ label: it.name, detail: it.description, value: it })),
    score: (query, item) => packageScore(query, item.value),
    empty: "No package matches",
  });
}

/** How well a symbol's name fits: "alpha" is α rather than Α, which is "Alpha". */
export function symbolScore(query, name) {
  const score = fuzzyScore(query, name);
  return score < 0 ? -1 : score + (name === query ? 2 : 0) + (name.startsWith(query) ? 1 : 0);
}

/** Offers symbols (as the engine lists them); resolves to one. */
export function pickSymbol(symbols) {
  return quickPick({
    placeholder: "Insert a symbol…",
    items: symbols.map((it) => ({
      label: `${it.symbol}\u2003${it.name}`,
      detail: it.emoji ? "emoji" : "",
      value: it,
    })),
    score: (query, item) => symbolScore(query, item.value.name),
    empty: "No symbol matches",
  });
}

/** How a symbol is written where the mode (see typst-language.js) is `mode`. */
export function symbolMarkup({ name, symbol, emoji }, mode) {
  if (mode === "math") return emoji ? `emoji.${name}` : name;
  if (mode === "code") return `${emoji ? "emoji" : "sym"}.${name}`;
  if (mode === "markup") return `#${emoji ? "emoji" : "sym"}.${name}`;
  return symbol; // in a string, a comment or raw text
}
