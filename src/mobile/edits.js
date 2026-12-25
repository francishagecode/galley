// Edits made with one tap on a phone: whole blocks and sections move, headings
// and lists change level, lists carry on by themselves. Each takes the editor's
// state and gives a transaction to dispatch, or null when there's nothing to do.
import { EditorSelection } from "@codemirror/state";
import { contextAt } from "./context.js";

const HEADING = /^(=+)(\s+)/;
const LIST = /^(\s*)([-+]|\d+\.|\/)(\s+)/;
const FENCE = /^\s*```/;

/* ----- Blocks ----- */

/**
 * The block around line `number`: lines up to a blank one, with what's inside
 * brackets and raw blocks kept together. Null on a blank line. `{ first, last }`
 * are line numbers.
 */
export function blockAt(doc, number) {
  const blocks = blocksOf(doc);
  return blocks.find((b) => b.first <= number && number <= b.last) ?? null;
}

/** Every block of the document, in order. */
export function blocksOf(doc) {
  const blocks = [];
  let first = 0;
  let depth = 0;
  let raw = false;
  let number = 0;
  for (const text of doc.iterLines()) {
    number++;
    const blank = !text.trim();
    if (blank && !raw && depth <= 0) {
      if (first) blocks.push({ first, last: number - 1 });
      first = depth = 0;
      continue;
    }
    // A heading is a block of its own, however the text around it is spaced.
    if (!raw && depth <= 0 && HEADING.test(text)) {
      if (first) blocks.push({ first, last: number - 1 });
      blocks.push({ first: number, last: number });
      first = depth = 0;
      continue;
    }
    if (!first) first = number;
    if (FENCE.test(text)) {
      const closesHere = text.trim().length > 3 && /```\s*$/.test(text.trim().slice(3));
      if (!closesHere) raw = !raw;
    } else if (!raw) depth += bracketDepth(text);
  }
  if (first) blocks.push({ first, last: number });
  return blocks;
}

/** How many more brackets a line opens than it closes, leaving out strings and comments. */
function bracketDepth(text) {
  const plain = text
    .replace(/\\./g, "")
    .replace(/"[^"]*"/g, "")
    .replace(/(^|[^:])\/\/.*$/, "$1");
  let depth = 0;
  for (const ch of plain) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
  }
  return depth;
}

/** Swaps the lines `a` and the lines after them, `b`, keeping what's between. */
function swap(state, a, b, moved) {
  const { doc } = state;
  const text = (r) => doc.sliceString(doc.line(r.first).from, doc.line(r.last).to);
  const from = doc.line(a.first).from;
  const to = doc.line(b.last).to;
  const between = doc.sliceString(doc.line(a.last).to, doc.line(b.first).from);
  const insert = text(b) + between + text(a);
  const start = moved === a ? from + insert.length - text(a).length : from;
  const movedFrom = doc.line(moved.first).from;
  const { anchor, head } = state.selection.main;
  const keep = (pos) => start + Math.max(0, Math.min(text(moved).length, pos - movedFrom));
  return {
    changes: { from, to, insert },
    selection: { anchor: keep(anchor), head: keep(head) },
    scrollIntoView: true,
    userEvent: "move.line",
  };
}

/** The list item at a line, with the items under it; null if it isn't one. */
function itemAt(doc, number) {
  const match = LIST.exec(doc.line(number).text);
  if (!match) return null;
  const indent = match[1].length;
  let last = number;
  while (last < doc.lines) {
    const next = doc.line(last + 1).text;
    if (!next.trim() || /^\s*/.exec(next)[0].length <= indent) break;
    last++;
  }
  return { first: number, last, indent };
}

