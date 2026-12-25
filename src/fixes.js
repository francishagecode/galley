// What can be done about a problem with a click: the name that was probably meant,
// what Typst's own hint says to write, an import that's missing.
//
// Names come from the engine, which knows what could be written at a place (see
// `complete` in engine/src/ide.rs); the one nearest to what's there is offered. The
// rest is told from the message. It's worked out when it's asked for, not while typing.

import { h } from "./dom.js";
import { resolvePath, writePath } from "./references.js";
import { FUNCTION_NAMES } from "./typst-complete.js";

/** At most this many are offered. */
const MOST = 4;

const NAME = /^[\p{L}_][\p{L}\p{N}_-]*$/u;
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;

// What things are called elsewhere (LaTeX, Markdown, HTML), and here.
const TEXT_NAMES = {
  bold: "strong",
  textbf: "strong",
  italic: "emph",
  textit: "emph",
  newpage: "pagebreak",
  clearpage: "pagebreak",
  img: "image",
  includegraphics: "image",
  section: "heading",
  underlined: "underline",
  url: "link",
  href: "link",
};
const MATH_NAMES = {
  cdot: "dot",
  cdots: "dots.c",
  ldots: "dots",
  leq: "<=",
  le: "<=",
  geq: ">=",
  ge: ">=",
  neq: "!=",
  ne: "!=",
  infty: "infinity",
  rightarrow: "->",
  leftarrow: "<-",
  Rightarrow: "=>",
  subseteq: "subset.eq",
  supseteq: "supset.eq",
  cup: "union",
  cap: "inter",
  notin: "in.not",
  pm: "plus.minus",
  mathbb: "bb",
  mathcal: "cal",
  mathbf: "bold",
  varepsilon: "epsilon",
  varphi: "phi",
  iint: "integral.double",
  int: "integral",
  langle: "chevron.l",
  rangle: "chevron.r",
};
const ARGUMENTS = {
  color: "fill",
  colour: "fill",
  background: "fill",
  "font-size": "size",
  fontsize: "size",
  "line-height": "leading",
  border: "stroke",
};
const MODIFIERS = { left: "l", right: "r", up: "t", top: "t", down: "b", bottom: "b" };
const UNITS = { px: "pt", p: "pt", f: "fr", m: "mm", c: "cm", i: "in", e: "em", d: "deg" };

/**
 * How many letters have to be added, left out, changed or swapped with the next to get
 * from `a` to `b`; more than `most` is just that.
 */
export function distance(a, b, most = Infinity) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let older = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let least = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (same ? 0 : 1));
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      if (swapped) least = Math.min(least, older[j - 2] + 1);
      row.push(least);
    }
    if (Math.min(...row) > most) return most + 1;
    [older, last] = [last, row];
  }
  return last[b.length];
}

/** Those of `names` that `name` was probably meant to be, the likeliest first. */
export function nearest(name, names) {
  const written = name.toLowerCase();
  const most = written.length < 3 ? 0 : written.length < 5 ? 1 : written.length < 10 ? 2 : 3;
  const found = [...new Set(names)]
    .filter((other) => other !== name)
    .map((other) => {
      const by = distance(written, other.toLowerCase(), most);
      return { other, by: by + (other[0] === name[0] ? 0 : 0.5), far: by > most };
    })
    .filter(({ far }) => !far)
    .sort((a, b) => a.by - b.by);
  // Others that are further away than the nearest are hardly what was meant.
  return found.filter(({ by }) => by < found[0].by + 0.5).map(({ other }) => other);
}

const fileOf = (path) => path.slice(path.lastIndexOf("/") + 1);

/** Those of the paths `written` was probably meant to be: a file with its name first. */
function nearestPaths(written, paths) {
  const own = paths.filter((path) => path !== written);
  const moved = own.filter((path) => fileOf(path) === fileOf(written));
  const names = nearest(fileOf(written), own.map(fileOf));
  return [
    ...new Set([
      ...moved,
      ...nearest(written, own),
      ...names.flatMap((name) => own.filter((path) => fileOf(path) === name)),
    ]),
  ];
}

// Messages about a name, and what kind of thing it's the name of.
const ABOUT = [
  [/^unknown variable: (.+)$/, "variable"],
  [/^unexpected argument: (.+)$/, "argument"],
  [/^label `<(.+)>` does not exist in the document$/, "label"],
  [/^citation key `(.+)` is not present in the bibliography$/, "label"],
  [/^unknown font family: (.+)$/, "font"],
  [/ does not contain (?:field )?`(.+)`$/, "field"],
  [/ does not contain key "(.+)"$/, "field"],
  [/ has no method `(.+)`$/, "field"],
  [/^(unresolved import)$/, "field"],
  [/^(unknown symbol modifier)$/, "modifier"],
  [/^(file not found) /, "path"],
  [/^(package not found) /, "package"],
  [/^(package specification is missing version|version number is missing .+)$/, "package"],
];

