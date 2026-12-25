// Keyboard shortcuts as text: "Mod+Shift+P", where Mod is Ctrl, or ⌘ on a Mac.
// Nothing here touches the page, so it's tested in Node (tests/keys.test.js).

const MODIFIERS = ["Mod", "Ctrl", "Alt", "Shift", "Meta"];
const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"]);

const NAMES = { " ": "Space", Esc: "Escape", Del: "Delete" };

/**
 * What the key of a keydown event can be called, without its modifiers. Letters
 * are uppercase; other characters are what they type ("?", not Shift+/), so a
 * shortcut works wherever the key is. One with a digit on it is that digit too:
 * "/" is Shift+7 on a German keyboard, and "&" is 1 on a French one.
 */
function baseKeys(e) {
  if (e.key.length !== 1) return [NAMES[e.key] ?? e.key];
  if (e.key === " ") return ["Space"];
  const digit = /^Digit(\d)$/.exec(e.code ?? "")?.[1];
  if (digit && e.key !== digit) return [e.key.toUpperCase(), digit];
  // In a layout without Latin letters, the key that has the letter on it.
  const letter = /^Key([A-Z])$/.exec(e.code ?? "");
  if (letter && e.key.charCodeAt(0) > 127) return [letter[1]];
  return [e.key.toUpperCase()];
}

/**
 * The shortcuts a keydown event can stand for, the likeliest first. None for
 * one that's no shortcut: a modifier on its own, or AltGr typing a character.
 */
export function eventKeys(e, options) {
  if (!e.key || MODIFIER_KEYS.has(e.key) || e.key === "Dead" || e.key === "Process") return [];
  if (e.getModifierState?.("AltGraph")) return [];
  return baseKeys(e).map((key) => withModifiers(e, key, options));
}

function withModifiers(e, key, { mac = false } = {}) {
  const parts = [];
  if (mac ? e.metaKey : e.ctrlKey) parts.push("Mod");
  if (mac && e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  // Shift is part of what "?" or "+" is, but not of a letter, digit or named key.
  if (e.shiftKey && (key.length > 1 || /[\p{L}\p{N}]/u.test(key))) parts.push("Shift");
  if (!mac && e.metaKey) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

/** `keys` split into its modifiers and its key ("Mod++" is Mod and "+"). */
export function splitKeys(keys) {
  const modifiers = [];
  let rest = keys;
  for (;;) {
    const found = MODIFIERS.find((m) => rest.startsWith(`${m}+`) && rest.length > m.length + 1);
    if (!found) return { modifiers, key: rest };
    modifiers.push(found);
    rest = rest.slice(found.length + 1);
  }
}

/**
 * Whether `keys` can be a shortcut: a plain letter would stop it from being
 * typed, so it needs a modifier, or to be a function key.
 */
export function isShortcut(keys) {
  const { modifiers, key } = splitKeys(keys);
  if (/^F\d{1,2}$/.test(key)) return true;
  return modifiers.some((m) => m !== "Shift");
}

const MAC_SYMBOLS = {
  ...{ Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" },
  ...{ ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" },
  ...{ Enter: "↩", Escape: "⎋", Backspace: "⌫", Delete: "⌦", Tab: "⇥" },
};
const SYMBOLS = {
  ...{ Mod: "Ctrl", Meta: "Super" },
  ...{ ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Escape: "Esc" },
};

/** `keys` as they're shown: "Ctrl+Shift+P", or "⇧⌘P" on a Mac. */
export function formatKeys(keys, { mac = false } = {}) {
  if (!keys) return "";
  const { modifiers, key } = splitKeys(keys);
  const name = (part) => (mac ? MAC_SYMBOLS : SYMBOLS)[part] ?? (part === "-" ? "−" : part);
  if (!mac) return [...modifiers, key].map(name).join("+");
  const order = ["Ctrl", "Alt", "Shift", "Mod"];
  modifiers.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...modifiers, key].map(name).join("");
}
