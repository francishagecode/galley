// The sidebar's Find tab: text in all of the project's files, and replacing it.

import { ask } from "./platform.js";
import { h } from "./dom.js";
import { expandReplacement, findMatches, searchPattern } from "./search.js";

const MAX_MATCHES = 5000; // counted, and replaced at once
const MAX_ROWS = 400; // drawn
const MAX_SIZE = 5_000_000; // bytes: larger files are data nobody edits by hand
const MAX_HELD = 50_000_000; // characters of files that aren't open to remember
const AT_ONCE = 50; // files read together

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * `files()` lists the files to look in (`{ path, rel, size }`), and `text(path)` gives
 * one's text as the editor has it, or null when it isn't open. `read(path)`
 * reads one from disk. `open(path, from, to)` shows a match, and
 * `replace(byPath)` makes edits in files. `leave()` goes back to the editor.
 */
export function createSearchPanel(el, { files, text, read, open, replace, leave }) {
  const options = { matchCase: false, wholeWord: false, regex: false };
  // What's on disk of the files that aren't open. The watcher tells of changes.
  const disk = new Map();
  let results = []; // { file, matches } for each file that has any
  let skipped = 0; // files too large to look in
  let run = 0;
  let timer = null;
  let picked = -1;

  const input = h("input", {
    type: "text",
    class: "search-input",
    placeholder: "Find in all files",
    spellcheck: false,
    "aria-label": "Find in all files",
  });
  const toggles = [
    ["matchCase", "Aa", "Match case"],
    ["wholeWord", "W", "Whole words"],
    ["regex", ".*", "Regular expression"],
  ].map(([key, label, tip]) => {
    const button = h(
      "button",
      {
        type: "button",
        class: "search-toggle",
        "aria-label": tip,
        "aria-pressed": "false",
        "data-tip": tip,
        "data-tip-pos": "left",
      },
      label,
    );
    button.addEventListener("click", () => {
      options[key] = !options[key];
      button.setAttribute("aria-pressed", String(options[key]));
      search();
    });
    return button;
  });
  const replacement = h("input", {
    type: "text",
    class: "search-input",
    placeholder: "Replace with",
    spellcheck: false,
    "aria-label": "Replace with",
  });
  const replaceButton = h(
    "button",
    { type: "button", class: "btn-outline sm", on: { click: replaceAll } },
    "Replace all",
  );
  const summary = h("p", { class: "search-summary", role: "status" });
  const list = h("div", { class: "search-results" });
  el.append(
    h("div", { class: "search-field" }, input, ...toggles),
    h("div", { class: "search-field" }, replacement, replaceButton),
    summary,
    list,
  );

  async function textOf(path) {
    const now = text(path);
    if (now !== null) return now;
    if (disk.has(path)) return disk.get(path);
    const found = await read(path).catch(() => "");
    const held = [...disk.values()].reduce((n, it) => n + it.length, 0);
    if (held + found.length < MAX_HELD) disk.set(path, found);
    return found;
  }

  const total = () => results.reduce((n, { matches }) => n + matches.length, 0);

  async function search() {
    clearTimeout(timer);
    const mine = ++run;
    let pattern;
    input.classList.remove("is-invalid");
    try {
      pattern = searchPattern(input.value, options);
    } catch {
      input.classList.add("is-invalid");
      show([], "That isn't a regular expression yet.");
      return;
    }
    if (!pattern) return show([], "");
    const all = files();
    const listed = all.filter(({ path, size = 0 }) => size <= MAX_SIZE || text(path) !== null);
    const found = [];
    let left = MAX_MATCHES;
    for (let i = 0; i < listed.length && left > 0; i += AT_ONCE) {
      const some = listed.slice(i, i + AT_ONCE);
      const texts = await Promise.all(some.map((file) => textOf(file.path)));
      if (mine !== run) return; // something else was typed meanwhile
      some.forEach((file, j) => {
        const matches = left > 0 ? findMatches(texts[j], pattern, left) : [];
        left -= matches.length;
        if (matches.length) found.push({ file, matches });
      });
    }
    skipped = all.length - listed.length;
    show(found);
  }

  function show(found, message) {
    results = found;
    picked = -1;
    const n = total();
    const more = n >= MAX_MATCHES ? " (there may be more)" : "";
    summary.textContent =
      message ??
      (n
        ? `${plural(n, "match", "matches")} in ${plural(found.length, "file")}${more}`
        : "Nothing found") + (skipped ? `, without ${plural(skipped, "very large file")}` : "");
    replaceButton.disabled = n === 0;

    const frag = document.createDocumentFragment();
    let rows = 0;
    for (const { file, matches } of found) {
      if (rows >= MAX_ROWS) break;
      const slash = file.rel.lastIndexOf("/");
      frag.append(
        h(
          "div",
          { class: "search-file", title: file.rel },
          h("span", { class: "search-name" }, file.rel.slice(slash + 1)),
          slash > 0 && h("span", { class: "search-folder" }, file.rel.slice(0, slash)),
          h("span", { class: "search-count" }, String(matches.length)),
        ),
      );
      for (const match of matches) {
        if (rows++ >= MAX_ROWS) break;
        frag.append(
          h(
            "button",
            {
              type: "button",
              class: "search-match",
              title: `Line ${match.line}`,
              on: { click: () => pick(rowsOf().indexOf(document.activeElement), file, match) },
            },
            match.before,
            h("mark", {}, match.text),
            match.after,
          ),
        );
      }
    }
    if (rows >= MAX_ROWS && n > MAX_ROWS) {
      frag.append(h("p", { class: "search-summary" }, `Showing the first ${MAX_ROWS}.`));
    }
    list.replaceChildren(frag);
  }

  const rowsOf = () => [...list.querySelectorAll(".search-match")];

  function pick(index, file, match) {
    picked = index;
    open(file.path, match.from, match.to);
  }

  /** Goes to the match `step` after the one shown last. */
  function step(by) {
    const all = results.flatMap(({ file, matches }) => matches.map((match) => ({ file, match })));
    if (!all.length) return;
    const index = picked < 0 && by < 0 ? all.length - 1 : (picked + by + all.length) % all.length;
    pick(index, all[index].file, all[index].match);
    rowsOf().forEach((row, i) => row.classList.toggle("is-picked", i === index));
    rowsOf()[index]?.scrollIntoView({ block: "nearest" });
  }

  async function replaceAll() {
    disk.clear();
    await search(); // so what's replaced is what's there now
    const n = total();
    if (!n) return;
    const from = summary.textContent.toLowerCase();
    const ok = await ask({
      message: `Replace ${plural(n, "match", "matches")} in ${plural(results.length, "file")}?`,
      detail: replacement.value
        ? `Each becomes “${replacement.value}”. You can undo it in each file.`
        : "Each is taken out. You can undo it in each file.",
      confirm: "Replace All",
      cancel: "Cancel",
    });
    if (!ok || from !== summary.textContent.toLowerCase()) return;
    const byPath = new Map(
      results.map(({ file, matches }) => [
        file.path,
        matches.map(({ from, to, match }) => ({
          from,
          to,
          expect: match[0],
          insert: options.regex ? expandReplacement(match, replacement.value) : replacement.value,
        })),
      ]),
    );
    if (!(await replace(byPath))) return search();
    summary.textContent = `Replaced ${plural(n, "match", "matches")}`;
    list.replaceChildren();
    results = [];
    replaceButton.disabled = true;
  }

  /** Searches again shortly, if it's showing. */
  function refresh() {
    if (el.hidden || !input.value || !el.offsetParent) return;
    clearTimeout(timer);
    timer = setTimeout(search, 400);
  }

  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(search, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
    else if (e.key === "ArrowDown") rowsOf()[0]?.focus();
    else if (e.key === "Escape") leave();
    else return;
    e.preventDefault();
  });
  replacement.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") replaceAll();
    else if (e.key === "Escape") leave();
    else return;
    e.preventDefault();
  });
  list.addEventListener("keydown", (e) => {
    const rows = rowsOf();
    const at = rows.indexOf(document.activeElement);
    if (e.key === "ArrowDown") rows[at + 1]?.focus();
    else if (e.key === "ArrowUp") (rows[at - 1] ?? input).focus();
    else if (e.key === "Escape") leave();
    else return;
    e.preventDefault();
  });
  show([], "");

  return {
    /** Brings it up with `query` (what's selected in the editor, say) to find. */
    focus(query = "") {
      if (query) input.value = query;
      input.focus();
      input.select();
      search();
    },
    refresh,
    /** Files changed on disk. */
    changed(paths) {
      for (const path of paths) disk.delete(path);
      refresh();
    },
    /** Another project is open. */
    clear() {
      disk.clear();
      run++;
      show([], "");
    },
  };
}
