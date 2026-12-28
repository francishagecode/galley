// The settings: reading what was stored, and files of them; and the snippets.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  completeSettings,
  DEFAULT_SETTINGS,
  fontFamilyOf,
  fontNameOf,
  LIMITS,
  readSettingsFile,
  settingsFile,
} from "../src/preferences.js";
import { isSnippetName, snippetTemplate } from "../src/snippets.js";

describe("the settings", () => {
  it("are as they come when nothing usable is stored", () => {
    for (const stored of [null, undefined, 3, "x", []]) {
      assert.deepEqual(completeSettings(stored), DEFAULT_SETTINGS);
    }
    assert.notEqual(completeSettings(null).shortcuts, DEFAULT_SETTINGS.shortcuts);
  });

  it("keep what makes sense and leave out the rest", () => {
    const s = completeSettings({
      uiVersion: 3,
      fontSize: 400,
      tabSize: "4",
      wordWrap: false,
      previewUpdate: "never",
      pageColors: "dark",
      madeUp: 1,
      shortcuts: { "file.save": ["Mod+S"], bad: "Mod+B", worse: [1] },
      snippets: [{ name: "a", text: "b", extra: 1 }, { name: 1 }, null],
    });
    assert.equal(s.fontSize, LIMITS.fontSize[1]);
    assert.equal(s.tabSize, DEFAULT_SETTINGS.tabSize);
    assert.equal(s.wordWrap, false);
    assert.equal(s.previewUpdate, "typing");
    assert.equal(s.pageColors, "dark");
    assert.ok(!("madeUp" in s));
    assert.deepEqual(s.shortcuts, { "file.save": ["Mod+S"] });
    assert.deepEqual(s.snippets, [{ name: "a", text: "b" }]);
  });

  it("move on from old defaults once", () => {
    assert.equal(completeSettings({ theme: "carbon" }).theme, DEFAULT_SETTINGS.theme);
    assert.equal(completeSettings({ theme: "carbon", uiVersion: 3 }).theme, "carbon");
    assert.equal(completeSettings({ theme: "mariana", uiVersion: 2 }).theme, "mariana");
    assert.equal(completeSettings({ fileTabs: false, uiVersion: 3 }).fileTabs, true);
    assert.equal(completeSettings({ fileTabs: false, uiVersion: 4 }).fileTabs, false);
  });

  it("go to a file and back, but for this computer's window", () => {
    const mine = { ...DEFAULT_SETTINGS, fontSize: 18, sidebarWidth: 300, theme: "paper" };
    const text = settingsFile(mine);
    assert.deepEqual(JSON.parse(text), { galley: "settings", fontSize: 18, theme: "paper" });
    const there = { ...DEFAULT_SETTINGS, sidebarWidth: 222, tabSize: 8 };
    const read = readSettingsFile(text, there);
    assert.deepEqual([read.fontSize, read.theme, read.sidebarWidth, read.tabSize], [18, "paper", 222, 2]); // prettier-ignore
    assert.throws(() => readSettingsFile("{}", there), /Galley/);
    assert.throws(() => readSettingsFile("no", there), /settings file/);
  });

  it("name fonts safely", () => {
    assert.equal(fontFamilyOf("Iosevka Term"), "'Iosevka Term', ui-monospace, monospace");
    assert.equal(fontFamilyOf("x'; } body {"), "'x  body', ui-monospace, monospace");
    assert.equal(fontFamilyOf("  "), DEFAULT_SETTINGS.fontFamily);
    assert.equal(fontNameOf(DEFAULT_SETTINGS.fontFamily), "JetBrains Mono");
  });
});

describe("snippets", () => {
  it("only have ${…} as places to fill in", () => {
    assert.equal(snippetTemplate("#theorem[${what}]"), "#theorem[${what}]");
    assert.equal(snippetTemplate("#{ let x = ${} }"), "#\\{ let x = ${} \\}");
    assert.equal(snippetTemplate("$ {a} $ ${b}"), "$ \\{a\\} $ ${b}");
  });

  it("go around what's selected", () => {
    assert.equal(snippetTemplate("#a(${x})[${selection}]", "it {}"), "#a(${x})[it \\{\\}]");
    assert.equal(snippetTemplate("#a(${x})[${y}]", "it"), "#a(it)[${y}]");
    assert.equal(snippetTemplate("#a[\n  ${selection}\n]", "b\n\n  c"), "#a[\n  b\n\n    c\n]");
    assert.equal(snippetTemplate("#a[${selection}]"), "#a[${}]");
    assert.equal(snippetTemplate("#a", "b"), "#a");
  });

  it("are called by one word", () => {
    assert.ok(isSnippetName("thm-2") && isSnippetName("größe"));
    assert.ok(!isSnippetName("a b") && !isSnippetName(""));
  });
});
