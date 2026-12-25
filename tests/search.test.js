// Finding text in the project's files, and reading a file's outline.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileOutline, headingAt, plainHeading } from "../src/outline.js";
import { expandReplacement, findMatches, searchPattern } from "../src/search.js";

const hits = (text, query, options) =>
  findMatches(text, searchPattern(query, options)).map((m) => [m.line, text.slice(m.from, m.to)]);

describe("search", () => {
  it("takes what's typed literally, in any case", () => {
    const text = "a (b) $x$\nA (B) $X$\n";
    assert.deepEqual(hits(text, "(b) $x$"), [
      [1, "(b) $x$"],
      [2, "(B) $X$"],
    ]);
    assert.deepEqual(hits(text, "(b)", { matchCase: true }), [[1, "(b)"]]);
  });

  it("gets past places where an expression matches nothing", () => {
    assert.deepEqual(hits("a 😀 foo", "foo|", { regex: true }), [[1, "foo"]]);
    assert.deepEqual(hits("😀x😀xx", "x*", { regex: true }), [
      [1, "x"],
      [1, "xx"],
    ]);
  });

  it("finds whole words, accents and all", () => {
    assert.deepEqual(hits("Größe Größen große", "größe", { wholeWord: true }), [[1, "Größe"]]);
  });

  it("finds regular expressions, and says when one isn't", () => {
    const text = "= One\ntext\n= Two\n";
    assert.deepEqual(hits(text, "^= (\\w+)$", { regex: true }), [
      [1, "= One"],
      [3, "= Two"],
    ]);
    assert.deepEqual(hits(text, "x*", { regex: true }), [[2, "x"]]);
    assert.throws(() => searchPattern("(", { regex: true }), SyntaxError);
    assert.equal(searchPattern(""), null);
  });

  it("shows the line around a match", () => {
    const [m] = findMatches(
      `first\n   ${"long ".repeat(20)}needle after\n`,
      searchPattern("needle"),
    );
    assert.equal(m.line, 2);
    assert.equal(m.text, "needle");
    assert.equal(m.after, " after");
    assert.ok(m.before.startsWith("…") && m.before.length <= 31);
    // Over two lines, only the first shows.
    const [over] = findMatches("one\ntwo", searchPattern("e\\nt", { regex: true }));
    assert.deepEqual([over.text, over.from, over.to], ["e", 2, 5]);
  });

  it("stops at a limit", () => {
    assert.equal(findMatches("aaaaaa", searchPattern("a"), 4).length, 4);
  });

  it("puts groups in the replacement", () => {
    const pattern = searchPattern("(\\w+), (?<first>\\w+)", { regex: true });
    const [{ match }] = findMatches("Knuth, Donald", pattern);
    assert.equal(expandReplacement(match, "$<first> $1"), "Donald Knuth");
    assert.equal(expandReplacement(match, "[$&] $$1 $9"), "[Knuth, Donald] $1 $9");
  });
});

describe("a file's outline", () => {
  const outline = (text) =>
    fileOutline(text.split("\n")).map((i) => (i.type === "heading" ? [i.level, i.text] : i.type));

  it("has headings of every level, and page breaks", () => {
    assert.deepEqual(outline("= One\n==== Deep\n=not\n#pagebreak()\n  == In\n"), [
      [1, "One"],
      [4, "Deep"],
      "pagebreak",
      [2, "In"],
    ]);
  });

  it("skips code blocks, but not what comes after one on a single line", () => {
    assert.deepEqual(outline("```\n= no\n```\n= A\n```typ = no```\n= B\n````\n```\n= no\n````\n"), [
      [1, "A"],
      [1, "B"],
    ]);
  });

  it("reads headings without their markup", () => {
    assert.equal(plainHeading("The *big* _idea_ <sec:idea>"), "The big idea");
    assert.equal(plainHeading("A #emph[b] c\\_d snake_case_x"), "A b c_d snake_case_x");
  });

  it("knows which heading a place is under", () => {
    const items = [
      { type: "heading", offset: 0, path: "/a" },
      { type: "pagebreak", offset: 5, path: "/a" },
      { type: "heading", offset: 10, path: "/a" },
      { type: "heading", offset: 0, path: "/b" },
    ];
    assert.equal(headingAt(items, "/a", 7), 0);
    assert.equal(headingAt(items, "/a", 10), 2);
    assert.equal(headingAt(items, "/c", 10), -1);
  });
});
