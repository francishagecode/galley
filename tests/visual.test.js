// The visual editor's rules, on the structure that Typst's own parser gives.
// Needs the native module (`npm run native`), like the app.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import test, { describe } from "node:test";
import { EditorSelection, EditorState, Text } from "@codemirror/state";
import { pageLayout } from "../src/page/plan.js";
import { layoutMaker, setStructure, touchedBy, visualField } from "../src/visual/state.js";
import { guard } from "../src/visual/guard.js";
import * as edits from "../src/visual/edits.js";
import * as format from "../src/visual/format.js";
import { copied, fromHtml, pasteMarkup, pasteText } from "../src/visual/paste.js";
import { updated } from "../src/visual/tree.js";
import * as model from "../src/visual/table-model.js";

const built = existsSync(new URL("../native/galley.node", import.meta.url));
const options = built ? {} : { skip: "the native module isn't built" };
const engine =
  built && new (createRequire(import.meta.url)("../native/galley.node").Engine)("galley-test");

const structure = async (text) =>
  updated(
    [],
    JSON.parse(await engine.invoke("structure", JSON.stringify({ text }))),
    Text.of(text.split("\n")),
  );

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
  ["#set text(red)\n#show: x\n\nHi|", "text, x\nHi"],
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
const up = (state) => edits.moveBlocks(state, -1);
const down = (state) => edits.moveBlocks(state, 1);

cases("moving blocks", run, [
  ["One\n\nTw|o\n\nThree", "Tw|o\n\nOne\n\nThree", up],
  ["One\n\nTw|o\n\nThree", "One\n\nThree\n\nTw|o", down],
  ["On|e\n\nTwo", "On|e\n\nTwo", up],
  ["= A\n\nT|ext", "T|ext\n\n= A", up],
  ["- a\n- b|\n- c", "- b|\n- a\n- c", up],
  ["- a\n- |b\n- c", "- a\n- c\n- |b", down],
  ["1. a\n2. b|", "1. b|\n2. a", up],
  ["- a\n  - b\n  - c|\n- d", "- a\n  - c|\n  - b\n- d", up],
  ["- a|\n  - b\n- d", "- d\n- a|\n  - b", down],
  ["One\n- a|\nTwo", "One\n\nTwo\n- a|", down],
  ["#align(center)[A\n\nB|]", "#align(center)[B|\n\nA]", up],
  ["O|ne\n\nTw|o\n\nThree", "Three\n\nO|ne\n\nTw|o", down],
  ["One|\n\n#figure([x])\n\nTwo", "#figure([x])\n\nOne|\n\nTwo", down],
]);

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

/** Just enough of a browser's parser for the HTML below. */
function html(text) {
  const node = (nodeName, attributes) => ({
    nodeType: 1,
    nodeName,
    childNodes: [],
    getAttribute: (name) => attributes[name] ?? null,
    get textContent() {
      return this.childNodes.map((n) => n.nodeValue ?? n.textContent).join("");
    },
  });
  const open = [node("BODY", {})];
  for (const [, end, name, rest, data] of text.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    const { childNodes } = open.at(-1);
    if (data) {
      childNodes.push({ nodeType: 3, nodeName: "#text", nodeValue: data, childNodes: [] });
    } else if (end) {
      open.pop();
    } else {
      const attributes = [...rest.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]);
      const made = node(name.toUpperCase(), Object.fromEntries(attributes));
      childNodes.push(made);
      if (!["br", "hr"].includes(name)) open.push(made);
    }
  }
  return open[0];
}

describe("HTML to markup", () => {
  const list = [
    ["<p>One <b>two</b> and <i>three</i>.</p>", "One *two* and _three_."],
    ["<p>in<b>side</b>r</p>", "in#strong[side]r"],
    ["<p>Costs $5 or #1 * 2</p>", "Costs \\$5 or \\#1 \\* 2"],
    ["<p>- not a list</p>", "\\- not a list"],
    ["<h2><b>Title</b></h2><p>Text</p>", "== Title\n\nText"],
    ["<ul><li>a</li><li>b<ol><li>c</li></ol></li></ul>", "- a\n- b\n  + c"],
    ['<a href="https://a.b/c">here</a>', '#link("https://a.b/c")[here]'],
    ['<a href="https://a.b">https://a.b</a>', "https://a.b"],
    ["a<br>b", "a \\\nb"],
    ["<b>bold </b>then", "*bold* then"],
    [
      '<b style="font-weight:normal"><p><span style="font-weight:700">x</span> <span style="font-style:italic">y</span></p></b>',
      "*x* _y_",
    ],
    ["<p>Use <code>a*b</code></p>", "Use `a*b`"],
    ['<p>x</p><pre><code class="language-js">let a;\n</code></pre>', "x\n\n```js\nlet a;\n```"],
    ["<blockquote><p>a</p><p>b</p></blockquote>", "#quote(block: true)[\n  a\n\n  b\n]"],
    [
      '<table><tr><th>A</th><th>B</th></tr><tr><td colspan="2">c</td></tr></table>',
      "#table(\n  columns: 2,\n  table.header([A], [B]),\n  table.cell(colspan: 2)[c],\n)",
    ],
    ["H<sub>2</sub>O", "H#sub[2]O"],
    ["<pre>#let a = 1</pre>", null],
    ["<p>a</p>\n<p>b</p>", "a\n\nb"],
  ];
  for (const [from, to] of list) {
    test(from, () => assert.equal(fromHtml(html(from))?.text ?? null, to));
  }
});

