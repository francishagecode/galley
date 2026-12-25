// The colors written in a text.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { colorsIn } from "../src/swatches.js";

const colors = (text) =>
  colorsIn(text).map(({ from, to, hex }) => [text.slice(from, to), hex].join(" → "));

describe("colors", () => {
  it("are found as they're written", () => {
    assert.deepEqual(colors('fill: rgb("#FF8800"), rgb( "0af" ), rgb("#0af8")'), [
      'rgb("#FF8800") → ff8800',
      'rgb( "0af" ) → 00aaff',
      'rgb("#0af8") → 00aaff88',
    ]);
    assert.deepEqual(colors("rgb(255, 0, 50%) rgb(1,2,3,50%) luma(20%) luma(255)"), [
      "rgb(255, 0, 50%) → ff0080",
      "rgb(1,2,3,50%) → 01020380",
      "luma(20%) → 333333",
      "luma(255) → ffffff",
    ]);
  });

  it("aren't something else", () => {
    assert.deepEqual(
      colors('rgb("#12345") my-rgb("#123456") rgb(x, 1, 2) color.rgb("#123") rgb()'),
      [],
    );
  });
});
