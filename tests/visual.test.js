// The visual editor's rules, on the structure that Typst's own parser gives.
// Needs the native module (`npm run native`), like the app.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { setStructure, visualField } from "../src/visual/state.js";
import { guard } from "../src/visual/guard.js";
import * as edits from "../src/visual/edits.js";
import * as format from "../src/visual/format.js";
import * as model from "../src/visual/table-model.js";

const built = existsSync(new URL("../native/galley.node", import.meta.url));
const options = built ? {} : { skip: "the native module isn't built" };
const engine =
  built && new (createRequire(import.meta.url)("../native/galley.node").Engine)("galley-test");

const structure = async (text) =>
  JSON.parse(await engine.invoke("structure", JSON.stringify({ text })));

/** A state with the cursor at `|`, or the text between two selected. */
async function open(marked) {
  const at = [];
  for (let i = marked.indexOf("|"); i >= 0; i = marked.indexOf("|", i + 1)) at.push(i - at.length);
  const doc = marked.replaceAll("|", "");
  const selection = EditorSelection.range(at[0] ?? 0, at[1] ?? at[0] ?? 0);
  const state = EditorState.create({ doc, selection, extensions: [visualField, guard] });
  return parsed(state);
}

const parsed = async (state) =>
  state.update({ effects: setStructure.of(await structure(state.doc.toString())) }).state;

