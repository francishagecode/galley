// The rows of the file tree, and the rules for naming files in it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isText, isTypst, markupFor, pathProblem } from "../src/file-actions.js";
import { treeRows } from "../src/file-tree.js";

// As the engine lists them: folders first, each followed by what's in it.
const files = [
  ["chapters", true],
  ["chapters/deep", true],
  ["chapters/deep/x.typ", false],
  ["chapters/one.typ", false],
  ["images", true],
  ["images/a.png", false],
  ["main.typ", false],
  ["refs.bib", false],
].map(([rel_path, is_dir]) => ({
  rel_path,
  is_dir,
  name: rel_path.split("/").pop(),
  path: `/p/${rel_path}`,
}));

const rels = (options) => treeRows(files, options).map((row) => row.rel);

describe("the file tree", () => {
  it("leaves out folders with nothing to show", () => {
    assert.deepEqual(rels({ visible: isTypst, collapsed: new Set() }), [
      "chapters",
      "chapters/deep",
      "chapters/deep/x.typ",
      "chapters/one.typ",
      "main.typ",
    ]);
  });

  it("hides what's in a closed folder, however deep", () => {
    const visible = (name) => isTypst(name) || isText(name);
    assert.deepEqual(rels({ visible, collapsed: new Set(["chapters"]) }), [
      "chapters",
      "main.typ",
      "refs.bib",
    ]);
    const [folder, , file] = treeRows(files, { visible, collapsed: new Set() });
    assert.deepEqual([folder.open, folder.depth, file.depth], [true, 0, 2]);
  });
});

describe("naming a file", () => {
  const problem = (rel, self) => pathProblem(rel, files, self);

  it("takes a path in the project", () => {
    assert.equal(problem("chapters/two.typ"), null);
    assert.equal(problem("new folder/über.typ"), null);
  });

  it("refuses what's taken, but not a change of case", () => {
    assert.match(problem("Main.typ"), /already/);
    assert.equal(problem("Main.typ", "main.typ"), null);
  });

  it("refuses paths that leave the project or can't be made", () => {
    for (const rel of [
      "",
      "a//b.typ",
      "../x.typ",
      "/x.typ",
      "x/",
      ".hidden.typ",
      "a:b.typ",
      "build/x",
    ]) {
      assert.ok(problem(rel), rel);
    }
  });
});

describe("putting a file in the document", () => {
  it("uses what fits what it is", () => {
    assert.equal(markupFor("a/b.typ"), '#include "a/b.typ"');
    assert.equal(markupFor("refs.bib"), '#bibliography("refs.bib")');
    assert.equal(markupFor("d.csv"), '#csv("d.csv")');
    assert.equal(markupFor("d.yml"), '#yaml("d.yml")');
    assert.equal(markupFor("a.png"), null);
  });
});