/** Moves the block with the cursor (in a list, the item) up (-1) or down (1). */
export function moveBlock(state, direction) {
  const { doc } = state;
  const number = doc.lineAt(state.selection.main.head).number;
  const item = itemAt(doc, number);
  if (item) {
    // Past the next item of the same level, with everything under it.
    if (direction > 0 && item.last < doc.lines) {
      const next = itemAt(doc, item.last + 1);
      if (next?.indent === item.indent) return swap(state, item, next, item);
    } else if (direction < 0) {
      for (let n = item.first - 1; n >= 1; n--) {
        const other = itemAt(doc, n);
        const text = doc.line(n).text;
        if (!text.trim() || (other && other.indent < item.indent)) break;
        if (other?.indent === item.indent) return swap(state, other, item, item);
      }
    }
  }
  const blocks = blocksOf(doc);
  const index = blocks.findIndex((b) => b.first <= number && number <= b.last);
  const block = blocks[index];
  const other = blocks[index + direction];
  if (!block || !other) return null;
  return direction < 0 ? swap(state, other, block, block) : swap(state, block, other, block);
}

/** A second copy of the block under it, with the cursor in the copy. */
export function duplicateBlock(state) {
  const { doc } = state;
  const { head } = state.selection.main;
  const number = doc.lineAt(head).number;
  const range = itemAt(doc, number) ?? blockAt(doc, number);
  if (!range) return null;
  const from = doc.line(range.first).from;
  const { to } = doc.line(range.last);
  const gap = range.indent === undefined ? "\n\n" : "\n";
  const text = gap + doc.sliceString(from, to);
  return {
    changes: { from: to, insert: text },
    selection: { anchor: to + gap.length + head - from },
    scrollIntoView: true,
    userEvent: "input.copyline",
  };
}

/** Takes the block (in a list, the item) out, and the blank line it leaves. */
export function deleteBlock(state) {
  const { doc } = state;
  const number = doc.lineAt(state.selection.main.head).number;
  const range = itemAt(doc, number) ?? blockAt(doc, number);
  if (!range) return deleteLine(state, number);
  let { from } = doc.line(range.first);
  let { to } = doc.line(range.last);
  let { first, last } = range;
  if (range.indent === undefined) {
    while (last < doc.lines && !doc.line(last + 1).text.trim()) last++;
    to = last < doc.lines ? doc.line(last + 1).from : doc.length;
    if (last === doc.lines) while (first > 1 && !doc.line(first - 1).text.trim()) first--;
    if (last === doc.lines && first > 1) from = doc.line(first - 1).to;
  } else if (last < doc.lines) to = doc.line(last + 1).from;
  else if (first > 1) from = doc.line(first - 1).to;
  return {
    changes: { from, to },
    selection: { anchor: from },
    scrollIntoView: true,
    userEvent: "delete.line",
  };
}

function deleteLine(state, number) {
  const line = state.doc.line(number);
  if (!line.length && state.doc.lines === 1) return null;
  const last = number === state.doc.lines;
  const from = last ? Math.max(0, line.from - 1) : line.from;
  return {
    changes: { from, to: last ? line.to : line.to + 1 },
    selection: { anchor: from },
    userEvent: "delete.line",
  };
}

/** The block's text as `{ from, to }`, or null on a blank line. */
export function blockRange(state) {
  const { doc } = state;
  const block = blockAt(doc, doc.lineAt(state.selection.main.head).number);
  return block && { from: doc.line(block.first).from, to: doc.line(block.last).to };
}

/* ----- Headings and lists ----- */

/** The lines the selection touches; without a selection, the cursor's. */
function selectedLines({ doc, selection }) {
  const { from, to } = selection.main;
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(to).number;
  return Array.from({ length: last - first + 1 }, (_, i) => doc.line(first + i));
}

/** Makes `from` to `to` changes to lines, moving the cursor along with its text. */
function changeLines(state, changes, userEvent = "input") {
  if (!changes.length) return null;
  const set = state.changes(changes);
  return { changes: set, selection: state.selection.map(set, 1), scrollIntoView: true, userEvent };
}

/** Makes the line a heading of `level`, or plain text again (0). */
export function setHeading(state, level) {
  const line = state.doc.lineAt(state.selection.main.head);
  const old = (HEADING.exec(line.text) ?? /^=+$/.exec(line.text) ?? LIST.exec(line.text))?.[0];
  const insert = level ? `${"=".repeat(level)} ` : "";
  if ((old ?? "") === insert) return null;
  return changeLines(state, [{ from: line.from, to: line.from + (old?.length ?? 0), insert }]);
}

