// Which match on the pages to go to first.
import assert from "node:assert/strict";
import { it } from "node:test";
import { matchFrom } from "../src/find-preview.js";

const at = (page, y) => ({ page, rects: [[20, y, 30, 10]] });

it("starts from what's in view, and goes round", () => {
  const matches = [at(0, 50), at(1, 20), at(1, 300), at(4, 10)];
  assert.equal(matchFrom(matches, { page: 0, y: 0 }), 0);
  assert.equal(matchFrom(matches, { page: 0, y: 51 }), 0); // as good as there
  assert.equal(matchFrom(matches, { page: 0, y: 60 }), 1);
  assert.equal(matchFrom(matches, { page: 2, y: 0 }), 3);
  assert.equal(matchFrom(matches, { page: 4, y: 100 }), 0);
  assert.equal(matchFrom([], { page: 4, y: 100 }), 0);
});
