// Moving a section to a file of its own (src/split.js).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pathForSection, sectionFile, whatBreaks } from "../src/split.js";

describe("the path of a section's own file", () => {
  it("is named after its heading, beside the file it was in", () => {
    assert.equal(pathForSection("Größe & Form", "", "main.typ", []), "grosse-form.typ");
    assert.equal(pathForSection("Intro", "", "book/main.typ", []), "book/intro.typ");
    assert.equal(pathForSection("", "", "main.typ", []), "section.typ");
  });

  it("is where the other parts are, and nobody else's", () => {
    const text = '#include "parts/one.typ"\n#include "../gone/x.typ"\n';
    const files = ["main.typ", "parts/one.typ", "parts/Two.typ"];
    assert.equal(pathForSection("Two", text, "main.typ", files), "parts/two-2.typ");
  });
});

describe("a section's own file", () => {
  it("has the imports it needs, and its paths lead to the same files", () => {
    const text = sectionFile({
      section: '= Two\n#image("img/a.png") "b.png" #read("/data/x.csv")',
      imports: ['#import "lib.typ": mark', '#import "@preview/cetz:0.4.0"'],
      file: "main.typ",
      to: "parts/two.typ",
      files: ["main.typ", "lib.typ", "img/a.png", "data/x.csv"],
    });
    assert.equal(
      text,
      '#import "../lib.typ": mark\n#import "@preview/cetz:0.4.0"\n\n' +
        '= Two\n#image("../img/a.png") "b.png" #read("/data/x.csv")\n',
    );
  });

  it("is only the section when that needs nothing", () => {
    const whole = { section: "= Two", imports: [], file: "a.typ", to: "b.typ", files: ["a.typ"] };
    assert.equal(sectionFile(whole), "= Two\n");
  });
});

describe("what a section can't do without", () => {
  it("is said, if there's anything", () => {
    assert.equal(whatBreaks({ uses: [], gives: [], rules: false }, "main.typ"), "");
    const all = whatBreaks({ uses: ["a", "b"], gives: ["c"], rules: true }, "main.typ");
    assert.match(all, /^It uses “a” and “b”, which main\.typ defines\./);
    assert.match(all, /\n\n“c”, defined in it, .*\n\nIts set and show rules/);
    const none = { uses: [], gives: [], rules: false };
    assert.match(
      whatBreaks({ ...none, paths: ["img/"] }, "main.typ"),
      /^From another folder, “img\/”/,
    );
  });
});
