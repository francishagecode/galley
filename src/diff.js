// Showing what changed in a text file: a unified diff with the changed words
// marked, since a line of a Typst document is often a whole paragraph. And
// taking apart files with Git's conflict markers in them.

import { h } from "./dom.js";

/** `patch` (hunks as Git prints them) as `[{ oldStart, newStart, lines }]`. */
export function parsePatch(patch) {
  const hunks = [];
  let hunk = null;
  for (const line of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      hunk = { oldStart: Number(header[1]), newStart: Number(header[2]), lines: [] };
      hunks.push(hunk);
    } else if (hunk && /^[ +-]/.test(line)) {
      hunk.lines.push({ type: line[0], text: line.slice(1).replace(/\r$/, "") });
    }
  }
  return hunks;
}

const MAX_WORDS = 600;

/**
 * The words of two versions of a line, each `{ text, changed }`, or null when
 * they have too little in common for marking words to help.
 */
export function diffWords(a, b) {
  const split = (text) => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
  const [x, y] = [split(a), split(b)];
  if (x.length > MAX_WORDS || y.length > MAX_WORDS) return null;
  // Longest common subsequence, from the ends so it can be walked forwards.
  const width = y.length + 1;
  const table = new Uint16Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i * width + j] =
        x[i] === y[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const [before, after] = [[], []];
  const push = (list, text, changed) => {
    const last = list.at(-1);
    if (last?.changed === changed) last.text += text;
    else list.push({ text, changed });
  };
  let same = 0;
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      if (/\S/.test(x[i])) same += x[i].length;
      push(before, x[i++], false);
      push(after, y[j++], false);
    } else if (
      j >= y.length ||
      (i < x.length && table[(i + 1) * width + j] >= table[i * width + j + 1])
    ) {
      push(before, x[i++], true);
    } else {
      push(after, y[j++], true);
    }
  }
  const letters = Math.max(a.replace(/\s/g, "").length, b.replace(/\s/g, "").length);
  return same >= letters * 0.3 ? { before, after } : null;
}

const words = (parts) => parts.map((part) => (part.changed ? h("mark", {}, part.text) : part.text));

/** Pairs each run of removed lines with the added lines after it, to mark words. */
function markWords(lines) {
  for (let i = 0; i < lines.length; ) {
    if (lines[i].type !== "-") {
      i++;
      continue;
    }
    let removed = i;
    while (lines[removed]?.type === "-") removed++;
    let added = removed;
    while (lines[added]?.type === "+") added++;
    for (let k = 0; i + k < removed && removed + k < added; k++) {
      const marked = diffWords(lines[i + k].text, lines[removed + k].text);
      if (!marked) continue;
      lines[i + k].parts = marked.before;
      lines[removed + k].parts = marked.after;
    }
    i = added;
  }
}

/** A diff as a table: line numbers, then the text. */
export function renderPatch(patch) {
  const body = h("tbody");
  const hunks = parsePatch(patch);
  hunks.forEach((hunk, index) => {
    if (index) body.append(h("tr", { class: "diff-gap" }, h("td", { colSpan: 3 }, "⋯")));
    markWords(hunk.lines);
    let [before, after] = [hunk.oldStart, hunk.newStart];
    for (const { type, text, parts } of hunk.lines) {
      const kind = { "+": "is-added", "-": "is-removed", " ": "" }[type];
      body.append(
        h(
          "tr",
          { class: kind },
          h("td", { class: "diff-number" }, type === "+" ? "" : before++),
          h("td", { class: "diff-number" }, type === "-" ? "" : after++),
          h("td", { class: "diff-text" }, parts ? words(parts) : text),
        ),
      );
    }
  });
  return h("table", { class: "diff" }, body);
}

/**
 * A file with conflict markers, taken apart: text that's settled as strings,
 * and conflicts as `{ ours, theirs }` (texts, each with its line breaks).
 */
export function parseConflicts(text) {
  const parts = [];
  let settled = "";
  let conflict = null;
  let side = null;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (!conflict && /^<{7}( |\r?\n|$)/.test(line)) {
      if (settled) parts.push(settled);
      settled = "";
      conflict = { ours: "", theirs: "" };
      side = "ours";
    } else if (conflict && side === "ours" && /^\|{7}( |\r?\n|$)/.test(line)) {
      side = "base"; // what both started from, with some settings: not shown
    } else if (conflict && side !== "theirs" && /^={7}\r?\n?$/.test(line)) {
      side = "theirs";
    } else if (conflict && side === "theirs" && /^>{7}( |\r?\n|$)/.test(line)) {
      parts.push(conflict);
      conflict = null;
    } else if (!conflict) {
      settled += line;
    } else if (side !== "base") {
      conflict[side] += line;
    }
  }
  if (conflict) return null; // markers that don't match up
  if (settled) parts.push(settled);
  return parts;
}

