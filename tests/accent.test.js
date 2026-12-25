// Shades that go with an accent color.
import assert from "node:assert/strict";
import { it } from "node:test";
import { accentShades, contrast, isColor } from "../src/accent.js";

it("gives shades that can be read, whatever the color", () => {
  assert.equal(Math.round(contrast("#000000", "#ffffff")), 21);
  for (const background of ["#141518", "#ffffff", "#fdf6e3", "#1b1c20"]) {
    for (const color of ["#ffee00", "#000000", "#ffffff", "#1b4ed8", "#ff0000", "#777777"]) {
      const { text, on } = accentShades(color, background);
      assert.ok(contrast(text, background) >= 4.5, `${color} on ${background}: ${text}`);
      assert.ok(contrast(on, color) >= 3, `${on} on ${color}`);
    }
  }
  assert.equal(accentShades("#1b4ed8", "#ffffff").text, "#1b4ed8");
  assert.equal(accentShades("#ffee00", "#141518").on, "#16171a");
});

it("knows colors", () => {
  assert.ok(isColor("#A1b2c3"));
  for (const no of ["", "red", "#fff", "#12345g", null]) assert.ok(!isColor(no));
});
