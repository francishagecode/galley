// What's noted as still to be done.
import assert from "node:assert/strict";
import test from "node:test";
import { todosIn } from "../src/todos.js";

test("TODOs in comments and calls, with their lines", () => {
  const text = `= One // TODO: a source
See https://x.y/TODO and \`// TODO no\`.
/* FIXME this
 * is wrong. TODO and that */
#todo[Rewrite *all* [x] of it] TODO here is text
\`\`\`c
// TODO not this
\`\`\`
#d.inline-todo(red)[y] // XXX
#todos // TODOS
#todo[open`;
  assert.deepEqual(
    todosIn(text).map(({ line, text }) => [line, text]),
    [
      [1, "TODO: a source"],
      [3, "FIXME this is wrong."],
      [4, "TODO and that"],
      [5, "TODO: Rewrite *all* [x] of it"],
      [9, "TODO: red"],
      [9, "XXX"],
      [11, "TODO: open"],
    ],
  );
  const [first] = todosIn(text);
  assert.equal(text.slice(first.from, first.from + 4), "TODO");
  assert.deepEqual(todosIn(""), []);
});
