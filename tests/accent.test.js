// Shades that go with an accent color.
import assert from "node:assert/strict";
import { it } from "node:test";
import { accentShades, contrast, isColor, surroundings } from "../src/accent.js";
import { completeSettings } from "../src/preferences.js";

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

it("makes panels and fainter text that go with a background and text", () => {
  for (const [background, text] of [
    ["#101820", "#f0f0e8"],
    ["#fbf3e4", "#332b20"],
  ]) {
    const around = surroundings({ background, text }, {});
    assert.ok(Object.values(around).every(isColor));
    for (const name of ["--bg-sidebar", "--bg-elev", "--bg-elev-2"]) {
      assert.ok(contrast(around["--fg-dim"], around[name]) >= 4.5, `dim text on ${name}`);
      assert.ok(contrast(around["--fg-faint"], around[name]) >= 3, `faint text on ${name}`);
    }
  }
  // Only one of them, and the theme has the other.
  const theme = { background: "#ffffff", text: "#000000" };
  assert.deepEqual(Object.keys(surroundings({ text: "#330000" }, theme)), [
    "--syn-emph",
    "--fg-dim",
    "--fg-faint",
  ]);
  assert.deepEqual(surroundings({ heading: "#330000" }, theme), {});
});

it("keeps only colors there are", () => {
  const kept = completeSettings({
    themeColors: { paper: { heading: "#aa3333", nose: "#ffffff", text: "red" }, x: null },
  });
  assert.deepEqual(kept.themeColors, { paper: { heading: "#aa3333" }, x: {} });
  assert.deepEqual(completeSettings({ themeColors: [1] }).themeColors, { 0: {} });
  assert.deepEqual(completeSettings({ themeColors: "a" }).themeColors, {});
});
