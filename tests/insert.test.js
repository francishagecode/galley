// Where an import goes, which packages have newer versions, and how a symbol is written.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  importPlace,
  isOlder,
  packageScore,
  packagesIn,
  packageUpdates,
  symbolMarkup,
  symbolScore,
} from "../src/insert.js";

describe("a new import", () => {
  const before = (text) => text.slice(0, importPlace(text));

  it("goes after the ones a file starts with", () => {
    const text =
      '// Notes\n\n#import "a.typ": x\n#import "b.typ": (\n  y,\n  z,\n)\n\n= One\n#import "c.typ"\n';
    assert.ok(before(text).endsWith("  z,\n)\n"));
  });

  it("goes first when there are none, but below a comment", () => {
    assert.equal(before("= One\n"), "");
    assert.equal(before("// License\n= One\n"), "// License\n");
    assert.equal(importPlace(""), 0);
    assert.equal(before('#import "a.typ"'), '#import "a.typ"');
  });
});

describe("packages", () => {
  const newest = new Map([
    ["cetz", "0.10.0"],
    ["fletcher", "0.5.1"],
  ]);

  it("are compared by number", () => {
    assert.ok(isOlder("0.9.0", "0.10.0") && isOlder("0.9.9", "1.0.0"));
    assert.ok(!isOlder("0.10.0", "0.9.0") && !isOlder("1.0.0", "1.0.0"));
  });

  it("are found with where their version is", () => {
    const text = '#import "@preview/cetz:0.2.0": canvas\n#import "@local/cetz:0.1.0"';
    const [found, ...rest] = packagesIn(text);
    assert.deepEqual(
      [found.name, text.slice(found.from, found.to), rest.length],
      ["cetz", "0.2.0", 0],
    );
  });

  it("are found by name first, and then by what they do", () => {
    const cetz = { name: "cetz", description: "Drawing with Typst", keywords: "canvas" };
    const other = { name: "zap", description: "Built on cetz: circuits", keywords: "" };
    assert.ok(packageScore("cetz", cetz) > packageScore("cetz", other));
    assert.ok(packageScore("cetz", other) > 0);
    assert.ok(packageScore("draw canvas", cetz) > 0);
    assert.equal(packageScore("table", cetz), -1);
    assert.ok(packageScore("", cetz) >= 0);
  });

  it("are brought up to date everywhere", () => {
    const texts = new Map([
      ["/a", '#import "@preview/cetz:0.2.0"\n#import "@preview/fletcher:0.5.1"'],
      ["/b", '#import "@preview/cetz:0.2.0"\n#import "@preview/mine:0.0.1"'],
      ["/c", "nothing"],
    ]);
    const { changes, packages } = packageUpdates(texts, newest);
    assert.deepEqual([...changes.keys()], ["/a", "/b"]);
    assert.equal(changes.get("/a")[0].insert, "0.10.0");
    assert.deepEqual(packages, [{ name: "cetz", from: "0.2.0", to: "0.10.0" }]);
  });
});

describe("a symbol", () => {
  it("is found by its name as it's written", () => {
    assert.ok(symbolScore("alpha", "alpha") > symbolScore("alpha", "Alpha"));
    assert.ok(symbolScore("alpha", "Alpha") > 0);
    assert.equal(symbolScore("alpha", "beta"), -1);
  });

  it("is written as its place needs it", () => {
    const arrow = { name: "arrow.r", symbol: "→", emoji: false };
    assert.equal(symbolMarkup(arrow, "markup"), "#sym.arrow.r");
    assert.equal(symbolMarkup(arrow, "math"), "arrow.r");
    assert.equal(symbolMarkup(arrow, "code"), "sym.arrow.r");
    assert.equal(symbolMarkup(arrow, "string"), "→");
    assert.equal(symbolMarkup({ name: "cat", symbol: "🐈", emoji: true }, "markup"), "#emoji.cat");
  });
});
