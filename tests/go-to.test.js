// Going to a line or a problem, and what the status line says about words.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextProblem, parseLine } from "../src/go-to.js";
import { wordsLabel } from "../src/status-line.js";

describe("go to line", () => {
  it("reads a line, and a column after it", () => {
    assert.deepEqual(parseLine(" 12 "), { line: 12, column: 1 });
    assert.deepEqual(parseLine("12:5"), { line: 12, column: 5 });
    assert.deepEqual(parseLine("12, 5"), { line: 12, column: 5 });
    assert.equal(parseLine("x"), null);
    assert.equal(parseLine(""), null);
  });
});

describe("the next problem", () => {
  const problems = [
    { key: "/b", from: 5 },
    { key: "/a", from: 20 },
    { key: "/a", from: 3 },
  ];
  const at = (key, offset, step = 1) => {
    const p = nextProblem(problems, key, offset, step);
    return p && `${p.key}:${p.from}`;
  };

  it("is the one after the cursor, in this file or the next", () => {
    assert.equal(at("/a", 0), "/a:3");
    assert.equal(at("/a", 3), "/a:20");
    assert.equal(at("/a", 20), "/b:5");
    assert.equal(at("/b", 5), "/a:3");
    assert.equal(at("/other", 5), "/a:3");
  });

  it("goes backwards too", () => {
    assert.equal(at("/a", 20, -1), "/a:3");
    assert.equal(at("/a", 3, -1), "/b:5");
    assert.equal(nextProblem([], "/a", 0, 1), null);
  });
});

describe("the word count", () => {
  const of = (words) => ({ words, characters: words * 5 });

  it("has the document's when it's more than this file", () => {
    assert.equal(wordsLabel({ file: of(1), document: of(1) }).text, "1 word");
    assert.equal(wordsLabel({ file: of(12), document: of(1500) }).text, "12 words · 1,500 in all");
  });

  it("has the selection's", () => {
    const { text, title } = wordsLabel({ file: of(12), selection: of(3), document: of(12) });
    assert.equal(text, "3 of 12 words");
    assert.match(title, /Selected: 3 words, 15 characters/);
    assert.equal(wordsLabel(undefined).text, "");
  });
});