/** Where the name is that a problem is about: `{ kind, name, from, to }`, or null. */
export function culpritOf({ message, from, to }, doc) {
  if (to == null || to > doc.length) return null;
  const text = doc.sliceString(from, to);
  for (const [pattern, kind] of ABOUT) {
    const match = pattern.exec(message);
    if (!match) continue;
    let name = match[1];
    let at = 0;
    if (kind === "path" || kind === "package") {
      if (!/^"[^"\n]*"$/.test(text)) return null;
      name = text.slice(1, -1);
      at = 1;
    } else if (kind === "font") {
      at = text.toLowerCase().indexOf(`"${name.toLowerCase()}"`) + 1;
      if (!at) return null;
      name = text.slice(at, at + name.length);
    } else if (kind === "label") {
      const written = [`@${name}`, `<${name}>`, `"${name}"`].map((it) => text.indexOf(it) + 1);
      at = written.find(Boolean);
      if (!at) return null;
    } else {
      if (kind === "modifier" || message === "unresolved import") name = text;
      if (kind === "argument" ? !text.startsWith(name) : !text.endsWith(name)) return null;
      if (kind !== "argument") at = text.length - name.length;
    }
    return { kind, name, from: from + at, to: from + at + name.length };
  }
  return null;
}

/** What `options`, the engine's for the place of a name, have that was probably meant. */
function names({ kind, name }, options) {
  const labels = (...kinds) =>
    options.filter((o) => !kinds.length || kinds.includes(o.kind)).map(({ label }) => label);
  const unquoted = (list) => list.map((label) => label.replace(/^"(.*)"$/, "$1"));
  if (kind === "path") return nearestPaths(name, unquoted(labels("path")));
  if (kind === "font") return nearest(name, unquoted(labels("font")));
  if (kind === "label") return nearest(name, labels("label"));
  if (kind === "argument") {
    const params = labels("param");
    const known = Object.hasOwn(ARGUMENTS, name) && ARGUMENTS[name];
    return params.includes(known) ? [known] : nearest(name, params);
  }
  if (kind === "modifier") {
    const [known] = Object.hasOwn(MODIFIERS, name) ? [name] : nearest(name, Object.keys(MODIFIERS));
    const all = labels("symbol");
    return known && all.includes(MODIFIERS[known]) ? [MODIFIERS[known]] : nearest(name, all);
  }
  if (kind !== "package")
    return nearest(
      name,
      labels().filter((label) => NAME.test(label)),
    );
  // The newest version comes first.
  const versions = new Map();
  for (const label of unquoted(labels("package"))) {
    const [spec] = label.split(":");
    if (!versions.has(spec)) versions.set(spec, label);
  }
  const [spec] = name.split(":");
  if (versions.has(spec)) return [versions.get(spec)];
  return nearest(spec, [...versions.keys()]).map((it) => versions.get(it));
}

const short = (text) => (text.length > 40 ? `${text.slice(0, 39)}…` : text);

/**
 * What can be done about `problem` (`{ message, hints, from, to }`) in the text `doc`,
 * each `{ title, changes }`. `options` are the engine's completions for the end of its
 * culprit, if it has one.
 */
