// Keyboard shortcuts: reading them from events, and showing them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COMMANDS, createCommands } from "../src/commands.js";
import { eventKeys, formatKeys, isShortcut, splitKeys } from "../src/keys.js";

/** A keydown event for `key`, with modifiers as letters: "cs" is Ctrl+Shift. */
function press(key, modifiers = "", code = "") {
  const calls = [];
  return {
    key,
    code,
    ctrlKey: modifiers.includes("c"),
    shiftKey: modifiers.includes("s"),
    altKey: modifiers.includes("a"),
    metaKey: modifiers.includes("m"),
    getModifierState: (name) => name === "AltGraph" && modifiers.includes("g"),
    preventDefault: () => calls.push("prevented"),
    stopPropagation: () => {},
    calls,
  };
}

describe("reading shortcuts from events", () => {
  it("names letters, digits and named keys, with Shift", () => {
    assert.deepEqual(eventKeys(press("s", "c")), ["Mod+S"]);
    assert.deepEqual(eventKeys(press("P", "cs", "KeyP")), ["Mod+Shift+P"]);
    assert.equal(eventKeys(press("!", "cs", "Digit1")).at(-1), "Mod+Shift+1");
    assert.deepEqual(eventKeys(press("ArrowUp", "a")), ["Alt+ArrowUp"]);
    assert.deepEqual(eventKeys(press("F5")), ["F5"]);
  });

  it("takes other characters as what they type", () => {
    assert.deepEqual(eventKeys(press("+", "cs", "Equal")), ["Mod++"]);
    assert.deepEqual(eventKeys(press("=", "c", "Equal")), ["Mod+="]);
    assert.deepEqual(eventKeys(press("\\", "c")), ["Mod+\\"]);
  });

  it("knows a key with a digit by both things on it", () => {
    // German, where "/" is above the 7; and French, where the digits need Shift.
    assert.deepEqual(eventKeys(press("/", "cs", "Digit7")), ["Mod+/", "Mod+Shift+7"]);
    assert.deepEqual(eventKeys(press("-", "c", "Digit6")), ["Mod+-", "Mod+6"]);
    assert.deepEqual(eventKeys(press("&", "ca", "Digit1")), ["Mod+Alt+&", "Mod+Alt+1"]);
    assert.deepEqual(eventKeys(press("1", "c", "Digit1")), ["Mod+1"]);
  });

  it("finds Latin letters in other layouts", () => {
    assert.deepEqual(eventKeys(press("ы", "c", "KeyS")), ["Mod+S"]);
  });

  it("ignores modifiers on their own, and AltGr typing a character", () => {
    assert.deepEqual(eventKeys(press("Control", "c")), []);
    assert.deepEqual(eventKeys(press("@", "cag", "KeyQ")), []);
  });

  it("tells ⌘ from Ctrl on a Mac", () => {
    assert.deepEqual(eventKeys(press("s", "m"), { mac: true }), ["Mod+S"]);
    assert.deepEqual(eventKeys(press("s", "c"), { mac: true }), ["Ctrl+S"]);
  });
});

describe("showing shortcuts", () => {
  it("splits off the key, even when it's a plus", () => {
    assert.deepEqual(splitKeys("Mod++"), { modifiers: ["Mod"], key: "+" });
    assert.deepEqual(splitKeys("Mod+Shift+P"), { modifiers: ["Mod", "Shift"], key: "P" });
  });

  it("writes them as each platform does", () => {
    assert.equal(formatKeys("Mod+Shift+P"), "Ctrl+Shift+P");
    assert.equal(formatKeys("Mod+Shift+P", { mac: true }), "⇧⌘P");
    assert.equal(formatKeys("Mod++"), "Ctrl++");
    assert.equal(formatKeys(undefined), "");
  });

  it("wants a modifier, unless it's a function key", () => {
    assert.ok(isShortcut("Mod+K"));
    assert.ok(isShortcut("F5"));
    assert.ok(!isShortcut("K"));
    assert.ok(!isShortcut("Shift+K"));
  });
});

