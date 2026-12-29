// Which document of a project a file is part of.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { documentsWith, includesUnknown } from "../src/documents.js";

const project = (files) => new Map(Object.entries(files));

describe("the documents a file is part of", () => {
  // A series of books with a style in common, next to an older one.
  const books = project({
    "old.typ": '#import "style.typ": *\n#include "old/one.typ"',
    "old/one.typ": '#import "/style.typ": *',
    "style.typ": "",
    "books/game.typ": '#import "style/book.typ": *\n#include "game/one.typ"',
    "books/game/one.typ": '#import "../style/book.typ": *\n#include "parts/two.typ"',
    "books/game/parts/two.typ": "Two",
    "books/magic.typ": '#import "style/book.typ": *\n#include "magic/one.typ"',
    "books/magic/one.typ": '#import "../style/book.typ": *',
    "books/magic/draft.typ": '#import "../style/book.typ": *',
    "books/style/book.typ": '#import "colors.typ": *',
    "books/style/colors.typ": "",
  });
  const documents = (file, texts = books) => documentsWith(file, texts);

  it("are the ones that include it, also by way of another file", () => {
    assert.deepEqual(documents("old/one.typ"), ["old.typ"]);
    assert.deepEqual(documents("books/magic/one.typ"), ["books/magic.typ"]);
    assert.deepEqual(documents("books/game/parts/two.typ"), ["books/game.typ"]);
  });

  it("are none for a document, and what nothing includes", () => {
    assert.deepEqual(documents("books/magic.typ"), []);
    assert.deepEqual(documents("books/magic/draft.typ"), []);
  });

  it("are all that use a style, but not a draft that does if there's an include", () => {
    const using = ["books/magic/draft.typ", "books/game.typ", "books/magic.typ"];
    assert.deepEqual(documents("books/style/book.typ").sort(), using.sort());
    assert.deepEqual(documents("books/style/colors.typ").sort(), using.sort());
    const texts = project({
      "a.typ": '#include "ch.typ"',
      "b.typ": '#import "ch.typ": x',
      "ch.typ": "",
    });
    assert.deepEqual(documents("ch.typ", texts), ["a.typ"]);
  });

  it("come with the nearest first", () => {
    const texts = project({
      "all.typ": '#include "books/one/ch.typ"',
      "books/one/book.typ": '#include "ch.typ"',
      "books/one/ch.typ": "",
    });
    assert.deepEqual(documents("books/one/ch.typ", texts), ["books/one/book.typ", "all.typ"]);
  });

  it("don't count what's commented out, or files with the same name", () => {
    const texts = project({
      "a.typ": '// #include "x/one.typ"\nSee `#include "x/one.typ"`.',
      "b.typ": '#include "y/one.typ"',
      "x/one.typ": "",
      "y/one.typ": "",
    });
    assert.deepEqual(documents("x/one.typ", texts), []);
  });

  it("are none where files include each other", () => {
    const texts = project({ "a.typ": '#include "b.typ"', "b.typ": '#include "a.typ"' });
    assert.deepEqual(documents("a.typ", texts), []);
  });
});

describe("an include by a name that's put together", () => {
  it("is told from one that's written out", () => {
    for (const text of [
      '#for c in chapters { include "ch/" + c + ".typ" }',
      '#for c in chapters [#include "ch/" + c]',
      "#include file",
      "#let ch(n) = include str(n)",
    ]) {
      assert.ok(includesUnknown(text), text);
    }
    for (const text of [
      '#include "ch/one.typ"',
      '#{ include "ch/one.typ" }',
      "They include the others.",
      "// #include file",
    ]) {
      assert.ok(!includesUnknown(text), text);
    }
  });
});
