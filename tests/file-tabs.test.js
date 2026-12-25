import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { movedTab, neighbor, tabNames, withTab } from "../src/file-tabs.js";

describe("tabs", () => {
  it("come after the one that's open", () => {
    assert.deepEqual(withTab(["a", "b"], "c", "a"), ["a", "c", "b"]);
    assert.deepEqual(withTab(["a", "b"], "c", "b"), ["a", "b", "c"]);
    assert.deepEqual(withTab(["a", "b"], "c"), ["a", "b", "c"]);
    assert.deepEqual(withTab(["a", "b"], "a", "b"), ["a", "b"]);
    assert.deepEqual(withTab([], "a"), ["a"]);
  });

  it("move to where another one is", () => {
    assert.deepEqual(movedTab(["a", "b", "c"], "a", "c"), ["b", "c", "a"]);
    assert.deepEqual(movedTab(["a", "b", "c"], "c", "a"), ["c", "a", "b"]);
    assert.deepEqual(movedTab(["a", "b", "c"], "a", "b"), ["b", "a", "c"]);
    assert.deepEqual(movedTab(["a"], "a", "x"), ["a"]);
  });

  it("leave the next one open, or the one before", () => {
    assert.equal(neighbor(["a", "b", "c"], "b"), "c");
    assert.equal(neighbor(["a", "b", "c"], "c"), "b");
    assert.equal(neighbor(["a"], "a"), undefined);
  });

  it("say their folder where the name alone doesn't tell", () => {
    assert.deepEqual(tabNames(["main.typ", "one/a.typ", "two/a.typ", "x/one/a.typ"]), [
      { name: "main.typ", folder: "" },
      { name: "a.typ", folder: "one" },
      { name: "a.typ", folder: "two" },
      { name: "a.typ", folder: "x/one" },
    ]);
    assert.deepEqual(tabNames(["a.typ", "one/a.typ"]), [
      { name: "a.typ", folder: "" },
      { name: "a.typ", folder: "one" },
    ]);
  });
});
