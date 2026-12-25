// Paths in a project's files, when the files they name move.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  loosePaths,
  movedPath,
  resolvePath,
  stringsIn,
  updateReferences,
  writePath,
} from "../src/references.js";

const FILES = ["main.typ", "chapters/one.typ", "chapters/two.typ", "img/a.png", "refs.bib"];

const update = (text, file, from, to) => {
  let out = text;
  for (const e of updateReferences(text, file, { from, to, files: FILES }).reverse()) {
    out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  }
  return out;
};

describe("paths", () => {
  it("are read from the file's folder, or the project's top", () => {
    assert.equal(resolvePath("one.typ", "chapters/two.typ"), "chapters/one.typ");
    assert.equal(resolvePath("../img/a.png", "chapters/two.typ"), "img/a.png");
    assert.equal(resolvePath("/img/a.png", "chapters/two.typ"), "img/a.png");
    assert.equal(resolvePath("../../x", "chapters/two.typ"), null);
  });

  it("are written the shortest way", () => {
    assert.equal(writePath("chapters/one.typ", "main.typ"), "chapters/one.typ");
    assert.equal(writePath("img/a.png", "chapters/two.typ"), "../img/a.png");
    assert.equal(writePath("chapters/one.typ", "chapters/two.typ"), "one.typ");
    assert.equal(writePath("img/a.png", "chapters/two.typ", true), "/img/a.png");
    assert.equal(writePath("a/b/x", "a/c/d/y"), "../../b/x");
  });

  it("follow a folder that moves", () => {
    assert.equal(movedPath("chapters/one.typ", "chapters", "parts"), "parts/one.typ");
    assert.equal(movedPath("chapters2/one.typ", "chapters", "parts"), "chapters2/one.typ");
  });
});

describe("references to a file that moves", () => {
  it("name it where it is now", () => {
    assert.equal(
      update('#include "chapters/one.typ"\n', "main.typ", "chapters/one.typ", "chapters/1.typ"),
      '#include "chapters/1.typ"\n',
    );
    assert.equal(
      update('#image("../img/a.png") #image("/img/a.png")', "chapters/one.typ", "img", "media/img"),
      '#image("../media/img/a.png") #image("/media/img/a.png")',
    );
  });

  it("change in the file that moves too, if they have to", () => {
    const text = '#import "two.typ": *\n#image("/img/a.png")\n#image("../img/a.png")\n';
    assert.equal(
      update(text, "chapters/one.typ", "chapters/one.typ", "one.typ"),
      '#import "chapters/two.typ": *\n#image("/img/a.png")\n#image("img/a.png")\n',
    );
  });

  it("stay as they are otherwise", () => {
    const text = 'A "quoted" word, "missing.typ", "./refs.bib" and #include "chapters/two.typ"';
    assert.equal(update(text, "main.typ", "chapters/one.typ", "chapters/1.typ"), text);
    // Files in a folder that's renamed keep naming each other.
    assert.equal(
      update('#include "two.typ"', "chapters/one.typ", "chapters", "parts"),
      '#include "two.typ"',
    );
  });
});

describe("the strings of a file", () => {
  it("are known by what they're given to", () => {
    const text = `Prose "a.png" #image("a.png", alt: "b") // "c"
#bibliography(("one.bib", "two.bib"), style: "x.csl") \`"d"\`
#include "e.typ"
#import "f.typ": g
#pic(1, "h.png")[He said "i"] #let j = "k"
#image(width: 5cm, "l.png") #raw("m", theme: "n")`;
    const found = stringsIn(text).map(({ written, call, name, isPath }) =>
      [written, call, name, isPath].join(" "),
    );
    assert.deepEqual(found, [
      "a.png image  true",
      "b image alt false",
      "one.bib bibliography  true",
      "two.bib bibliography  true",
      "x.csl bibliography style true",
      "e.typ include  true",
      "f.typ import  true",
      "h.png pic  false",
      "k   false",
      "l.png image  true",
      "m raw  false",
      "n raw theme true",
    ]);
  });
});

describe("a file that moves", () => {
  const text = `#pic("img/a.png") #image("img/a.png") Sources are in "refs.bib".
\`\`\`typ
#image("img/a.png")
\`\`\``;

  it("keeps what isn't a path from there", () => {
    assert.equal(
      update(text, "main.typ", "main.typ", "chapters/main.typ"),
      text.replace('#image("img', '#image("../img'),
    );
  });

  it("has those that can't be changed named", () => {
    assert.deepEqual(loosePaths(text, "main.typ", FILES), ["img/a.png"]);
    const pieces = '#image("img/" + n + ".png") #image("/" + n) #image("img/a.png") #f("x")';
    assert.deepEqual(loosePaths(pieces, "main.typ", FILES), ["img/", ".png"]);
  });
});