export function fixesFor(problem, doc, { culprit = null, options = [] } = {}) {
  const { message, hints = [], from, to } = problem;
  if (to == null || to > doc.length) return [];
  const text = doc.sliceString(from, to);
  const found = [];
  const change = (at, end, insert, title = `Change to ${short(insert)}`) => {
    const expect = doc.sliceString(at, end);
    if (insert !== expect) found.push({ title, changes: [{ from: at, to: end, insert, expect }] });
  };
  const here = (insert, title) => change(from, to, insert, title);

  if (culprit) {
    const { kind, name } = culprit;
    const inMath = hints.some((hint) => /multiple letters| in math\b/.test(hint));
    const others = inMath ? MATH_NAMES : TEXT_NAMES;
    const known = kind === "variable" && Object.hasOwn(others, name) && others[name];
    let meant = known ? [known] : names(culprit, options);
    // The engine only suggests what fits, and a function may not.
    if (!meant.length && kind === "variable" && !inMath) meant = nearest(name, FUNCTION_NAMES);
    for (const it of meant) change(culprit.from, culprit.to, it);
  }

  // What the message says would do.
  const latest = /^package found, but version .+ does not exist \(latest is ([\d.]+)\)$/.exec(
    message,
  );
  if (latest) here(text.replace(/:[^:"]*"$/, `:${latest[1]}"`), `Use version ${latest[1]}`);
  if (/^"[^"\n]*"$/.test(text) && /^expected .*"/.test(message)) {
    const allowed = [...message.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    for (const it of nearest(text.slice(1, -1), allowed)) here(`"${it}"`);
  }
  const suffix = /^invalid number suffix: `(.+)`$/.exec(message)?.[1];
  if (Object.hasOwn(UNITS, suffix ?? "")) here(text.slice(0, -suffix.length) + UNITS[suffix]);
  const isLength = /^expected .*\blength\b.*, found (?:integer|float)$/.test(message);
  const isSize = message === "unexpected argument" && /\btext\([^()]*$/.test(before(doc, from));
  if ((isLength || isSize) && NUMBER.test(text)) here(`${text}pt`);
  if (/^expected boolean, found none$/.test(message) && /^[^=<>!"]+ = [^=]/.test(text)) {
    here(text.replace(" = ", " == "));
  }
  if (message === "expected function, found alignment") here(`align(${text})`);
  if (message === "can only be used when context is known" && before(doc, from).endsWith("#")) {
    change(from, from, "context ", "Put context before it");
  }

  // And what its hints say.
  for (const hint of hints) {
    const written =
      /(?:try adding spaces .+|in quotes|you can add a hash|by using the `std` module|forward slashes instead): `(.+)`$/;
    const wanted = written.exec(hint)?.[1] ?? /a backslash escape: (\\.)$/.exec(hint)?.[1];
    if (wanted) here(wanted);
    if (hint === "try removing the `#`" && text === "#") here("", "Remove the #");
  }

  // From Markdown: "# Title" and "**bold**".
  const line = doc.lineAt(from);
  const hashes = /^(\s*)(#+)\s+\S/.exec(line.text);
  if (hashes && /^(?:expected expression|the character `#` is not valid in code)$/.test(message)) {
    const at = line.from + hashes[1].length;
    const end = at + hashes[2].length;
    if (from >= at && from <= end) change(at, end, "=".repeat(end - at), "Make it a heading");
  }
  if (/^no text within (?:stars|underscores)$/.test(message) && text.length === 2) {
    const pairs = [...line.text.matchAll(text === "**" ? /\*\*/g : /__/g)];
    const i = pairs.findIndex(({ index }) => line.from + index === from);
    const pair = i < 0 ? [] : pairs.slice(i - (i % 2), i - (i % 2) + 2);
    if (pair.length === 2) {
      const changes = pair.map(({ index }) => {
        const at = line.from + index;
        return { from: at, to: at + 2, insert: text[0], expect: text };
      });
      found.push({ title: text === "**" ? "Make it bold" : "Emphasize it", changes });
    }
  }

  const seen = new Set();
  return found.filter(({ title }) => !seen.has(title) && seen.add(title)).slice(0, MOST);
}

/** What's written right before `at`, on its line. */
const before = (doc, at) => doc.sliceString(doc.lineAt(at).from, at);

const IMPORTS = /\b(?:import|include)\s+"([^"\n]+)"/g;

/**
 * The files that define `name` and can be imported into `file`: not those that need
 * `file` themselves. `texts` has the text of every file of the project by its path.
 */
export function definedIn(name, file, texts) {
  const escaped = name.replace(/[^\p{L}\p{N}_-]/gu, "\\$&");
  const defines = new RegExp(`^#let ${escaped}(?![\\p{L}\\p{N}_-])`, "mu");
  const needs = (start) => {
    const seen = new Set();
    const queue = [start];
    for (const path of queue) {
      if (path === file) return true;
      if (seen.has(path) || !texts.has(path)) continue;
      seen.add(path);
      for (const [, written] of texts.get(path).matchAll(IMPORTS)) {
        if (!written.startsWith("@")) queue.push(resolvePath(written, path));
      }
    }
    return false;
  };
  return [...texts.keys()].filter(
    (path) => path !== file && defines.test(texts.get(path)) && !needs(path),
  );
}

const CLOSES = { "(": ")", "[": "]", "{": "}" };

/**
 * Where what starts at `start`, at the beginning of a line, ends: after the line on which
 * all its brackets, strings, comments and raw text are closed.
 */
function endOfStatement(text, start) {
  const open = [];
  const skipTo = (what, from) => {
    const at = text.indexOf(what, from);
    return at < 0 ? text.length : at + what.length;
  };
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    const isContent = open.at(-1) === "]";
    if (c === "\n") {
      if (!open.length) return i + 1;
    } else if (c === "\\") i++;
    else if (text.startsWith("//", i) && !(isContent && text[i - 1] === ":")) {
      i = text.indexOf("\n", i) - 1;
      if (i < 0) return text.length;
    } else if (text.startsWith("/*", i)) i = skipTo("*/", i + 2) - 1;
    else if (c === "`") {
      const [ticks] = /^`+/.exec(text.slice(i, i + 100));
      i = (ticks.length === 2 ? i + 2 : skipTo(ticks, i + ticks.length)) - 1;
    } else if (c === "$") i = skipTo("$", i + 1) - 1;
    else if (c === '"' && !isContent) {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (CLOSES[c]) open.push(CLOSES[c]);
    else if (c === open.at(-1)) open.pop();
  }
  return text.length;
}

/** Importing `name` from the file `target` into the text `doc` of `file`, for its use at `at`. */
export function importFix(name, target, doc, file, at) {
  const title = `Import it from ${target}`;
  const text = doc.sliceString(0, doc.lineAt(at).to);
  let after = 0;
  // Settings and definitions, with comments and empty lines between, come before the text.
  for (let start = 0; start < text.length; ) {
    const end = endOfStatement(text, start);
    const said = text.slice(start, end).trimEnd();
    if (end > at || !/^(?:#(?:import|set|show|let)\b|\/[/*]|$)/.test(said)) break;
    if (said.startsWith("#import")) {
      after = end;
      const match = /^#import\s+"([^"]+)"(\s*:\s*[^()*/]*[^()*/,\s;])?;?\s*(?:\/\/.*)?$/.exec(said);
      if (match?.[2] && resolvePath(match[1], file) === target) {
        const from = start + said.indexOf(match[2]) + match[2].length;
        return { title, changes: [{ from, to: from, insert: `, ${name}` }] };
      }
    }
    start = end;
  }
  const insert = `#import "${writePath(target, file)}": ${name}\n`;
  return { title, changes: [{ from: after, to: after, insert }] };
}

/**
 * `complete(key, offset)` gives the engine's completions at a place in a file,
 * `caughtUp(ms)` resolves to whether it has the text as it is now, `textOf(key)` to
 * that text (as a CodeMirror `Text`) and `isCurrent(problem)` says whether a problem is
 * still one. `project()` is null, or has the project's `files` and `nameOf(key)`, the
 * path of a file in it, and `texts()` resolves to what's in its Typst files, by path.
 * `apply(key, doc, fix)` makes the changes, unless the text isn't `doc` any more, and
 * resolves to whether it did; `failed()` says that it couldn't be done.
 */
export function createFixer({ complete, caughtUp, textOf, isCurrent, project, apply, failed }) {
  /** What can be done about `problem`, which is in the file `key`; `run()` does it. */
  async function fixesOf(problem, key) {
    if (problem.to == null || !(await caughtUp(5000)) || !isCurrent(problem)) return [];
    const doc = await textOf(key);
    if (!doc || !isCurrent(problem)) return [];
    const culprit = culpritOf(problem, doc);
    const here = project();
    const file = here?.nameOf(key);
    const { kind, name, to } = culprit ?? {};
    let options = [];
    if (kind === "path" && file) {
      const absolute = name.startsWith("/");
      options = here.files
        .filter((path) => path !== file)
        .map((path) => ({ kind, label: writePath(path, file, absolute) }));
    } else if (culprit) {
      options = (await complete(key, to).catch(() => null))?.options ?? [];
    }
    const fixes = fixesFor(problem, doc, { culprit, options });
    if (kind === "variable" && file && NAME.test(name)) {
      const defined = definedIn(name, file, await here.texts());
      const imports = defined.map((path) => importFix(name, path, doc, file, problem.from));
      fixes.unshift(...imports.slice(0, 2));
    }
    if (!isCurrent(problem)) return [];
    return fixes.map((fix) => ({ ...fix, doc, run: () => run(fix, problem, key, doc) }));
  }

  /** Makes the changes of a fix that was worked out for `doc`; resolves to whether it did. */
  async function run(fix, problem, key, doc, again = true) {
    if (await apply(key, doc, fix)) return true;
    // The text is another by now, and the problem may still be in it.
    const now = again && (await fixesOf(problem, key)).find(({ title }) => title === fix.title);
    if (now && (await run(now, problem, key, now.doc, false))) return true;
    if (again) failed();
    return false;
  }

  /** A row of buttons for them, which stays empty if there are none; `shown` is called if there are. */
  function buttons(problem, key, shown = () => {}) {
    const row = h("div", { class: "fixes" });
    fixesOf(problem, key).then((fixes) => {
      if (!fixes.length || !row.isConnected) return;
      row.append(
        ...fixes.map(({ title, run }) =>
          // What's behind the buttons can be clicked too.
          h(
            "button",
            { type: "button", class: "fix", on: { click: (e) => (e.stopPropagation(), run()) } },
            title,
          ),
        ),
      );
      shown();
    });
    return row;
  }

  return { fixesOf, buttons };
}
