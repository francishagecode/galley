// Labels for what has none, and what's written to refer to something.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newLabel, referenceScore, referenceTo, slug } from "../src/refer.js";

const heading = (text, label = null) => ({ kind: "heading", text, label, numbered: true });
const figure = (text, label = null) => ({ kind: "figure", text, label, numbered: true });

describe("new labels", () => {
  it("are made from the text", () => {
    assert.equal(slug("Größe & Form (2)"), "grosse-form-2");
    assert.equal(slug("Élan vital"), "elan-vital");
    // Marks that make another letter stay.
    for (const word of ["ガイド", "हिन्दी", "чайковский", "한국어"]) assert.equal(slug(word), word);
    assert.equal(slug("A very long heading that goes on and on, further than a label"), "a-very-long-heading-that-goes-on-and-on"); // prettier-ignore
    assert.equal(slug("x".repeat(60)).length, 40);
    assert.equal(slug("…"), "");
  });

  it("start like the others", () => {
    const intro = heading("Introduction");
    assert.equal(newLabel(intro, [intro]), "sec:introduction");
    assert.equal(newLabel(intro, [figure("A", "fig-a")]), "sec-introduction");
    const own = [heading("A", "ch:a"), heading("B", "ch:b"), heading("C", "c")];
    assert.equal(newLabel(intro, own), "ch:introduction");
    assert.equal(newLabel(intro, [heading("Methods", "methods")]), "introduction");
    assert.equal(newLabel(intro, [heading("Methods", "first-methods")]), "sec:introduction");
  });

  it("are new", () => {
    const taken = [heading("A", "sec:a"), heading("A", "sec:a-2")];
    assert.equal(newLabel(heading("A"), taken), "sec:a-3");
    assert.equal(newLabel(figure(""), []), "fig:1");
  });
});

describe("references", () => {
  const to = (target, around) => referenceTo(target, { mode: "markup", ...around });
  const intro = heading("Intro", "sec:intro");
  const paper = { kind: "source", text: "A paper", label: "doe2020", numbered: true };

  it("are written for where they go", () => {
    assert.equal(to(intro), "@sec:intro");
    assert.equal(to(intro, { after: ". And" }), "@sec:intro");
    assert.equal(to(intro, { after: ".x" }), "#ref(<sec:intro>)");
    assert.equal(to(intro, { after: "[x]" }), "#ref(<sec:intro>)");
    assert.equal(to(intro, { after: " and" }), "@sec:intro");
    assert.equal(to(intro, { after: "word" }), "#ref(<sec:intro>)");
    assert.equal(to(intro, { mode: "code" }), "ref(<sec:intro>)");
    assert.equal(to(intro, { mode: "code", before: "  link(" }), "<sec:intro>");
    assert.equal(to(paper), "@doe2020");
    assert.equal(to({ ...paper, label: "a/b" }), '#cite(label("a/b"))');
  });

  it("are links for what has no number, or with a selection", () => {
    const shown = (text) => /\[(.*)\]$/.exec(to({ ...intro, numbered: false, text }))[1];
    assert.equal(shown("A *b*"), "A \\*b\\*");
    assert.equal(shown("1. Introduction"), "1\\. Introduction");
    assert.equal(shown("- or + a/b // c"), "\\- or + a/b \\// c");
    assert.equal(shown("== x"), "\\== x");
    assert.equal(to(intro, { selected: "above" }), "#link(<sec:intro>)[above]");
    assert.equal(to(paper, { selected: "so they say" }), "so they say @doe2020");
  });
});

it("are found by their words, in any order", () => {
  const target = { kind: "source", text: "Attention Is All You Need", label: "vaswani2017" };
  assert.ok(referenceScore("need attention", target) > 500);
  assert.ok(referenceScore("vaswani", target) > 500);
  assert.ok(referenceScore("source att", target) > 500);
  assert.ok(referenceScore("zebra", target) < 0);
});
