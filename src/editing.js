// Editing commands that know Typst's markup: ones that take back what they did
// when used again, and lists that carry on by themselves. Each takes the
// editor's state and gives a transaction to dispatch, or null when there's
// nothing to do (tested in tests/editing.test.js).

import { EditorSelection } from "@codemirror/state";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import { proseParts } from "./spelling.js";
import { modeForInsert } from "./typst-language.js";

const HEADING = /^(\s*)(=+)(?:\s+|$)/;
const LIST_ITEM = /^(\s*)([-+]|\d+\.)(?:\s+|$)/;

/** The word the cursor is in or beside, without `_`, which is markup here. */
function wordAround(state, pos) {
  const word = state.wordAt(pos);
  if (!word) return null;
  const text = state.sliceDoc(word.from, word.to);
  const from = word.from + /^_*/.exec(text)[0].length;
  const to = word.to - /_*$/.exec(text)[0].length;
  return from < to && pos >= from && pos <= to ? { from, to } : null;
}

/**
 * Puts `prefix` and `suffix` around each selection, or takes them away when
 * they're there already. With nothing selected, that's the word at the cursor.
 */
export function toggleWrap(state, prefix, suffix) {
  const spec = state.changeByRange((range) => {
    const { from, to } = range.empty ? (wordAround(state, range.head) ?? range) : range;
    const text = state.sliceDoc(from, to);
    const before = state.sliceDoc(Math.max(0, from - prefix.length), from);
    const after = state.sliceDoc(to, to + suffix.length);

    // `anchor` and `head` go where the text they were in goes.
    const move = (by) =>
      EditorSelection.range(
        Math.max(from - prefix.length, range.anchor + by),
        Math.max(from - prefix.length, range.head + by),
      );
    if (before === prefix && after === suffix) {
      return {
        changes: [
          { from: from - prefix.length, to: from },
          { from: to, to: to + suffix.length },
        ],
        range: move(-prefix.length),
      };
    }
    const wrapped =
      text.length >= prefix.length + suffix.length &&
      text.startsWith(prefix) &&
      text.endsWith(suffix);
    if (wrapped) {
      return {
        changes: [
          { from, to: from + prefix.length },
          { from: to - suffix.length, to },
        ],
        range: EditorSelection.range(from, to - prefix.length - suffix.length),
      };
    }
    return {
      changes: [
        { from, insert: prefix },
        { from: to, insert: suffix },
      ],
      range: move(prefix.length),
    };
  });
  return state.update(spec, { userEvent: "input.format", scrollIntoView: true });
}

/** The lines the selections touch, blank ones only if there's nothing else. */
function selectedLines(state) {
  const lines = new Map();
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++) {
      lines.set(n, state.doc.line(n));
    }
  }
  const all = [...lines.values()];
  const filled = all.filter((line) => line.text.trim());
  return filled.length ? filled : all;
}

/** Changes the start of the selected lines, keeping the cursor on its text. */
function changeLineStarts(state, change) {
  const changes = state.changes(selectedLines(state).map(change).filter(Boolean));
  return changes.empty
    ? null
    : state.update({
        changes,
        selection: state.selection.map(changes, 1),
        userEvent: "input.format",
        scrollIntoView: true,
      });
}

/** Makes the selected lines headings of `level`, or plain text if they all are. */
export function toggleHeading(state, level) {
  const marks = "=".repeat(level);
  const undo = selectedLines(state).every((line) => HEADING.exec(line.text)?.[2] === marks);
  return changeLineStarts(state, (line) => {
    const heading = HEADING.exec(line.text);
    const indent = /^\s*/.exec(line.text)[0].length;
    const from = line.from + indent;
    const to = heading ? line.from + heading[0].length : from;
    return { from, to, insert: undo ? "" : `${marks} ` };
  });
}

/** Makes the selected lines list items with `marker` ("-" or "+"), or not if they all are. */
export function toggleList(state, marker) {
  const undo = selectedLines(state).every((line) => LIST_ITEM.exec(line.text)?.[2] === marker);
  return changeLineStarts(state, (line) => {
    const item = LIST_ITEM.exec(line.text);
    const from = line.from + /^\s*/.exec(line.text)[0].length;
    const to = item ? line.from + item[0].length : from;
    return { from, to, insert: undo ? "" : `${marker} ` };
  });
}