/** Text → heading → a level lower → … → text. */
export function cycleHeading(state) {
  const line = state.doc.lineAt(state.selection.main.head);
  const level = /^(=+)(\s|$)/.exec(line.text)?.[1].length ?? 0;
  return setHeading(state, level >= 3 ? 0 : level + 1);
}

/** Makes the lines items of a list with `marker` ("-", "+" or "/"); again takes it off. */
export function toggleList(state, marker) {
  const lines = selectedLines(state).filter((line, _, all) => line.length || all.length === 1);
  const on = lines.every((line) => LIST.exec(line.text)?.[2] === marker);
  const changes = lines.map((line) => {
    const [, indent, , space] = LIST.exec(line.text) ?? [];
    const lead = indent ?? /^\s*/.exec(line.text)[0];
    const old = LIST.exec(line.text) ?? HEADING.exec(line.text);
    return {
      from: line.from + lead.length,
      to: line.from + (old ? old[0].length : lead.length),
      insert: on ? "" : marker + (space ?? " "),
    };
  });
  return changeLines(state, changes);
}

/** Moves the lines (with a list item, what's under it) in (1) or out (-1) a level. */
export function indentLines(state, direction) {
  const { doc } = state;
  const lines = selectedLines(state);
  if (lines.length === 1) {
    const item = itemAt(doc, lines[0].number);
    for (let n = item?.first + 1; n <= item?.last; n++) lines.push(doc.line(n));
    if (direction > 0 && item && !canIndent(doc, item)) return null;
  }
  const unit = " ".repeat(state.tabSize);
  const changes = [];
  for (const line of lines) {
    if (!line.length && lines.length > 1) continue;
    if (direction > 0) changes.push({ from: line.from, insert: unit });
    else {
      const have = /^[ \t]*/.exec(line.text)[0].slice(0, unit.length).length;
      if (have) changes.push({ from: line.from, to: line.from + have });
    }
  }
  return changeLines(state, changes, "input.indent");
}

/** An item goes in under the one before it, so there has to be one. */
function canIndent(doc, item) {
  for (let n = item.first - 1; n >= 1; n--) {
    const text = doc.line(n).text;
    if (!text.trim()) return false;
    const indent = LIST.exec(text)?.[1].length;
    if (indent !== undefined && indent <= item.indent) return true;
  }
  return false;
}

/**
 * What Enter does in a list: a new item of the same kind, or, in an empty one,
 * out a level and in the end out of the list. Null for a plain line break.
 */
export function continueList(state) {
  const { main } = state.selection;
  if (!main.empty) return null;
  const line = state.doc.lineAt(main.head);
  const match = LIST.exec(line.text) ?? /^(\s*)([-+]|\d+\.|\/)$/.exec(line.text);
  if (!match || main.head < line.from + match[0].length) return null;
  if (contextAt(state).mode !== "prose") return null;
  const [marks, indent, marker] = match;
  if (!line.text.slice(marks.length).trim()) {
    if (indent) return indentLines(state, -1);
    // What comes after a list is a paragraph of its own.
    const insert = line.number > 1 && state.doc.line(line.number - 1).text.trim() ? "\n" : "";
    return {
      changes: { from: line.from, to: line.to, insert },
      selection: { anchor: line.from + insert.length },
      scrollIntoView: true,
      userEvent: "delete",
    };
  }
  const next = /\d/.test(marker) ? `${parseInt(marker, 10) + 1}.` : marker;
  const insert = `\n${indent}${next} `;
  return {
    changes: { from: main.head, insert },
    selection: { anchor: main.head + insert.length },
    scrollIntoView: true,
    userEvent: "input",
  };
}

/* ----- Around and inside the text ----- */

/** The word around the cursor, when nothing is selected. */
function wordAround(state) {
  const { main } = state.selection;
  if (!main.empty) return main;
  return state.wordAt(main.head) ?? main;
}

/**
 * Puts `before` and `after` around the selection, or the word with the cursor;
 * when they're there already, takes them away. With no word, the cursor goes
 * between them. For marks like `*`, whose two halves are the same, a cursor at the
 * end of what they enclose steps past the closing one.
 */
