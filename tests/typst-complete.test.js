// What's offered while typing: which places complete, and how the engine's
// completions and the built-in ones go together.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  completionPlace,
  engineCompletions,
  knownCompletions,
  matchingLabels,
} from "../src/typst-complete.js";
import { isName, typstLanguage } from "../src/typst-language.js";

/** A state for `text`, with the cursor at the "|" in it. */
function at(text) {
  const pos = text.indexOf("|");
  const doc = text.replace("|", "");
  const state = EditorState.create({ doc, extensions: [typstLanguage] });
  ensureSyntaxTree(state, doc.length);
  return { state, pos };
}

const place = (text, explicit = false) => {
  const { state, pos } = at(text);
  const found = completionPlace(state, pos, explicit);
  return found && [found.kind, state.sliceDoc(found.from, pos)];
};

describe("where completions show while typing", () => {
  it("stays out of the way in prose", () => {
    assert.equal(place("Some words|"), null);
    assert.equal(place("It costs 5.|"), null);
    assert.equal(place("// a comment|"), null);
    assert.equal(place("`raw te|`"), null);
    assert.equal(place("See #name.|"), null); // the end of a sentence
  });

  it("completes names after # and in code", () => {
    assert.deepEqual(place("Text #hea|"), ["function", "hea"]);
    assert.deepEqual(place("#let x = 1 + ima|"), ["function", "ima"]);
    assert.deepEqual(place("#{\n  my-fu|\n}"), ["function", "my-fu"]);
    assert.deepEqual(place("#calc.po|"), ["field", "po"]);
  });

  it("completes names in math", () => {
    assert.deepEqual(place("$ x + alp|$"), ["math", "alp"]);
    assert.deepEqual(place("$ arrow.r.lo|$"), ["math", "arrow.r.lo"]);
    assert.equal(place("$ x + |$"), null);
  });

  it("completes labels and what's in quotes", () => {
    assert.deepEqual(place("As in @fig:o|"), ["ref", "fig:o"]);
    assert.deepEqual(place("As in @|"), ["ref", ""]);
    assert.deepEqual(place('#image("img/a|")'), ["string", '"img/a']);
    assert.deepEqual(place('#image("a.png")|', true), ["any", ""]);
  });

  it("completes anywhere when asked to", () => {
    assert.deepEqual(place("Some wor|", true), ["any", "wor"]);
    assert.deepEqual(place("#|", true), ["function", ""]);
    assert.equal(place("#|"), null);
  });
});

describe("the engine's completions", () => {
  const offer = (kind, label, more = {}) => ({ kind, label, apply: null, detail: null, ...more });

  it("keeps the snippets for common functions", () => {
    const options = [offer("func", "heading"), offer("func", "my-own", { apply: "my-own(${})" })];
    const found = engineCompletions({ from: 1, options }, { kind: "function", from: 1 });
    const [heading, own] = found.options;
    const known = knownCompletions({ kind: "function", from: 1 });
    assert.equal(heading.apply, known.options.find((o) => o.label === "heading").apply);
    assert.equal(typeof own.apply, "function");
  });

  it("shows a symbol's character, and a sentence beside the list", () => {
    const options = [
      offer("symbol", "alpha", { symbol: "α" }),
      offer("param", "width", { detail: "How wide it is." }),
      offer("label", "intro", { detail: "Introduction" }),
    ];
    const found = engineCompletions({ from: 0, options }, { kind: "field", from: 0 });
    assert.deepEqual(
      found.options.map((o) => [o.label, o.detail, o.info]),
      [
        ["alpha", "α", undefined],
        ["width", undefined, "How wide it is."],
        ["intro", "Introduction", undefined],
      ],
    );
  });

  it("lists whole names in math only when nothing comes before", () => {
    const options = [offer("symbol", "r", { symbol: "→" })];
    const field = engineCompletions({ from: 8, options }, { kind: "math", from: 2 });
    assert.equal(field.options.length, 1);
    const whole = engineCompletions({ from: 2, options }, { kind: "math", from: 2 });
    assert.ok(whole.options.some((o) => o.label === "frac"));
  });

  it("finds labels by what they're on", () => {
    const sources = [
      ["vaswani2017", "Attention Is All You Need"],
      ["need-for-speed", "Fast cars"],
      ["fig:attention", "A map"],
      ["at-home", null],
    ].map(([label, detail]) => ({ label, detail }));
    const found = (typed) => matchingLabels(sources, typed).map((o) => o.label);
    assert.equal(found("").length, 4);
    assert.deepEqual(found("att"), ["fig:attention", "vaswani2017"]);
    assert.deepEqual(found("need"), ["need-for-speed", "vaswani2017"]);
    assert.deepEqual(found("all-need"), ["vaswani2017"]);
    assert.deepEqual(found("vwn"), ["vaswani2017"]);
    assert.deepEqual(found("eed"), ["need-for-speed"]);
    assert.deepEqual(found("nothing"), []);
  });

  it("is nothing when there's nothing", () => {
    assert.equal(engineCompletions({ from: 0, options: [] }, { kind: "any", from: 0 }), null);
  });
});

describe("names to look up", () => {
  const name = (text) => {
    const { state, pos } = at(text);
    return isName(state, pos);
  };
  it("are names, references and imported files", () => {
    assert.ok(name("#my-f|unction(1)"));
    assert.ok(name("see @int|ro"));
    assert.ok(name('#include "chap|ter.typ"'));
    assert.ok(!name("some wo|rds"));
    assert.ok(!name('#text(fill: red, "wo|rds")[x]'));
  });
});