/** The pairs of equal items in `x` and `y`: a longest common subsequence. */
function matches(x, y) {
  const width = y.length + 1;
  const table = new Uint32Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      const at = i * width + j;
      table[at] =
        x[i] === y[j] ? table[at + width + 1] + 1 : Math.max(table[at + width], table[at + 1]);
    }
  }
  const pairs = [];
  for (let i = 0, j = 0; i < x.length && j < y.length; ) {
    const at = i * width + j;
    if (x[i] === y[j]) pairs.push([i++, j++]);
    else if (table[at + width] >= table[at + 1]) i++;
    else j++;
  }
  return pairs;
}

const MAX_TABLE = 4_000_000;

/** The changes from `a` to `b`, both starting at `at`, by pieces of the first of `splits`. */
function changesBy(a, b, at, [split, ...finer]) {
  if (a === b) return [];
  const whole = [{ from: at, to: at + a.length, insert: b }];
  if (!split) return whole;
  let x = a.match(split) ?? [];
  let y = b.match(split) ?? [];
  // What's the same at both ends doesn't have to be searched.
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) at += x[start++].length;
  let end = 0;
  while (end < Math.min(x.length, y.length) - start && x.at(-1 - end) === y.at(-1 - end)) end++;
  x = x.slice(start, x.length - end);
  y = y.slice(start, y.length - end);
  if (x.length * y.length > MAX_TABLE) {
    return [{ from: at, to: at + x.join("").length, insert: y.join("") }];
  }
  const changes = [];
  let i = 0;
  let j = 0;
  for (const [ni, nj] of [...matches(x, y), [x.length, y.length]]) {
    const before = x.slice(i, ni).join("");
    changes.push(...changesBy(before, y.slice(j, nj).join(""), at, finer));
    at += before.length + (x[ni]?.length ?? 0);
    i = ni + 1;
    j = nj + 1;
  }
  return changes;
}

const LINES = /[^\n]*\n|[^\n]+$/g;
const AROUND = 3; // lines shown before and after a change

/**
 * The changes from `a` to `b` as hunks like Git's, for `renderPatch` ("" without any),
 * and how many lines were `added` and `removed`.
 */
export function textPatch(a, b) {
  const old = a.match(LINES) ?? [];
  const lineAt = new Map([[a.length, old.length]]);
  let at = 0;
  old.forEach((line, i) => {
    lineAt.set(at, i);
    at += line.length;
  });
  const print = (type, lines) => lines.map((line) => `${type}${line.replace(/\n$/, "")}`);
  const hunks = [];
  let [added, removed] = [0, 0];
  let end = 0; // of the last change, as a line of `a`
  let hunk = null;
  const finish = () => hunk?.lines.push(...print(" ", old.slice(end, end + AROUND)));
  for (const change of changesBy(a, b, 0, [LINES])) {
    const [from, to] = [lineAt.get(change.from), lineAt.get(change.to)];
    const fresh = change.insert.match(LINES) ?? [];
    if (!hunk || from - end > 2 * AROUND) {
      finish();
      const start = Math.max(end, from - AROUND);
      hunk = { start, by: added - removed, lines: print(" ", old.slice(start, from)) };
      hunks.push(hunk);
    } else {
      hunk.lines.push(...print(" ", old.slice(end, from)));
    }
    hunk.lines.push(...print("-", old.slice(from, to)), ...print("+", fresh));
    removed += to - from;
    added += fresh.length;
    end = to;
  }
  finish();
  const patch = hunks
    .map(({ start, by, lines }) => `@@ -${start + 1} +${start + by + 1} @@\n${lines.join("\n")}`)
    .join("\n");
  return { patch, added, removed };
}

/**
 * What to change in `a` (`{ from, to, insert }`, in order) for it to be `b`: as
 * little as possible, so that cursors and marks stay with their words.
 */
export const textChanges = (a, b) =>
  changesBy(a, b, 0, [LINES, /[\p{L}\p{N}_]+|\s|[^\p{L}\p{N}_\s]/gu]);