function show(state) {
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  return from === to
    ? `${text.slice(0, from)}|${text.slice(from)}`
    : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

/** Runs commands and typing on a document, one after another. */
async function run(marked, ...steps) {
  let state = await open(marked);
  for (const step of steps) {
    if (typeof step === "string") {
      for (const char of step) {
        const { from, to } = state.selection.main;
        const spec = { changes: { from, to, insert: char }, userEvent: "input.type" };
        state = await parsed(state.update({ ...spec, selection: { anchor: from + 1 } }).state);
      }
    } else {
      const spec = step(state);
      if (spec) state = await parsed(state.update(spec).state);
      else state = await parsed(state.update(state.replaceSelection("\n")).state);
    }
  }
  return show(state);
}

/** The text as it looks: hidden text left out, widgets as [name]. */
async function look(marked) {
  const state = await open(marked);
  return looks(state);
}

function looks(state) {
  const { layout } = state.field(visualField);
  let out = "";
  let pos = 0;
  for (const at = layout.decorations.iter(); at.value; at.next()) {
    const { from, to } = at;
    const { spec } = at.value;
    const { widget } = spec;
    if (spec.class || spec.attributes) continue;
    if (from > pos) out += state.doc.sliceString(pos, from);
    if (widget)
      out += widget.text != null ? widget.text : `[${widget.kind ?? widget.constructor.name}]`;
    pos = Math.max(pos, to);
  }
  return out + state.doc.sliceString(pos);
}

const { enter, backspace, deleteForward, lineBreak, indent, outdent } = edits;

const cases = (name, run, list) =>
  test(name, options, async (t) => {
    for (const [from, to, ...steps] of list) {
      await t.test(JSON.stringify(from), async () => assert.equal(await run(from, ...steps), to));
    }
  });

cases("hides markers", look, [
  ["= Title\n\nSome *bold* and _it_.\n|", "Title\nSome bold and it."],
  ["a\nb|", "a b"],
  ["- a\n  - b\n- c|", "•a\n‣b\n•c"],
  ["+ a\n+ b|", "1.a\n2.b"],
  ['Say "hi" -- it\'s|', "Say “hi” – it’s"],
  ["#underline[a *b*] c|", "a b c"],
  ["a\n\n\n\nb|", "a\n\nb"],
  ["a \\\nb|", "a \nb"],
  ["#align(center)[\n  Hi\n]\n\nx|", "Hi\nx"],
  ["|a $x$ b", "a [math] b"],
  ["#set text(red)\n#show: x\n\nHi|", "text\nHi"],
  ["```rust\nlet x;\n```\nx|", "[LangWidget]let x;\nx"],
  ['a\n\n#figure(image("x.png"), caption: [Cap *b*]) <f>\n\nx|', "a\n[figure]Cap bf\nx"],
]);

cases("Enter", run, [
  ["Some| text", "Some\n\n|text", enter],
  ["Text|\n", "Text\n\n|\n", enter],
  ["Text|\n\nMore", "Text\n\n|\n\nMore", enter],
  ["A\n\n|B", "A\n\n\n\n|B", enter],
  ["*bo|ld*", "*bo*\n\n*|ld*", enter],
  ["*bold|*", "*bold*\n\n|", enter],
  ["= Title|", "= Title\n\n|", enter],
  ["= Ti|tle", "= Ti\n\n= |tle", enter],
  ["= Title|\nText", "= Title\n\n|\n\nText", enter],
  ["- a|", "- a\n- |", enter],
  ["- a|b\n- c", "- a\n- |b\n- c", enter],
  ["- a\n- |", "- a\n\n|", enter],
  ["- a\n  - |", "- a\n- |", enter],
  ["1. a|\n2. b", "1. a\n2. |\n3. b", enter],
  ["- _a|b_", "- _a_\n- _|b_", enter],
  ["#align(center)[Hello|]", "#align(center)[Hello\n\n|]", enter],
  ["#align(center)[Hello|]\n", "#align(center)[Hello]\n\n|\n", enter, enter],
  ["```\nab|\n```", "```\nab\n|\n```", enter],
  ["/ T: d|", "/ T: d\n/ |: ", enter],
]);

cases("Shift+Enter", run, [
  ["one| two", "one \\\n|two", lineBreak],
  ["one|\n\nB", "one \\\ntwo|\n\nB", lineBreak, "two"],
  ["- one| two", "- one \\\n  |two", lineBreak],
]);

cases("Backspace", run, [
  ["A\n\n|B", "A|B", backspace],
  ["A\n\n|\n\nB", "A|\n\nB", backspace],
  ["= |Title", "|Title", backspace],
  ["- |a", "|a", backspace],
  ["- a\n- |b\n- c", "- a\n\n|b\n\n- c", backspace],
  ["- a\n  - |b", "- a\n- |b", backspace],
  ["x *b|*", "x |", backspace],
  ["a *|b*", "a|#strong[b]", backspace],
  ["a\n|b", "a|b", backspace],
  ["a $x$|", "a |$x$|", backspace],
  ["a $x$|", "a |", backspace, backspace],
  ["#align(center)[|Hello]", "|Hello", backspace],
  ["$ x $\n\n|a", "|$ x $|\n\na", backspace],
  ["```\n|\n```", "|", backspace],
]);

cases("Delete", run, [
  ["A|\n\nB", "A|B", deleteForward],
  ["A|\n\n= B", "A|B", deleteForward],
  ["a |*b*", "a |", deleteForward],
  ["a |*bc*", "a |*c*", deleteForward],
  ["*b|* c", "#strong[b|]c", deleteForward],
]);

cases("deleting a selection keeps the markup whole", run, [
  ["a |b *c|d*", "a |*d*", backspace],
  ["*a|b* c|", "*a|*", backspace],
  ["a |*b*| c", "a | c", backspace],
  ["*a|b* c|d _e_", "#strong[ax|]d _e_", "x"],
  ["a #underline[b|c] d|e", "a #underline[b|]e", backspace],
  ["= A|b\n\nC|d", "= A|d", backspace],
]);

cases("typing", run, [
  ["*b|* c", "*bx|* c", "x"],
  ["*b*| c", "#strong[b]x| c", "x"],
  ["#underline[a]|", "#underline[a];(|", "("],
  ["a\n|b", "a -|b", "-"],
  ["$ x $|", "$ x $\n\na|", "a"],
  ["|", "= T|", "= T"],
  ["|", "*a* b|", "*a* b"],
  ["|", "#sym.arrow|", "#sym.arrow"],
  ["|", "= T|", "# T"],
  ["|", "=== T|", "### T"],
  ["|", "- a|", "* a"],
  ["|", "2 \\* 3|", "2 * 3"],
  ["|", "a \\# b|", "a # b"],
  ["|", "*a* b|", "*a* b"],
  ["|", "\\_ a|", "_ a"],
]);

cases("lists", run, [
  ["- a\n- |b", "- a\n  - |b", indent],
  ["- a\n- |b\n  - c", "- a\n  - |b\n    - c", indent],
  ["1. a\n2. |b", "1. a\n   2. |b", indent],
  ["- a\n  - |b\n  - c", "- a\n- |b\n  - c", outdent],
]);

const table = (change) => (state) => {
  const [node] = state.field(visualField).nodes.filter((n) => n.s === "table");
  return {
    changes: change(model.simpleTable(node, state.doc), state.doc),
    selection: { anchor: 0 },
  };
};

const T = "|#table(\n  columns: 2,\n  [a], [b],\n  [c], [d],\n)";
cases("tables", run, [
  [T, T.replace("[b],", "[b],\n  [], [],"), table((t, d) => model.addRow(t, d, 0))],
  [T, T.replace("[d]", "[d],\n  [], []"), table((t, d) => model.addRow(t, d, 1))],
  [T, T.replace("[a]", "[], [],\n  [a]"), table((t, d) => model.addRow(t, d, -1))],
  [
    T,
    "|#table(\n  columns: 3,\n  [a], [], [b],\n  [c], [], [d],\n)",
    table((t, d) => model.addColumn(t, d, 0)),
  ],
  [T, "|#table(\n  columns: 2,\n  [c], [d],\n)", table((t, d) => model.removeRow(t, d, 0))],
  [T, "|#table(\n  columns: 2,\n  [a], [b],\n)", table((t, d) => model.removeRow(t, d, 1))],
  [T, "|#table(\n  columns: 1,\n  [a],\n  [c],\n)", table((t, d) => model.removeColumn(t, d, 1))],
  [T, "|#table(\n  columns: 1,\n  [b],\n  [d],\n)", table((t, d) => model.removeColumn(t, d, 0))],
  [T, T.replace("[a], [b]", "table.header([a], [b])"), table(model.toggleHeader)],
  [T, T, table(model.toggleHeader), table(model.toggleHeader)],
  [
    "|#table(columns: (1fr, auto), align: center, [a], [b])",
    "|#table(columns: (1fr, auto), align: (center, right), [a], [b])",
    table((t, d) => model.alignColumn(t, d, 1, "right")),
  ],
  [
    "|#table(columns: 1, table.header([a]), [b])",
    "|#table(columns: 1, table.header([a]), [], [b])",
    table((t, d) => model.addRow(t, d, 0)),
  ],
]);

const mark = (name, args) => (state) => format.toggleMark(state, format.markOf(name, args));

cases("styles", run, [
  ["a |b c| d", "a *|b c|* d", mark("strong")],
  ["a |b| c", "a |b| c", mark("strong"), mark("strong")],
  ["w|or|d", "w#strong[|or|]d", mark("strong")],
  ["wo|rd x", "*wo|rd* x", mark("strong")],
  ["*a |b| c*", "*a* |b| *c*", mark("strong")],
  ["_it |al_ te|xt", "_it *|al*_#strong[ te|]xt", mark("strong")],
  ["|a\n\nb|", "*|a*\n\n*b|*", mark("strong")],
  ["- |a\n- b|", "- _|a_\n- _b|_", mark("emph")],
  ["a |b| (c)", "a #underline[|b|] (c)", mark("underline")],
  ["a |b|(c)", "a #underline[|b|];(c)", mark("underline")],
  ["a |*b* c| d", "a *|b c|* d", mark("strong")],
  ["a |", "a *b|*", mark("strong"), "b"],
  ["a |", "a *b* c|", mark("strong"), "b", mark("strong"), " c"],
  ["|a *b*|", "|a b|", mark("raw"), mark("raw")],
  ["|a_b|", "`|a_b|`", mark("raw")],
  ["|x|", "#text(fill: red)[|x|]", (s) => format.setMark(s, "text", "fill: red")],
  ["#text(fill: red)[|x|]", "|x|", (s) => format.setMark(s, "text", null)],
]);

cases("paragraphs", run, [
  ["a|b\nc", "= a|b c", (s) => format.setHeading(s, 1)],
  ["= a|b\nc", "a|b\n\nc", (s) => format.setHeading(s, 0)],
  ["= a|b", "=== a|b", (s) => format.setHeading(s, 3)],
  ["|a\n\nb|", "- |a\n- b|", (s) => format.toggleList(s, "list")],
  ["- |a\n- b|", "+ |a\n+ b|", (s) => format.toggleList(s, "enum")],
  ["- |a", "|a", (s) => format.toggleList(s, "list")],
  ["x\n\na|b", "x\n\n#align(center)[a|b]", (s) => format.setAlign(s, "center")],
  ["#align(center)[a|b]", "a|b", (s) => format.setAlign(s, "left")],
  ["#align(center)[a|b]", "#align(right)[a|b]", (s) => format.setAlign(s, "right")],
  ["a|b", "#quote(block: true)[a|b]", format.toggleQuote],
  ["a|b\n\nc", "ab\n\n#x|\n\nc", (s) => format.insertBlock(s, "#x")],
]);