export function toggleWrap(state, before, after = before) {
  const { main } = state.selection;
  const { doc } = state;
  if (main.empty && before === after) {
    const line = doc.lineAt(main.head);
    const behind = line.text.slice(0, main.head - line.from);
    const ahead = doc.sliceString(main.head, main.head + after.length);
    const open = behind.split(before).length % 2 === 0;
    if (ahead === after && open && !behind.endsWith(before)) {
      return { selection: { anchor: main.head + after.length }, userEvent: "select" };
    }
    if (ahead === after && behind.endsWith(before)) {
      return {
        changes: { from: main.head - before.length, to: main.head + after.length },
        selection: { anchor: main.head - before.length },
        userEvent: "delete",
      };
    }
  }
  const { from, to } = wordAround(state);
  const outside =
    doc.sliceString(from - before.length, from) === before &&
    doc.sliceString(to, to + after.length) === after;
  const shift = outside ? -before.length : before.length;
  const move = (pos) => Math.max(0, pos + shift);
  return {
    changes: outside
      ? [
          { from: from - before.length, to: from },
          { from: to, to: to + after.length },
        ]
      : [
          { from, insert: before },
          { from: to, insert: after },
        ],
    selection: EditorSelection.range(move(main.anchor), move(main.head)),
    scrollIntoView: true,
    userEvent: outside ? "delete" : "input",
  };
}

/** Types `text` over the selection; `|` in it is where the cursor goes. */
export function typeText(state, text) {
  const { main } = state.selection;
  const cursor = text.indexOf("|");
  const selected = state.sliceDoc(main.from, main.to);
  const plain = cursor < 0 ? text : text.slice(0, cursor) + selected + text.slice(cursor + 1);
  const at = cursor < 0 ? plain.length : cursor + (selected ? selected.length : 0);
  return {
    changes: { from: main.from, to: main.to, insert: plain },
    selection: { anchor: main.from + at },
    scrollIntoView: true,
    userEvent: "input.type",
  };
}

/**
 * Puts `text` in as a block of its own: on the cursor's line if it's blank, and
 * otherwise after the block it's in, with blank lines around. `|` in it is where
 * the cursor goes, and `|…|` what's selected.
 */
export function insertBlock(state, text, pos = state.selection.main.head) {
  const { doc } = state;
  const line = doc.lineAt(Math.min(pos, doc.length));
  const marks = [text.indexOf("|"), text.lastIndexOf("|")];
  const plain = marks[0] < 0 ? text : text.replace(/\|/g, "");
  const [anchor, head] =
    marks[0] < 0
      ? [plain.length, plain.length]
      : [marks[0], marks[1] > marks[0] ? marks[1] - 1 : marks[0]];
  const blank = !line.text.trim();
  const block = blank ? null : blockAt(doc, line.number);
  const last = block ? doc.line(block.last) : line;
  const from = blank ? line.from : last.to;
  const to = blank ? line.to : last.to;
  const hasText = (n) => n >= 1 && n <= doc.lines && doc.line(n).text.trim() !== "";
  const lead = blank ? (hasText(line.number - 1) ? "\n" : "") : "\n\n";
  const tail = hasText(last.number + 1) ? "\n" : last.number === doc.lines ? "\n" : "";
  return {
    changes: { from, to, insert: lead + plain + tail },
    selection: { anchor: from + lead.length + anchor, head: from + lead.length + head },
    scrollIntoView: true,
    userEvent: "input.paste",
  };
}

/** Selects more each time: the word, the sentence, the block, everything. */
export function expandSelection(state) {
  const { main } = state.selection;
  const { doc } = state;
  const wider = (range) =>
    range && range.from <= main.from && range.to >= main.to && range.to - range.from > main.to - main.from; // prettier-ignore
  const word = main.empty ? state.wordAt(main.head) : null;
  const candidates = [word, sentenceAt(state), blockRange(state), { from: 0, to: doc.length }];
  const next = candidates.find(wider);
  return next ? { selection: { anchor: next.from, head: next.to }, userEvent: "select" } : null;
}

