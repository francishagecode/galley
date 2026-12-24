// Editing commands that know Typst's markup: ones that take back what they did
// when used again, and lists that carry on by themselves. Each takes the
// editor's state and gives a transaction to dispatch, or null when there's
// nothing to do (tested in tests/editing.test.js).

import { EditorSelection } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";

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

/**
 * Enter in a list: starts the next item, or, in an item that's still empty,
 * ends the list (in a nested one, goes back out a level). Null anywhere else.
 */
export function continueList(state) {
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

  if (line.text.slice(indent.length + mark.length).trim() === "") {
    const outer = indent.length ? outerItem(state, line, indent.length) : null;
    const insert = outer ?? "";
    return state.update({
      changes: { from: line.from, to: line.to, insert },
      selection: { anchor: line.from + insert.length },
      userEvent: "input",
      scrollIntoView: true,
    });
  }
  const next = number ? `${Number(number) + 1}.` : mark;
  const insert = `${state.lineBreak}${indent}${next}${space}`;
  // Spaces after the cursor would come after the new item's own.
  const rest = line.text.slice(main.head - line.from);
  const to = main.head + /^\s*/.exec(rest)[0].length;
  return state.update({
    changes: { from: main.head, to, insert },
    selection: { anchor: main.head + insert.length },
    userEvent: "input",
    scrollIntoView: true,
  });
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
