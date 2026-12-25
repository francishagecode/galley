// Tests the phone's one-tap edits (src/mobile/edits.js) and how it knows what the
// cursor is in (src/mobile/context.js). In the texts, `|` is the cursor, and two
// of them the selection.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EditorState } from "@codemirror/state";
import { contextAt, contextField } from "../src/mobile/context.js";
import * as edits from "../src/mobile/edits.js";

function stateOf(text) {
  const marks = [text.indexOf("|"), text.lastIndexOf("|")];
  const doc = text.replaceAll("|", "");
  const anchor = Math.max(0, marks[0]);
  const head = marks[1] > marks[0] ? marks[1] - 1 : anchor;
  return EditorState.create({ doc, selection: { anchor, head }, extensions: [contextField] });
}

function show(state) {
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  if (from === to) return `${text.slice(0, from)}|${text.slice(from)}`;
  return `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

/** Makes an edit to a text, and shows the text after it. */
function edit(text, name, ...args) {
  const state = stateOf(text);
  const spec = edits[name](state, ...args);
  return spec && show(state.update(spec).state);
}

describe("what the cursor is in", () => {
  const mode = (text) => contextAt(stateOf(text)).mode;

  test("prose, math and code", () => {
    assert.equal(mode("Hello wo|rld"), "prose");
    assert.equal(mode("Hello $x|$"), "math");
    assert.equal(mode("Hello $x$ |there"), "prose");
    assert.equal(mode("#|"), "code");
    assert.equal(mode("#ima|ge"), "code");
    assert.equal(mode('#image("a|.png")'), "string");
    assert.equal(mode('#image("a.png", |)'), "code");
    assert.equal(mode('#image("a.png")|'), "prose");
    assert.equal(mode("#strong[Hello| there]"), "prose");
    assert.equal(mode("#let x = |1"), "code");
    assert.equal(mode("#let x = 1\nHello|"), "prose");
    assert.equal(mode("`a|b`"), "raw");
    assert.equal(mode("```rust\nfn main() {|}\n```"), "raw");
    assert.equal(mode("// a |b"), "comment");
    assert.equal(mode("Text // done|"), "comment");
    assert.equal(mode("See https://typst.app/|"), "prose");
    assert.equal(mode("/* a\n|b */"), "comment");
  });

  test("headings, lists and display math", () => {
    assert.equal(contextAt(stateOf("== Two|")).heading, 2);
    assert.equal(contextAt(stateOf("Two|")).heading, 0);
    assert.equal(contextAt(stateOf("  - a|")).list, "-");
    assert.equal(contextAt(stateOf("3. a|")).list, "3.");
    assert.equal(contextAt(stateOf("$ x| $")).block, true);
    assert.equal(contextAt(stateOf("a $x|$")).block, false);
  });

  test("far into a long document, and after it changes", () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `Line ${i}`).join("\n");
    let state = stateOf(`${lines}\nEnd|`);
    assert.equal(contextAt(state).mode, "prose");
    assert.equal(state.field(contextField).length, 16);
    // A block comment opened near the top reaches the end.
    state = state.update({ changes: { from: 700, insert: "/*" } }).state;
    assert.ok(state.field(contextField).length < 5);
    assert.equal(contextAt(state).mode, "comment");
    state = state.update({ changes: { from: 700, to: 702 } }).state;
    assert.equal(contextAt(state).mode, "prose");
  });
});

describe("blocks", () => {
  test("move past each other", () => {
    assert.equal(edit("one\n\ntw|o\n\nthree", "moveBlock", -1), "tw|o\n\none\n\nthree");
    assert.equal(edit("one\n\ntw|o\n\nthree", "moveBlock", 1), "one\n\nthree\n\ntw|o");
    assert.equal(edit("on|e\n\ntwo", "moveBlock", -1), null);
    assert.equal(edit("= H|\ntext", "moveBlock", 1), "text\n= H|");
  });

  test("stay whole when they have blank lines in brackets", () => {
    const table = "#table(\n  [a],\n\n  [b],\n)";
    assert.equal(edit(`${table}\n\nte|xt`, "moveBlock", -1), `te|xt\n\n${table}`);
    const raw = "```\na\n\nb\n```";
    assert.equal(edit(`${raw}\n\nte|xt`, "moveBlock", -1), `te|xt\n\n${raw}`);
  });

  test("in a list, items move with what's under them", () => {
    assert.equal(edit("- a\n- b|\n  - c\n- d", "moveBlock", 1), "- a\n- d\n- b|\n  - c");
    assert.equal(edit("- a\n  - x\n- b|", "moveBlock", -1), "- b|\n- a\n  - x");
  });

  test("are copied and taken out", () => {
    assert.equal(edit("on|e\n\ntwo", "duplicateBlock"), "one\n\non|e\n\ntwo");
    assert.equal(edit("- a|\n- b", "duplicateBlock"), "- a\n- a|\n- b");
    assert.equal(edit("one\n\ntw|o\n\nthree", "deleteBlock"), "one\n\n|three");
    assert.equal(edit("one\n\ntw|o", "deleteBlock"), "one|");
    assert.equal(edit("- a\n- b|\n- c", "deleteBlock"), "- a\n|- c");
    assert.equal(edit("- a\n- b|", "deleteBlock"), "- a|");
  });
});

describe("headings and lists", () => {
  test("headings go through their levels", () => {
    assert.equal(edit("Ti|tle", "cycleHeading"), "= Ti|tle");
    assert.equal(edit("= Ti|tle", "cycleHeading"), "== Ti|tle");
    assert.equal(edit("=== Ti|tle", "cycleHeading"), "Ti|tle");
    assert.equal(edit("|", "cycleHeading"), "= |");
    assert.equal(edit("- a|", "setHeading", 2), "== a|");
  });

  test("lines become items and back", () => {
    assert.equal(edit("a|", "toggleList", "-"), "- a|");
    assert.equal(edit("- a|", "toggleList", "-"), "a|");
    assert.equal(edit("- a|", "toggleList", "+"), "+ a|");
    assert.equal(edit("|a\nb|", "toggleList", "+"), "+ |a\n+ b|");
    assert.equal(edit("|", "toggleList", "-"), "- |");
  });

  test("items go in and out, with what's under them", () => {
    assert.equal(edit("- a\n- b|\n  - c", "indentLines", 1), "- a\n    - b|\n      - c");
    assert.equal(edit("- a|", "indentLines", 1), null);
    assert.equal(edit("- a\n    - b|", "indentLines", -1), "- a\n- b|");
  });

  test("Enter carries a list on, and ends it", () => {
    assert.equal(edit("- a|", "continueList"), "- a\n- |");
    assert.equal(edit("  + a|", "continueList"), "  + a\n  + |");
    assert.equal(edit("2. a|", "continueList"), "2. a\n3. |");
    assert.equal(edit("- a|b", "continueList"), "- a\n- |b");
    assert.equal(edit("- a\n- |", "continueList"), "- a\n\n|");
    assert.equal(edit("a\n\n- |", "continueList"), "a\n\n|");
    assert.equal(edit("- |", "continueList"), "|");
    assert.equal(edit("- a\n    - |", "continueList"), "- a\n- |");
    assert.equal(edit("text|", "continueList"), null);
    assert.equal(edit("|- a", "continueList"), null);
    assert.equal(edit("```\n- a|\n```", "continueList"), null);
  });
});

describe("text", () => {
  test("is wrapped and unwrapped", () => {
    assert.equal(edit("a wo|rd b", "toggleWrap", "*"), "a *wo|rd* b");
    assert.equal(edit("a *wo|rd* b", "toggleWrap", "*"), "a wo|rd b");
    assert.equal(edit("a |b c| d", "toggleWrap", "_"), "a _|b c|_ d");
    assert.equal(edit("a |", "toggleWrap", "*"), "a *|*");
    assert.equal(edit("a *|*", "toggleWrap", "*"), "a |");
    assert.equal(edit("a *word|*", "toggleWrap", "*"), "a *word*|");
    assert.equal(edit("|x|", "toggleWrap", "#underline[", "]"), "#underline[|x|]");
  });

  test("goes in as a block of its own", () => {
    assert.equal(edit("one\n|\ntwo", "insertBlock", "#x[|a|]"), "one\n\n#x[|a|]\n\ntwo");
    assert.equal(edit("on|e\nmore\n\ntwo", "insertBlock", "B|"), "one\nmore\n\nB|\n\ntwo");
    assert.equal(edit("|", "insertBlock", "B"), "B|\n");
  });

  test("is selected more and more", () => {
    const text = "One two. Three f|our five. Six.";
    const word = edit(text, "expandSelection");
    assert.equal(word, "One two. Three |four| five. Six.");
    const sentence = edit(word, "expandSelection");
    assert.equal(sentence, "One two. |Three four five.| Six.");
    assert.equal(edit(sentence, "expandSelection"), "|One two. Three four five. Six.|");
  });

  test("changes case", () => {
    assert.equal(edit("|hello there|", "cycleCase"), "|Hello There|");
    assert.equal(edit("|Hello There|", "cycleCase"), "|HELLO THERE|");
    assert.equal(edit("|HELLO THERE|", "cycleCase"), "|hello there|");
  });
});

describe("sections", () => {
  const text = "= A\na\n\n== A1\n\n= B\nb\n\n= C\nc";
  const section = (from, name, ...args) => {
    const state = stateOf(text);
    const spec = edits[name](state, from, ...args);
    return spec && state.update(spec).state.doc.toString();
  };

  test("move with everything under them", () => {
    const b = text.indexOf("= B");
    assert.equal(section(b, "moveSection", -1), "= B\nb\n\n= A\na\n\n== A1\n\n= C\nc");
    assert.equal(section(b, "moveSection", 1), "= A\na\n\n== A1\n\n= C\nc\n\n= B\nb");
    assert.equal(section(0, "moveSection", -1), null);
    assert.equal(section(text.indexOf("== A1"), "moveSection", 1), null);
  });

  test("change level with the ones under them", () => {
    assert.ok(section(0, "shiftSection", 1).startsWith("== A\na\n\n=== A1\n\n= B"));
    assert.ok(section(text.indexOf("== A1"), "shiftSection", -1).includes("\n= A1\n"));
    assert.equal(section(0, "shiftSection", -1), null);
  });
});