/** The list item that a lone cursor is in the line of, behind its marker, or null. */
function itemHere(state) {
  const { main } = state.selection;
  if (!main.empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(main.head);
  const item = /^(\s*)([-+]|(\d+)\.|\/)(\s+)/.exec(`${line.text} `);
  if (!item) return null;
  const [whole, indent, mark, number, space] = item;
  if (main.head < line.from + Math.min(whole.length, line.length)) return null;
  // The same characters in code, or in a raw block, are no list.
  const node = syntaxTree(state).resolveInner(line.from + indent.length, 1);
  if (node.name !== "listMark") return null;
  const isEmpty = line.text.slice(indent.length + mark.length).trim() === "";
  return { line, indent, mark, number: number && Number(number), space, isEmpty };
}

/** Makes an empty item one of the list around it, or an empty line. */
function endItem(state, { line, indent }) {
  const insert = (indent.length && outerItem(state, line, indent.length)) || "";
  return state.update({
    changes: { from: line.from, to: line.to, insert },
    selection: { anchor: line.from + insert.length },
    userEvent: "input",
    scrollIntoView: true,
  });
}

/** One more for each of the numbered items after `line` that count on from its number. */
function countOn(state, { line, indent, number }) {
  const changes = [];
  for (let n = line.number + 1, next = number + 1; n <= state.doc.lines; n++) {
    const { from, text } = state.doc.line(n);
    const depth = /^\s*/.exec(text)[0].length;
    if (depth === text.length || depth > indent.length) continue; // it's in the item before
    const digits = /^(\d+)\.(?:\s|$)/.exec(text.slice(depth))?.[1];
    if (depth < indent.length || Number(digits) !== next) break;
    next++;
    const at = from + depth;
    changes.push({ from: at, to: at + digits.length, insert: String(next) });
  }
  return changes;
}

/**
 * Enter in a list: the next item, with the ones after it counting on, or the end of
 * the list in an empty one. Null anywhere else.
 */
export function continueList(state) {
  const item = itemHere(state);
  if (!item) return null;
  if (item.isEmpty) return endItem(state, item);
  const { line, indent, mark, number, space } = item;
  const { head } = state.selection.main;
  const next = number === undefined ? mark : `${number + 1}.`;
  const insert = `${state.lineBreak}${indent}${next}${space}`;
  // Spaces after the cursor would come after the new item's own.
  const rest = line.text.slice(head - line.from);
  const to = head + /^\s*/.exec(rest)[0].length;
  return state.update({
    changes: [{ from: head, to, insert }, ...(number === undefined ? [] : countOn(state, item))],
    selection: { anchor: head + insert.length },
    userEvent: "input",
    scrollIntoView: true,
  });
}

/** Backspace in an item with nothing in it yet ends it, as Enter does. */
export function leaveItem(state) {
  const item = itemHere(state);
  const { head } = state.selection.main;
  if (!item?.isEmpty || !/\s/.test(state.sliceDoc(head - 1, head))) return null;
  return endItem(state, item);
}

/** The start of a new item one level out from `line`, or null at the outermost. */
function outerItem(state, line, indent) {
  for (let n = line.number - 1; n >= 1; n--) {
    const { text } = state.doc.line(n);
    if (!text.trim()) continue;
    const item = /^(\s*)([-+]|(\d+)\.|\/)\s/.exec(text);
    if (!item) {
      if (/^\S/.test(text)) return null;
      continue;
    }
    if (item[1].length >= indent) continue;
    return `${item[1]}${item[3] ? `${Number(item[3]) + 1}.` : item[2]} `;
  }
  return null;
}

/** The lines of each selection as `{ from, to, lines }`; those that touch are one. */
function lineBlocks(state) {
  const blocks = [];
  for (const { from, to } of state.selection.ranges) {
    const first = state.doc.lineAt(from);
    let last = state.doc.lineAt(to);
    // One that ends at the start of a line doesn't have anything of that.
    if (last.from === to && last.number > first.number) last = state.doc.line(last.number - 1);
    const block = blocks.at(-1);
    if (block && first.from <= block.to) block.to = Math.max(block.to, last.to);
    else blocks.push({ from: first.from, to: last.to });
  }
  return blocks.map(({ from, to }) => {
    const lines = state.sliceDoc(from, to).split(state.lineBreak);
    return { from, to, lines };
  });
}

/** Makes one line of the selected ones, or of the cursor's and the next. */
export function joinLines(state) {
  const changes = [];
  for (const { from, to, lines } of lineBlocks(state)) {
    if (from < changes.at(-1)?.to) continue; // with another cursor on the line before
    const next = lines.length === 1 && to < state.doc.length && state.doc.lineAt(to + 1);
    // From the end of what's in one line to the start of what's in the next that
    // has anything, but not into the first line or out of the last.
    let at = from;
    let end = null;
    const all = next ? [...lines, next.text] : lines;
    all.forEach((text, i) => {
      const inner = text.trim();
      const start = at + text.length - text.trimStart().length;
      if (i && (inner || i === all.length - 1)) {
        const insert = inner && end !== null ? " " : "";
        changes.push({ from: end ?? from, to: inner ? start : at + text.length, insert });
      }
      if (inner) end = start + inner.length;
      at += text.length + 1;
    });
  }
  if (!changes.length) return null;
  return state.update({ changes, scrollIntoView: true, userEvent: "input" });
}

/** Sorts the selected lines the way people do: 2 before 10, "ä" beside "a". */
export function sortLines(state) {
  const { compare } = new Intl.Collator(undefined, { numeric: true });
  const changes = [];
  for (const { from, to, lines } of lineBlocks(state)) {
    const sorted = lines.toSorted(compare);
    // Again, and they go the other way.
    if (sorted.every((line, i) => line === lines[i])) sorted.reverse();
    const insert = sorted.join(state.lineBreak);
    if (insert !== state.sliceDoc(from, to)) changes.push({ from, to, insert });
  }
  if (!changes.length) return null;
  const set = state.changes(changes);
  const ranges = lineBlocks(state).map(({ from, to }) =>
    EditorSelection.range(set.mapPos(from, -1), set.mapPos(to, 1)),
  );
  return state.update({
    changes: set,
    selection: EditorSelection.create(ranges),
    userEvent: "input",
  });
}

/**
 * Takes the spaces off the ends of lines, except in raw text and strings and right before
 * the cursor, where there's more to come, and ends the last line.
 */
export function tidyEnds(state) {
  const { doc } = state;
  const tree = ensureSyntaxTree(state, doc.length, 2000);
  const isText = (pos) => {
    const { name } = tree.resolveInner(pos, -1);
    return name === "string" || name.startsWith("raw");
  };
  const changes = [];
  const cursors = state.selection.ranges.map(({ head }) => head);
  let at = 0;
  for (const line of doc.iterLines()) {
    const end = at + line.trimEnd().length;
    const to = at + line.length;
    if (end < to && !(tree && isText(to))) {
      const from = Math.max(end, ...cursors.filter((head) => head <= to));
      if (from < to) changes.push({ from, to });
    }
    at += line.length + 1;
  }
  const last = doc.line(doc.lines).text;
  if (last.trimEnd()) changes.push({ from: doc.length, insert: state.lineBreak });
  return changes.length ? state.update({ changes, userEvent: "format" }) : null;
}

const CASES = {
  upper: (text) => text.toLocaleUpperCase(),
  lower: (text) => text.toLocaleLowerCase(),
  title: (text) =>
    text.replace(/(?<![\p{L}\p{N}'’])\p{L}/gu, (letter) => letter.toLocaleUpperCase()),
};

/**
 * Writes the selection, or the word at the cursor, in "upper", "lower" or "title" case.
 * Of what's selected only the prose changes, as code would no longer work, unless it's
 * all part of one thing, such as a string.
 */
export function changeCase(state, to) {
  const { ranges } = state.selection;
  const last = Math.max(...ranges.map((range) => range.to));
  const tree = ensureSyntaxTree(state, Math.min(last + 1, state.doc.length), 2000);
  if (!tree) return null;
  const parts = ranges.flatMap((range) => {
    const at = range.empty ? wordAround(state, range.head) : range;
    if (!at) return [];
    const within = tree.resolveInner(at.from, 1);
    const isOne = !within.type.isTop && within.to >= at.to;
    return isOne ? [[at.from, at.to]] : proseParts(state, at.from, at.to, tree);
  });
  const changes = [];
  for (const [start, end] of parts.sort(([a], [b]) => a - b)) {
    const from = Math.max(start, changes.at(-1)?.to ?? 0); // two cursors can be in a word
    if (from >= end) continue;
    // With the letter before it, which says whether a word starts here.
    const before = state.sliceDoc(Math.max(0, from - 1), from);
    const insert = CASES[to](before + state.sliceDoc(from, end)).slice(CASES[to](before).length);
    changes.push({ from, to: end, insert });
  }
  if (!changes.some(({ from, to, insert }) => insert !== state.sliceDoc(from, to))) return null;
  const set = state.changes(changes);
  // Where a place in the text is afterwards: as far into the word as it was.
  const moved = (pos) => {
    const part = changes.find(({ from, to }) => from <= pos && pos <= to);
    if (!part) return set.mapPos(pos, 1);
    const { insert } = part;
    const into = pos === part.to ? insert.length : Math.min(pos - part.from, insert.length);
    return set.mapPos(part.from, -1) + into;
  };
  const after = ranges.map(({ anchor, head }) => EditorSelection.range(moved(anchor), moved(head)));
  const selection = EditorSelection.create(after, state.selection.mainIndex);
  return state.update({ changes: set, selection, userEvent: "input" });
}

/** Whether the cursor is between the two signs of an equation that's still empty. */
function inEmptyEquation(state) {
  const { empty, head } = state.selection.main;
  if (!empty || state.selection.ranges.length > 1 || head === 0) return false;
  return state.sliceDoc(head - 1, head + 1) === "$$" && modeForInsert(state, head) === "math";
}

/** Space in "$|$": one on the other side too, which makes it an equation of its own. */
export function spaceEquation(state) {
  if (!inEmptyEquation(state)) return null;
  const { head } = state.selection.main;
  const selection = { anchor: head + 1 };
  return state.update({
    changes: { from: head, insert: "  " },
    selection,
    userEvent: "input.type",
  });
}

/** Backspace in "$ | $" takes both spaces. */
export function unspaceEquation(state) {
  const { empty, head } = state.selection.main;
  const around = state.sliceDoc(Math.max(0, head - 2), head + 2);
  if (!empty || state.selection.ranges.length > 1 || around !== "$  $") return null;
  if (modeForInsert(state, head) !== "math") return null;
  return state.update({ changes: { from: head - 1, to: head + 1 }, userEvent: "delete.backward" });
}

/**
 * Enter in "$|$" puts the equation on lines of its own, and after "```typ" it
 * closes the block that this opens. Null anywhere else.
 */
export function openBlock(state) {
  const { head, empty } = state.selection.main;
  if (!empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(head);
  const indent = /^\s*/.exec(line.text)[0];
  const open = (inner, after) =>
    state.update({
      changes: { from: head, insert: `\n${inner}\n${indent}${after}` },
      selection: { anchor: head + 1 + inner.length },
      scrollIntoView: true,
      userEvent: "input",
    });
  if (inEmptyEquation(state)) return open(indent + state.facet(indentUnit), "");
  const fence = /^\s*(`{3,})[\w+#-]*$/.exec(line.text)?.[1];
  if (!fence || head !== line.to || modeForInsert(state, line.from) === "raw") return null;
  // The blocks after this one have two each. With one too many, it's closed.
  const after = state.doc.sliceString(line.to).match(/^\s*`{3,}/gm)?.length ?? 0;
  return after % 2 ? null : open(indent, fence);
}
