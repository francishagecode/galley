// Moving sections and changing their level (src/sections.js).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChangeSet, Text } from "@codemirror/state";
import {
  changeLevel,
  moveSection,
  placeBeside,
  placesFor,
  sectionAt,
  sectionsOf,
} from "../src/sections.js";

const textOf = (string) => Text.of(string.split("\n"));
const apply = (doc, changes) => ChangeSet.of(changes, doc.length).apply(doc).toString();

/** Moves the section that starts with `heading` before `target` (null: to the end). */
function move(string, heading, target) {
  const doc = textOf(string);
  const sections = sectionsOf(doc);
  const index = sections.findIndex(({ from }) => string.startsWith(heading, from));
  const at = target === null ? string.length : string.indexOf(target);
  assert.ok(placesFor(sections, index, doc.length).includes(at), "it can go there");
  const { changes, from } = moveSection(doc, sections, index, at);
  const moved = apply(doc, changes);
  assert.ok(moved.startsWith(heading, from), "it says where the section went");
  return moved;
}

const BOOK = `#set page(width: 10cm)

= One
a

== One A
b

== One B
c

#pagebreak()
= Two
d

== Two A
e

#pagebreak()
= Three
f`;

describe("sections", () => {
  it("are what's under a heading", () => {
    const doc = textOf(BOOK);
    const sections = sectionsOf(doc);
    assert.deepEqual(
      sections.map(({ from, to, level }) => [
        level,
        BOOK.slice(from).split("\n")[0],
        BOOK.slice(to).split("\n")[0],
      ]),
      [
        [1, "= One", "= Two"],
        [2, "== One A", "== One B"],
        [2, "== One B", "= Two"],
        [1, "= Two", "= Three"],
        [2, "== Two A", "= Three"],
        [1, "= Three", ""],
      ],
    );
    assert.equal(sectionAt(sections, BOOK.indexOf("\nc") + 1), 2);
    assert.equal(sectionAt(sections, 0), -1);
  });

  it("aren't in code, raw blocks or something else", () => {
    const doc = textOf(
      "= A\n#box[\n  = Inner\n]\n```\n= raw\n```\n/* \n= no\n*/\n#{\n  = 1\n}\n= B",
    );
    assert.deepEqual(
      sectionsOf(doc).map(({ from }) => doc.lineAt(from).text),
      ["= A", "= B"],
    );
  });

  it("trade places, with page breaks staying where they are", () => {
    const swapped = `#set page(width: 10cm)

= Two
d

== Two A
e

#pagebreak()
= One
a

== One A
b

== One B
c

#pagebreak()
= Three
f`;
    assert.equal(move(BOOK, "= Two", "= One"), swapped);
    assert.equal(move(BOOK, "= One", "= Three"), swapped);
    assert.equal(move(swapped, "= Two", "= Three"), BOOK);
    assert.equal(move("= A\na\n= B", "= B", "= A"), "= B\n= A\na");
    assert.equal(move("= A\na\n= B\n", "= A", null), "= B\n= A\na\n");
  });

  it("go to another chapter, and leave it its page break", () => {
    const toTwo = move(BOOK, "== One B", "= Three");
    assert.equal(
      toTwo,
      BOOK.replace("== One B\nc\n\n", "").replace("e\n\n#", "e\n\n== One B\nc\n\n#"),
    );
    assert.equal(move(toTwo, "== One B", "= Two"), BOOK);
    assert.equal(
      move(BOOK, "== Two A", "= Two"),
      BOOK.replace("== Two A\ne\n\n", "").replace("c\n\n#", "c\n\n== Two A\ne\n\n#"),
    );
    assert.equal(
      move(BOOK, "== Two A", null),
      BOOK.replace("== Two A\ne\n\n", "").replace("\nf", "\nf\n\n== Two A\ne"),
    );
    assert.equal(move("== b\ny\n= A\n== a\nx", "== b", null), "= A\n== a\nx\n== b\ny");
  });

  it("don't come between a heading and what's under it", () => {
    const sections = sectionsOf(textOf(BOOK));
    const lines = placesFor(sections, 3, BOOK.length).map((at) => BOOK.slice(at).split("\n")[0]);
    assert.deepEqual(lines, ["= One", ""]);
    // Nor out of all chapters.
    const inOne = placesFor(sections, 2, BOOK.length).map((at) => BOOK.slice(at).split("\n")[0]);
    assert.deepEqual(inOne, ["== One A", "== Two A", "= Three", ""]);
  });

  it("move by one among those beside them", () => {
    const sections = sectionsOf(textOf(BOOK));
    const beside = (index, by) => placeBeside(sections, index, by);
    assert.equal(beside(2, -1), sections[1].from);
    assert.equal(beside(1, 1), sections[2].to);
    assert.equal(beside(1, -1), null);
    assert.equal(beside(2, 1), null);
    assert.equal(beside(0, 1), sections[3].to);
    assert.equal(beside(5, 1), null);
  });

  it("change level with all that's under them", () => {
    const doc = textOf("= A\n  == B\n=== C\n== D");
    const sections = sectionsOf(doc);
    assert.equal(apply(doc, changeLevel(doc, sections, 1, 1)), "= A\n  === B\n==== C\n== D");
    assert.equal(apply(doc, changeLevel(doc, sections, 1, -1)), "= A\n  = B\n== C\n== D");
    assert.equal(changeLevel(doc, sections, 0, -1), null);
    assert.equal(changeLevel(textOf("====== A"), sectionsOf(textOf("====== A")), 0, 1), null);
  });

  it("can go anywhere they're allowed without losing a line", () => {
    const doc = textOf(BOOK);
    const sections = sectionsOf(doc);
    const words = (text) => text.split(/\s+/).sort().join(" ");
    for (let i = 0; i < sections.length; i++) {
      for (const at of placesFor(sections, i, doc.length)) {
        const { changes } = moveSection(doc, sections, i, at);
        const moved = apply(doc, changes);
        assert.equal(words(moved), words(BOOK), `${i} to ${at}`);
        assert.equal(sectionsOf(textOf(moved)).length, sections.length, moved);
      }
    }
  });
});
