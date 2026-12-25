import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { diffWords, parseConflicts, parsePatch, textChanges } from "../src/diff.js";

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

describe("the changes between two texts", () => {
  const apply = (text, changes) =>
    changes.reduceRight((t, { from, to, insert }) => t.slice(0, from) + insert + t.slice(to), text);

  it("are as few as they can be", () => {
    assert.deepEqual(textChanges("same\n", "same\n"), []);
    assert.deepEqual(textChanges("#let   f(a,b)=a\n", "#let f(a, b) = a\n").length, 4);
    assert.deepEqual(textChanges("a\nb\nc\n", "a\nc\n"), [{ from: 2, to: 4, insert: "" }]);
    assert.deepEqual(textChanges("a\nc", "a\nb\nc"), [{ from: 2, to: 2, insert: "b\n" }]);
  });

  it("make one of the other", () => {
    // Any order of a few lines, all alike enough to be mixed up.
    const lines = ["= One", "= One two", "", "x + y", "x+y", "ü  “é”", "One"];
    let seed = 7;
    const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const text = () =>
      Array.from({ length: next(9) }, () => lines[next(lines.length)]).join("\n") +
      (next(2) ? "\n" : "");
    for (let i = 0; i < 500; i++) {
      const [a, b] = [text(), text()];
      const changes = textChanges(a, b);
      assert.equal(apply(a, changes), b, JSON.stringify([a, b]));
      assert.ok(changes.every((c, k) => !k || changes[k - 1].to <= c.from));
    }
  });

  it("don't take forever for long ones", () => {
    const many = (word) => Array.from({ length: 20_000 }, (_, i) => `${word} ${i}\n`).join("");
    assert.equal(apply(many("a"), textChanges(many("a"), many("b"))), many("b"));
  });
});
