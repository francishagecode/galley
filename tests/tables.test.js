import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { newTable, placeForTable } from "../src/tables.js";
import { typstLanguage } from "../src/typst-language.js";

test("a new table has a header and a place to fill in for each cell", () => {
  assert.equal(
    newTable(2, 3),
    "table(\n  columns: 2,\n  table.header([*${Header 1}*], [*${Header 2}*]),\n  [${}], [${}],\n  [${}], [${}],\n)",
  );
  assert.equal(newTable(1, 1), "table(\n  columns: 1,\n  table.header([*${Header 1}*]),\n)");
});

test("it goes below the line, into the item of a list, or where the code is", () => {
  const place = (marked) => {
    const pos = marked.indexOf("|");
    const doc = marked.replace("|", "");
    const { at, before, indent } = placeForTable(
      EditorState.create({ doc, extensions: typstLanguage }),
      pos,
    );
    return `${doc.slice(0, at)}${before}|${doc.slice(at)}${indent && ` (${indent.length})`}`;
  };
  assert.equal(place("Some |text\nmore"), "Some text\n#|\nmore");
  assert.equal(place("a\n|\nb"), "a\n#|\nb");
  assert.equal(place("- one| two"), "- one two\n  #| (2)");
  assert.equal(place("  + |"), "  + #| (2)");
  assert.equal(place("#figure([|])"), "#figure([#|])");
  assert.equal(place("#let t = |"), "#let t = |");
  assert.equal(place("#figure(|, caption: [x])"), "#figure(|, caption: [x])");
});
