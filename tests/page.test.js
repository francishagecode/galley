// The page editor's working out of places: which letter is where, and what a
// line looks like before Typst has laid it out.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { Layer, NOWHERE, readLayer } from "../src/page/layer.js";
import { draft, nearest, paper, strip } from "../src/page/echo.js";
import { pageLayout } from "../src/page/plan.js";
import { guard } from "../src/visual/guard.js";
import { layoutMaker, setStructure, visualField } from "../src/visual/state.js";
import { updated } from "../src/visual/tree.js";

const SIZE = 10;
const run = (baseline, more) => ({
  baseline,
  size: SIZE,
  ascent: 9,
  descent: 3,
  font: 0,
  color: "#000000",
  ...more,
});

/** Letters of 5 points each, from `text`'s place `f` in the source, at `x`. */
function letters(text, f, x, baseline, more = {}) {
  const own = run(baseline);
  return [...text].map((_, i) => ({
    run: own,
    x: x + i * 5,
    w: 5,
    f: f + i,
    t: f + i + 1,
    ...more,
  }));
}

const advance = () => 0.5; // of 10 points: 5

test("a cursor is beside the letter before it, and between lines at either", () => {
  // "ab cd" broken after the space, which has no place on the page.
  const layer = new Layer([...letters("ab", 0, 10, 20), ...letters("cd", 3, 10, 40)]);
  const at = (pos, side) => layer.carets(pos, side).map((c) => [c.x, c.line.baseline]);
  assert.deepEqual(at(0), [[10, 20]]);
  assert.deepEqual(at(1), [[15, 20]]);
  assert.deepEqual(at(2), [[20, 20]]);
  assert.deepEqual(at(3), [[10, 40]]);
  assert.deepEqual(at(5), [[20, 40]]);
  // Hyphenated: the same place in the source is on two lines.
  const broken = new Layer([...letters("ab", 0, 10, 20), ...letters("cd", 2, 10, 40)]);
  const side = (n) => broken.carets(2, n).map((c) => [c.x, c.line.baseline]);
  assert.deepEqual(side(-1), [[20, 20]]);
  assert.deepEqual(side(1), [[10, 40]]);
});

test("the same text in several places has a cursor in each", () => {
  const layer = new Layer([...letters("Intro", 2, 10, 20), ...letters("Intro", 2, 10, 90)]);
  const found = layer.carets(4);
  assert.equal(found.length, 2);
  assert.equal(nearest(found, { x: 0, y: 85 }).line.baseline, 90);
  assert.equal(nearest(found, { x: 0, y: 25 }).line.baseline, 20);
});

test("a point is at the nearest letter's nearer side", () => {
  const layer = new Layer([...letters("ab", 0, 10, 20), ...letters("cd", 3, 10, 40)]);
  assert.equal(layer.hit(11, 18).pos, 0);
  assert.equal(layer.hit(14, 18).pos, 1);
  assert.equal(layer.hit(300, 18).pos, 2);
  assert.equal(layer.hit(300, 18).side, -1);
  assert.equal(layer.hit(16, 500).pos, 4);
  assert.equal(layer.hit(300, 18).inside, false);
  assert.equal(layer.hit(12, 18).inside, true);
});

test("the space that a line is broken at is left alone", () => {
  const space = { run: run(20), x: 20, w: 0, f: 2, t: 3, whole: true };
  const layer = new Layer([...letters("ab", 0, 10, 20), space, ...letters("cd", 3, 10, 40)]);
  const end = layer.hit(500, 18);
  assert.deepEqual([end.pos, end.side], [2, -1]);
  // After it is the start of the next line.
  assert.equal(layer.carets(3, 1)[0].line.baseline, 40);
});

test("many ranges are marked at once", () => {
  const layer = new Layer([...letters("abcabc", 0, 10, 20), ...letters("abc", 7, 10, 40)]);
  const ranges = [0, 3, 7].map((from) => ({ from, to: from + 2 }));
  assert.deepEqual(
    layer.barsOf(ranges).map((b) => [b.x0, b.x1, b.line.baseline]),
    [
      [10, 20, 20],
      [25, 35, 20],
      [10, 20, 40],
    ],
  );
  assert.deepEqual(layer.barsOf([]), []);
});

test("cells of a table are lines of their own, and words far apart aren't", () => {
  // "[ab], [cd]", with the cells ten points apart.
  const cells = new Layer([...letters("ab", 1, 10, 20), ...letters("cd", 7, 30, 20)]);
  assert.equal(cells.lines.length, 2);
  // "ab cd" on a justified line.
  const words = [...letters("ab", 0, 10, 20), ...letters("cd", 3, 28, 20)];
  words.splice(2, 0, { run: words[0].run, x: 20, w: 8, f: 2, t: 3 });
  assert.equal(new Layer(words).lines.length, 1);
});

test("a selection is a bar on each line", () => {
  const layer = new Layer([...letters("abc", 0, 10, 20), ...letters("def", 4, 10, 40)]);
  const bars = layer.bars(1, 6).map((b) => [b.x0, b.x1, b.line.baseline]);
  assert.deepEqual(bars, [
    [15, 25, 20],
    [10, 20, 40],
  ]);
  assert.deepEqual(layer.bars(3, 3), []);
});