const paste =
  (text, inline = false) =>
  (state) =>
    pasteMarkup(state, text, inline);
const plain = (text) => (state) => pasteText(state, text);

cases("pasting", run, [
  ["a |b", "a x|b", paste("x", true)],
  ["a |b", "a \n\n= T|\n\nb", paste("= T")],
  ["|", "= T|", paste("= T")],
  ["a|", "a\n\n- x|", paste("- x")],
  ["a *b|c* d", "a *b*\n\n- x|\n\n*c* d", paste("- x")],
  ["- a|\n- b", "- a\n- x\n- y|\n- b", paste("- x\n- y")],
  ["- |", "- x|", paste("- x")],
  ["= |", "== T|", paste("== T")],
  ["a |b *c*| d", "a x| d", paste("x", true)],
  ["- a|", "- ax\n  y|", plain("x\ny")],
  ["#align(center)[a|]", "#align(center)[a\\]|]", plain("]")],
  ["#align(center)[a|]", "#align(center)[a#text[b]|]", plain("#text[b]")],
]);

describe("copying", () => {
  const list = [
    ["a |*bold|* c", "*bold*"],
    ["a *b|ol|d* c", "*ol*"],
    ["a *bo|ld* c| d", "*ld* c"],
    ["a *bold|* c| d", " c"],
    ['See #link("x")[he|r|e]', "r"],
    ['See |#link("x")[here|]', '#link("x")[here]'],
    ["= |One\n\nTwo|", "= One\n\nTwo"],
    ["#align(center)[One\n\nT|wo]\n\nThr|ee", "wo\n\nThr"],
  ];
  for (const [from, to] of list) {
    test(from, options, async () => {
      const state = await open(from);
      const { main } = state.selection;
      assert.equal(copied(state, main.from, main.to), to);
    });
  }
});

test("find and replace work on the source", options, async () => {
  const text = 'a #link("https://alpha.org")[alpha]';
  const state = await open(`${text}|`);
  const at = text.indexOf("alpha");
  const found = state.update({
    selection: { anchor: at, head: at + 5 },
    userEvent: "select.search",
  });
  assert.deepEqual([found.newSelection.main.from, found.newSelection.main.to], [at, at + 5]);
  const replaced = state.update({
    changes: [...text.matchAll(/alpha/g)].map((m) => ({
      from: m.index,
      to: m.index + 5,
      insert: "beta",
    })),
    userEvent: "input.replace.all",
  });
  assert.equal(replaced.newDoc.toString(), 'a #link("https://beta.org")[beta]');
});

for (const [name, extensions] of [
  ["visual", [visualField]],
  ["page", [visualField, layoutMaker.of(pageLayout)]],
])
  test(`typing leaves what a new ${name} layout would be`, options, async () => {
    const text = `= One *two* three

Some _words_ here, \\"quoted\\" and #strong[more] of *it* $x$ end.
A second line #text(red)[red] of it

- item one
- item *two*
  - inner item

#align(center)[In the _middle_ of it]

#figure(rect[x], caption: [A caption])

/ Term: what it is

Last of all.`;
    const ask = async (state, since, touched) => {
      const args = { text: state.doc.toString(), since, touched };
      return JSON.parse(await engine.invoke("structure", JSON.stringify(args)));
    };
    const shown = (state) => {
      const { layout } = state.field(visualField);
      const marks = [];
      layout.decorations.between(0, state.doc.length, (f, t, { spec }) => {
        marks.push([f, t, spec.class ?? spec.attributes ?? spec.widget?.constructor.name ?? ""]);
      });
      const { runs, units, code, atomic } = layout;
      return { marks, runs, code, atomic, units: units.map(({ f, t, kind }) => ({ f, t, kind })) };
    };
    let seed = 7;
    const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
    // A node that has been moved has fields that aren't set, which is the same.
    const plain = (nodes) => JSON.parse(JSON.stringify(nodes));
    let state = EditorState.create({ doc: text, selection: { anchor: text.length }, extensions });
    state = state.update({ effects: setStructure.of(await structure(text)) }).state;
    let { id } = await ask(state);
    let skipped = 0;
    for (let i = 0; i < 400; i++) {
      const at = random(state.doc.length + 1);
      const typed = ["a", "b ", " ", "é", "*", "\n", '"', "."][random(i % 2 ? 8 : 3)];
      const to = i % 5 ? at : Math.min(state.doc.length, at + random(3));
      const edit = state.update({ changes: { from: at, to, insert: typed } });
      state = edit.state;
      const reply = await ask(state, id, touchedBy(edit.changes));
      const { nodes } = state.field(visualField);
      const now = updated(nodes, reply, state.doc) ?? updated(nodes, await ask(state), state.doc);
      ({ id } = reply);
      const before = state.field(visualField).layout;
      state = state.update({ effects: setStructure.of(now) }).state;
      if (state.field(visualField).layout === before) skipped++;
      const anew = await structure(state.doc.toString());
      const mine = plain(state.field(visualField).nodes);
      assert.deepEqual(mine, plain(anew.nodes), `after ${i + 1} edits`);
      const other = EditorState.create({
        doc: state.doc,
        selection: state.selection,
        extensions,
      }).update({ effects: setStructure.of(anew) }).state;
      assert.deepEqual(
        shown(state),
        shown(other),
        `after ${i + 1} edits: ${JSON.stringify(typed)}`,
      );
    }
    assert.ok(skipped > 50, `only ${skipped} edits left the layout alone`);
  });
