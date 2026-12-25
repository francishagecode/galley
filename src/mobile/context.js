// What the cursor is in: prose, math, code and so on. The writing bar offers
// different keys in each, and the page decides from it whether a live look at
// the result is worth the room.
import { StringStream } from "@codemirror/language";
import { StateField } from "@codemirror/state";
import { typstStreamSpec as typst } from "../typst-language.js";

// The tokenizer's state is kept every so many lines, so finding the state at the
// cursor of a long document reads a few lines rather than all of them.
const STEP = 64;

export const contextField = StateField.define({
  create: () => [typst.startState()],
  update(marks, tr) {
    if (!tr.docChanged) return marks;
    let from = tr.newDoc.length;
    tr.changes.iterChangedRanges((_fromA, _toA, fromB) => (from = Math.min(from, fromB)));
    return marks.slice(0, Math.floor((tr.newDoc.lineAt(from).number - 1) / STEP) + 1);
  },
});

/** Reads `text` as a line, up to `end`; resolves to the token `end` is within, if any. */
function readLine(text, state, tabSize, end = Infinity) {
  if (!text) {
    typst.blankLine(state);
    return null;
  }
  const stream = new StringStream(text, tabSize, 2);
  while (!stream.eol() && stream.pos < end) {
    stream.start = stream.pos;
    const style = typst.token(stream, state);
    // A tokenizer that doesn't move on would do this forever.
    if (stream.pos === stream.start) stream.next();
    if (stream.pos > end) return style;
  }
  return null;
}

const LIST_ITEM = /^(\s*)([-+]|\d+\.|\/)(\s+|$)/;

/**
 * What `pos` is in: `{ mode, heading, list, block }`. `mode` is "prose", "math",
 * "code", "raw", "string" or "comment"; `heading` the level of the heading the
 * line is, or 0; `list` its marker, or null; `block` whether math is on its own
 * line rather than in the text.
 */
export function contextAt(state, pos = state.selection.main.head) {
  const { doc, tabSize } = state;
  const marks = state.field(contextField);
  const line = doc.lineAt(pos);
  const wanted = Math.floor((line.number - 1) / STEP);
  let at = Math.min(wanted, marks.length - 1);
  const parser = typst.copyState(marks[at]);
  let number = at * STEP + 1;
  if (number < line.number) {
    for (const text of doc.iterLines(number, line.number)) {
      readLine(text, parser, tabSize);
      if (number % STEP === 0 && ++at === marks.length) marks.push(typst.copyState(parser));
      number++;
    }
  }
  const token = readLine(line.text, parser, tabSize, pos - line.from);
  const before = line.text.slice(0, pos - line.from);

  const context = {
    mode: "prose",
    heading: 0,
    list: LIST_ITEM.exec(line.text)?.[2] ?? null,
    block: false,
  };
  const frame = parser.stack[parser.stack.length - 1];
  if (parser.comment || token === "comment" || endsInComment(before, parser)) {
    context.mode = "comment";
  } else if (parser.raw || token === "raw") context.mode = "raw";
  else if (parser.str || token === "string") context.mode = "string";
  else if (/(^|[^\\])#$/.test(before)) context.mode = "code";
  else if (frame.t === "$") {
    context.mode = "math";
    context.block = isBlockMath(doc, pos);
  } else if (frame.t === "c") {
    // `#image("a.png")|`: the call is done, and what's typed next is text.
    const done = frame.embed === "atom" && !frame.want && /[)\]}"]$/.test(before);
    context.mode = done ? "prose" : "code";
  } else if (frame.heading) {
    context.heading = /^\s*(=+)/.exec(line.text)?.[1].length ?? 0;
  }
  if (context.mode !== "prose") context.list = null;
  return context;
}

/** Whether a `//` comment runs up to the cursor. */
function endsInComment(before, parser) {
  const slashes = before.lastIndexOf("//");
  if (slashes < 0 || /https?:$/.test(before.slice(0, slashes))) return false;
  if (parser.str || parser.raw) return false;
  // Not inside a string: there's an even number of quotes before it.
  return (before.slice(0, slashes).match(/"/g) ?? []).length % 2 === 0;
}

/** Whether the math at `pos` is a display equation: there's space inside its `$`. */
function isBlockMath(doc, pos) {
  const from = Math.max(0, pos - 4000);
  const before = doc.sliceString(from, pos);
  const open = before.search(/\$[^$]*$/);
  return open >= 0 && /^\$(\s|$)/.test(before.slice(open)) && before.length - open > 1;
}