test("up and down stay in their column", () => {
  const left = [...letters("ab", 0, 10, 20), ...letters("cd", 3, 10, 40)];
  const right = [...letters("ef", 6, 200, 20), ...letters("gh", 9, 200, 40)];
  const layer = new Layer([...left, ...right]);
  assert.equal(layer.beside(layer.lines[0], 12, true), layer.lines[1]);
  assert.equal(layer.beside(layer.lines[2], 202, true), layer.lines[3]);
  assert.equal(layer.beside(layer.lines[3], 202, false), layer.lines[2]);
  assert.equal(layer.beside(layer.lines[1], 12, true), null);
});

test("typed letters push the rest of the line on", () => {
  const layer = new Layer(letters("abcd", 0, 10, 20));
  const made = draft(layer, [{ f: 2, t: 2, insert: "xy", gap: "" }], null, advance);
  assert.deepEqual(
    made.letters.map(({ char, x }) => [char, x]),
    [
      ["x", 20],
      ["y", 25],
    ],
  );
  assert.deepEqual(made.parts, [{ x0: 20, x1: 30, by: 10 }]);
  assert.deepEqual(made.edits[0].at, [20, 25, 30]);
});

test("deleted letters pull it back, and both work at once", () => {
  const layer = new Layer(letters("abcdef", 0, 10, 20));
  const one = draft(layer, [{ f: 1, t: 3, insert: "", gap: "" }], null, advance);
  assert.deepEqual(one.parts, [{ x0: 25, x1: 40, by: -10 }]);
  const both = draft(
    layer,
    [
      { f: 1, t: 2, insert: "", gap: "" },
      { f: 4, t: 4, insert: "zz", gap: "" },
    ],
    null,
    advance,
  );
  assert.deepEqual(both.parts, [
    { x0: 20, x1: 30, by: -5 },
    { x0: 30, x1: 40, by: 5 },
  ]);
  assert.deepEqual(
    both.letters.map((l) => l.x),
    [25, 30],
  );
});

test("a word after a space that isn't on the page comes after the space", () => {
  // "ab " is laid out without its space. Then "c" is typed.
  const layer = new Layer(letters("ab", 0, 10, 20));
  const made = draft(layer, [{ f: 3, t: 3, insert: "c", gap: " " }], null, advance);
  assert.equal(made.letters[0].x, 25);
  const spaces = draft(layer, [{ f: 2, t: 2, insert: " c", gap: "" }], null, advance);
  assert.equal(spaces.letters[0].x, 25);
  assert.deepEqual(spaces.edits[0].at, [20, 25, 30]);
});

test("what can't be told isn't guessed", () => {
  const layer = new Layer([...letters("ab", 0, 10, 20), ...letters("cd", 3, 10, 40)]);
  const none = (edit) => assert.equal(draft(layer, [{ gap: "", ...edit }], null, advance), null);
  none({ f: 1, t: 1, insert: "a\n\nb" });
  none({ f: 1, t: 4, insert: "" }); // over two lines
  none({ f: 900, t: 900, insert: "x" }); // far from anything on the page
  assert.equal(draft(layer, [], null, advance), null);
});

test("a line's strip leaves the lines around it alone", () => {
  const layer = new Layer([
    ...letters("ab", 0, 10, 20),
    ...letters("cd", 3, 10, 31),
    ...letters("ef", 6, 10, 42),
  ]);
  const { y0, y1 } = strip(layer, layer.lines[1]);
  assert.ok(y0 >= 20 + 2 && y0 <= 31 - 7, String(y0));
  assert.ok(y1 <= 42 - 7 && y1 >= 31 + 2, String(y1));
});

test("the paper is the colour behind most of a strip", () => {
  const width = 40;
  const data = new Uint8ClampedArray(width * 4 * 4).fill(255);
  data.set([0, 0, 0, 255], 5 * 4); // a letter that goes up to the edge
  assert.equal(paper({ data, width, height: 4 }, 0, 0, 40, 4), "255,255,255,1");
  for (let i = 0; i < data.length; i += 4) data.set([i % 251, 3, 5, 255], i);
  assert.equal(paper({ data, width, height: 4 }, 0, 0, 40, 4), null);
});

