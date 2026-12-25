import assert from "node:assert/strict";
import { test } from "node:test";
import { fuzzyScore } from "../src/ui.js";

test("the palette finds things by some of their letters, the best first", () => {
  const best = (query, ...texts) =>
    texts
      .map((text) => [fuzzyScore(query, text), text])
      .filter(([score]) => score >= 0)
      .sort((a, b) => b[0] - a[0])
      .map(([, text]) => text);
  assert.deepEqual(best("ch2", "chapters/02-end.typ", "main.typ"), ["chapters/02-end.typ"]);
  // It makes no difference where in the text the word is.
  assert.equal(
    best("format doc", "Format Code Block", "Edit Format Document")[0],
    "Edit Format Document",
  );
  assert.equal(best("intro", "in the room", "introduction")[0], "introduction");
  // How a name begins comes before the first letters of its words.
  assert.equal(best("ma", "my-article.typ", "main.typ")[0], "main.typ");
  assert.equal(best("th", "to-home.typ", "theme.typ")[0], "theme.typ");
  assert.equal(best("in", "images/notes.typ", "intro.typ")[0], "intro.typ");
  assert.equal(fuzzyScore("", "anything"), 0);
  assert.equal(fuzzyScore("xyz", "main.typ"), -1);
});
