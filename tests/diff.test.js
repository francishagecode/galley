import assert from "node:assert/strict";
import { test } from "node:test";
import { diffWords, parseConflicts, parsePatch } from "../src/diff.js";

test("a patch is read hunk by hunk", () => {
  const hunks = parsePatch("@@ -1,2 +1,2 @@ x\n a\n-b\n+c\n@@ -9 +9 @@\n--- d\n+\n\\ No newline\n");
  assert.deepEqual(hunks[0], {
    oldStart: 1,
    newStart: 1,
    lines: [
      { type: " ", text: "a" },
      { type: "-", text: "b" },
      { type: "+", text: "c" },
    ],
  });
  assert.deepEqual(
    hunks[1].lines.map((l) => l.type + l.text),
    ["--- d", "+"],
  );
});

test("changed words are marked in a paragraph", () => {
  const { before, after } = diffWords("The quick brown fox.", "The quick red fox, too.");
  const text = (parts) => parts.map((p) => (p.changed ? `[${p.text}]` : p.text)).join("");
  assert.equal(text(before), "The quick [brown] fox.");
  assert.equal(text(after), "The quick [red] fox[, too].");
  assert.equal(diffWords("Nothing alike", "completely different words"), null);
  assert.equal(diffWords("x ".repeat(2000), "y"), null);
});

test("conflicts are taken apart, and what's put back is the file", () => {
  const text =
    "a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> side\nb\n<<<<<<< HEAD\n||||||| base\nold\n=======\nnew\n>>>>>>> side\n";
  const parts = parseConflicts(text);
  assert.deepEqual(parts, [
    "a\n",
    { ours: "mine\n", theirs: "theirs\n" },
    "b\n",
    { ours: "", theirs: "new\n" },
  ]);
  assert.deepEqual(parseConflicts("= Title\n=======\nno conflict"), [
    "= Title\n=======\nno conflict",
  ]);
  assert.equal(parseConflicts("<<<<<<< HEAD\nmine\n"), null);
  assert.deepEqual(parseConflicts("<<<<<<< a\r\nx\r\n=======\r\ny\r\n>>>>>>> b\r\n"), [
    { ours: "x\r\n", theirs: "y\r\n" },
  ]);
});