test("layers are read as the engine writes them", () => {
  // One run of two letters, one of which isn't from this file, and an image.
  const words = new Uint32Array(8 + 10 + 6);
  const floats = new Float32Array(words.buffer);
  floats.set([20, 10, 9, 3]);
  words.set([0, 2, 0, 0], 4);
  floats.set([10, 5], 8);
  words.set([7, 8, 0], 10);
  floats.set([15, 5], 13);
  words.set([NOWHERE, NOWHERE, 0], 15);
  floats.set([1, 2, 3, 4], 18);
  words.set([30, 40], 22);
  const bytes = new Uint8Array(4 + words.byteLength);
  bytes.set(new Uint8Array(words.buffer), 4);
  const layer = readLayer(
    { at: 4, runs: 1, clusters: 2, boxes: 1, fonts: [3], colors: ["#112233"] },
    bytes,
  );
  assert.equal(layer.clusters.length, 2);
  assert.equal(layer.order.length, 1);
  const [c] = layer.order;
  assert.deepEqual([c.x, c.w, c.f, c.t, c.run.font, c.run.color], [10, 5, 7, 8, 3, "#112233"]);
  assert.deepEqual(layer.areas, [{ x0: 1, y0: 2, x1: 3, y1: 4, f: 30, t: 40 }]);
  assert.deepEqual(layer.bounds(30, 40), { x0: 1, y0: 2, x1: 3, y1: 4 });
});

// ---------------------------------------------------------------------------
// Where a cursor can be, and what can be done there. Needs the native module.

const built = existsSync(new URL("../native/galley.node", import.meta.url));
const options = built ? {} : { skip: "the native module isn't built" };
const engine =
  built && new (createRequire(import.meta.url)("../native/galley.node").Engine)("galley-test");

/** A state of the page editor with the cursor at `|`, or the text between two. */
async function open(marked) {
  const at = [];
  for (let i = marked.indexOf("|"); i >= 0; i = marked.indexOf("|", i + 1)) at.push(i - at.length);
  const doc = marked.replaceAll("|", "");
  const state = EditorState.create({
    doc,
    selection: EditorSelection.range(at[0] ?? 0, at[1] ?? at[0] ?? 0),
    extensions: [visualField, guard, layoutMaker.of(pageLayout)],
  });
  const nodes = JSON.parse(await engine.invoke("structure", JSON.stringify({ text: doc })));
  return state.update({ effects: setStructure.of(updated([], nodes, state.doc)) }).state;
}

/** The text with the selection marked. */
function marked({ doc, selection: { main } }) {
  const text = doc.toString();
  const end = main.empty ? "" : `${text.slice(main.from, main.to)}|`;
  return `${text.slice(0, main.from)}|${end}${text.slice(main.to)}`;
}

/** What comes of a cursor at `|`. */
const settled = async (text) => {
  const { head } = (await open(text)).selection.main;
  // From somewhere else, as what a cursor is in may be shown as its source.
  const state = await open(`${text.replace("|", "")}|`);
  return marked(state.update({ selection: { anchor: head }, userEvent: "select" }).state);
};

const typed = async (text, insert = "x") => {
  const state = await open(text);
  return marked(state.update(state.replaceSelection(insert), { userEvent: "input.type" }).state);
};

test(
  "a cursor can be in cells, captions and notes, and beside a note's number",
  options,
  async () => {
    const stays = async (text) => assert.equal(await settled(text), text);
    await stays("#table(columns: 2, [A|1], [B1])");
    await stays("#table(columns: 2, [A1], [|])");
    await stays("#figure(rect(), caption: [The| caption])");
    await stays("Text#footnote[A note.]|");
    await stays("Text|#footnote[A note.] more");
    await stays("Text#footnote[|A note.]");
    await stays("Text#footnote[A note.|]");
  },
);

test("settings can't be seen, so a cursor isn't in them", options, async () => {
  const text = "|#set page(width: 9cm)\n#set text(size: 9pt)\n\nWords.";
  assert.equal(await settled(text), "#set page(width: 9cm)\n#set text(size: 9pt)\n\n|Words.");
  assert.equal(await settled("Words. // re|mark\n\nMore."), "Words. |// remark\n\nMore.");
});

test("typing goes where the cursor is seen", options, async () => {
  assert.equal(await typed("Text#footnote[A note.]|", "!"), "Text#footnote[A note.]!|");
  assert.equal(await typed("Text#footnote[A note.|]", "!"), "Text#footnote[A note.!|]");
  assert.equal(await typed("#table(columns: 2, [A1], [|])"), "#table(columns: 2, [A1], [x|])");
});

test("deleting all of the text leaves the settings", options, async () => {
  const text = "|#set page(width: 9cm)\n\n= Title\n\nWords.|";
  const state = await open(text);
  const { state: left } = state.update(state.replaceSelection(""), {
    userEvent: "delete.selection",
  });
  assert.match(left.doc.toString(), /^#set page\(width: 9cm\)\s*$/);
});

test("the layout is made anew when the editor becomes another", options, async () => {
  const mode = new Compartment();
  const doc = "#set page(width: 9cm)\n\nWords.";
  const nodes = JSON.parse(await engine.invoke("structure", JSON.stringify({ text: doc })));
  let state = EditorState.create({ doc, extensions: [visualField, mode.of([])] });
  state = state.update({ effects: setStructure.of(updated([], nodes, state.doc)) }).state;
  const unit = () => state.field(visualField).layout.units.find((u) => u.kind === "setup");
  assert.equal(Boolean(unit()?.unseen), false);
  state = state.update({ effects: mode.reconfigure(layoutMaker.of(pageLayout)) }).state;
  assert.equal(unit().unseen, true);
});
