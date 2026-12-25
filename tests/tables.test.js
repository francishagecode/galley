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
  assert.equal(place("#figure(caption: [x], |)"), "#figure(caption: [x], |)");
  // After code that's complete it goes below.
  assert.equal(place("#set text(12pt)|\nmore"), "#set text(12pt)\n#|\nmore");
  assert.equal(place("#show: doc => doc|"), "#show: doc => doc\n#|");
  assert.equal(place('#import "lib.typ": a| // it'), '#import "lib.typ": a // it\n#|');
  assert.equal(place('#import "lib.typ": *|'), '#import "lib.typ": *\n#|');
  assert.equal(place("text #sym.arrow|"), "text #sym.arrow\n#|");
  assert.equal(place("#{\n  let a = 1|\n}"), "#{\n  let a = 1\n|\n}");
  assert.equal(place("#f(a|)"), "#f(a, |)");
  // Brackets after the cursor only matter if it's within them.
  assert.equal(place("This| is it (see [1])."), "This is it (see [1]).\n#|");
});
