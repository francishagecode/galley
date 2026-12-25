// What mode (markup, code or math) a place in a document is in.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState } from "@codemirror/state";
import { modeForInsert, typstLanguage } from "../src/typst-language.js";

/** The mode at each | in `text`. */
function modes(text) {
  const parts = text.split("|");
  const state = EditorState.create({ doc: parts.join(""), extensions: typstLanguage });
  let pos = 0;
  return parts.slice(0, -1).map((part) => modeForInsert(state, (pos += part.length)));
}

describe("the mode for what's inserted", () => {
  it("is known between tokens", () => {
    assert.deepEqual(modes("|a |*b| c*| #let x = |\n|"), [
      ...["markup", "markup", "markup", "markup", "code", "markup"],
    ]);
    assert.deepEqual(modes("#f(a, |[x |], |) |"), ["code", "markup", "code", "markup"]);
    assert.deepEqual(modes("#{\n  let a = 1\n  |\n}|"), ["code", "markup"]);
    assert.deepEqual(modes("$ a + | $ |"), ["math", "markup"]);
    assert.deepEqual(modes("#x| |"), ["code", "markup"]);
  });

  it("is known in strings, comments and raw text", () => {
    assert.deepEqual(modes('#"a | b" // | c\n`x |` /* \n | */ |'), [
      ...["string", "comment", "raw", "comment", "markup"],
    ]);
  });
});