describe("commands", () => {
  const make = (overrides = {}, options = {}) => {
    const ran = [];
    const commands = createCommands({
      overrides,
      changed: () => {},
      available: () => true,
      typing: () => false,
      ...options,
    });
    commands.bind(Object.fromEntries(COMMANDS.map(({ id }) => [id, () => ran.push(id)])));
    return { commands, ran };
  };

  it("leave a shortcut the user gave to another command alone", () => {
    const { commands, ran } = make({ "format.list": ["Mod+Shift+L"] });
    assert.equal(commands.find("Mod+Shift+L"), "format.list");
    assert.deepEqual(commands.keysFor("edit.allMatches"), []);
    commands.onKeyDown(press("L", "cs", "KeyL"));
    assert.deepEqual(ran, ["format.list"]);
    commands.reset("format.list");
    assert.equal(commands.find("Mod+Shift+L"), "edit.allMatches");
  });

  it("aren't blocked by the shortcuts of a command there isn't", () => {
    const { commands } = make({ "gone.command": ["Mod+B"] });
    assert.equal(commands.find("Mod+B"), "format.bold");
  });

  it("have ids and default shortcuts of their own", () => {
    const ids = COMMANDS.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    const keys = COMMANDS.flatMap((c) => c.keys);
    assert.deepEqual(
      keys.filter((k, i) => keys.indexOf(k) !== i),
      [],
    );
    assert.deepEqual(
      keys.filter((k) => !isShortcut(k)),
      [],
    );
  });

  it("leave the Mac's own keys for moving by a word alone", () => {
    const { commands, ran } = make({}, { mac: true });
    assert.equal(commands.find("Alt+ArrowLeft"), undefined);
    const ctrl = { ctrlKey: true, preventDefault() {}, stopPropagation() {} };
    commands.onKeyDown({ key: "-", code: "Minus", ...ctrl });
    commands.onKeyDown({ key: "_", code: "Minus", shiftKey: true, ...ctrl });
    assert.deepEqual(ran, ["edit.back", "edit.forward"]);
    const ids = COMMANDS.flatMap(({ id }) => commands.keysFor(id));
    assert.equal(new Set(ids).size, ids.length);
  });

  it("run from their shortcut, which can be changed and reset", () => {
    const overrides = {};
    const { commands, ran } = make(overrides);
    commands.onKeyDown(press("s", "c"));
    assert.deepEqual(ran, ["file.save"]);

    commands.setKeys("file.save", ["Mod+K"]);
    const old = press("s", "c");
    commands.onKeyDown(old);
    commands.onKeyDown(press("k", "c"));
    assert.deepEqual(ran, ["file.save", "file.save"]);
    assert.deepEqual(old.calls, []);
    assert.deepEqual(overrides, { "file.save": ["Mod+K"] });

    commands.reset("file.save");
    assert.deepEqual(overrides, {});
    assert.equal(commands.find("Mod+S"), "file.save");
  });

  it("run from the character typed before the digit on its key", () => {
    const { commands, ran } = make();
    commands.onKeyDown(press("/", "cs", "Digit7")); // German
    commands.onKeyDown(press("-", "c", "Digit6")); // French, as the next two
    commands.onKeyDown(press("&", "ca", "Digit1"));
    commands.onKeyDown(press("à", "c", "Digit0"));
    assert.deepEqual(ran, ["edit.comment", "view.zoomOut", "format.h1", "view.zoomReset"]);
    // What's recorded is what pressing it does.
    const recorded = [];
    commands.record((keys) => recorded.push(keys));
    commands.onKeyDown(press("/", "cs", "Digit7"));
    commands.onKeyDown(press("(", "cs", "Digit8"));
    assert.deepEqual(recorded, ["Mod+/", "Mod+Shift+8"]);
  });

  it("leave Option to type characters on a Mac", () => {
    const { commands } = make({}, { mac: true });
    const typed = COMMANDS.flatMap(({ id }) => commands.keysFor(id)).filter((keys) => {
      const { modifiers, key } = splitKeys(keys);
      return key.length === 1 && modifiers.includes("Alt") && !/Mod|Ctrl/.test(modifiers.join());
    });
    assert.deepEqual(typed, []);
  });

  it("leave keys to what goes before them", () => {
    const { commands, ran } = make({}, { taken: (event) => event.key === "e" });
    const taken = press("e", "c");
    commands.onKeyDown(taken);
    commands.onKeyDown(press("s", "c"));
    assert.deepEqual(ran, ["file.save"]);
    assert.deepEqual(taken.calls, []);
  });

  it("leave the keys of text commands to the field being typed in", () => {
    const { commands, ran } = make({}, { typing: () => true });
    const bold = press("b", "c");
    commands.onKeyDown(bold);
    commands.onKeyDown(press("s", "c"));
    assert.deepEqual(ran, ["file.save"]);
    assert.deepEqual(bold.calls, []);
  });
});