function sentenceAt(state) {
  const { main } = state.selection;
  const block = blockRange(state);
  if (!block) return null;
  const text = state.sliceDoc(block.from, block.to);
  const at = main.from - block.from;
  const ends = [...text.matchAll(/[.!?…]["'”’)\]]*(?=\s)/g)].map((m) => m.index + m[0].length);
  const start = Math.max(0, ...ends.filter((end) => end <= at));
  const end = Math.min(text.length, ...ends.filter((e) => e >= main.to - block.from && e > start));
  const lead = /^[\s=+-]*/.exec(text.slice(start, end))[0].length;
  return { from: block.from + start + lead, to: block.from + end };
}

/** Cycles the case of the selection or word: lower, Title, UPPER. */
export function cycleCase(state) {
  const { from, to } = wordAround(state);
  const text = state.sliceDoc(from, to);
  if (!text.trim()) return null;
  const title = text.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());
  const next =
    text === text.toLowerCase()
      ? title
      : text === title && title !== text.toUpperCase()
        ? text.toUpperCase()
        : text.toLowerCase();
  if (next === text) return null;
  const { anchor, head } = state.selection.main;
  return { changes: { from, to, insert: next }, selection: { anchor, head }, userEvent: "input" };
}

/* ----- Sections, from the outline ----- */

/** The headings of the document: `{ line, from, level, text }`, leaving out raw blocks. */
export function headingsOf(doc) {
  const headings = [];
  let raw = false;
  let number = 0;
  let from = 0;
  for (const text of doc.iterLines()) {
    number++;
    if (FENCE.test(text)) raw = !raw;
    const match = !raw && /^(=+)\s+(.+?)\s*$/.exec(text);
    if (match) headings.push({ line: number, from, level: match[1].length, text: match[2] });
    from += text.length + 1;
  }
  return headings;
}

/** The section whose heading starts at `from`: up to the next of its level or higher. */
export function sectionAt(doc, from) {
  const headings = headingsOf(doc);
  const index = headings.findIndex((h) => h.from === from);
  if (index < 0) return null;
  const { level } = headings[index];
  const next = headings.slice(index + 1).find((h) => h.level <= level);
  return { ...headings[index], index, to: next ? next.from : doc.length, headings };
}

/** Moves a section (its heading at `from`) past its neighbour of the same level. */
export function moveSection(state, from, direction) {
  const { doc } = state;
  const section = sectionAt(doc, from);
  if (!section) return null;
  const { headings, index, level } = section;
  let first;
  let second;
  if (direction > 0) {
    if (section.to === doc.length || headings.find((h) => h.from === section.to).level < level) {
      return null;
    }
    first = section;
    second = sectionAt(doc, section.to);
  } else {
    const before = headings.slice(0, index).findLast((h) => h.level <= level);
    if (!before || before.level < level) return null;
    first = sectionAt(doc, before.from);
    second = section;
  }
  let a = doc.sliceString(first.from, first.to);
  let b = doc.sliceString(second.from, second.to);
  // The last section may not end in a line break, which the one after it needs.
  if (!b.endsWith("\n")) {
    const tail = /\n+$/.exec(a)?.[0] ?? "";
    b += tail || "\n";
    a = a.slice(0, a.length - tail.length);
  }
  const at = direction > 0 ? first.from + b.length : first.from;
  return {
    changes: { from: first.from, to: second.to, insert: b + a },
    selection: { anchor: at },
    scrollIntoView: true,
    userEvent: "move.section",
  };
}

/** Moves a section, and the ones under it, a level up (-1) or down (1). */
export function shiftSection(state, from, direction) {
  const section = sectionAt(state.doc, from);
  if (!section || (direction < 0 && section.level === 1)) return null;
  const changes = section.headings
    .slice(section.index)
    .filter((h) => h.from < section.to)
    .map((h) =>
      direction > 0 ? { from: h.from, insert: "=" } : { from: h.from, to: h.from + 1, insert: "" },
    );
  return changeLines(state, changes);
}

export { itemAt };
