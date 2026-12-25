// What the text leads to: addresses, and the project's files by their paths.

import { modeAt } from "./typst-language.js";

const ADDRESS = /\bhttps?:\/\/[^\s"<>`]+|\bmailto:[^\s"<>`()[\]]+/g;

/** An address without what comes after it in a sentence, or closes what it's in. */
function trimmed(address) {
  for (;;) {
    const last = address.at(-1);
    const open = { ")": "(", "]": "[", "}": "{" }[last];
    const isOver = open
      ? address.split(last).length > address.split(open).length
      : /[.,;:!?'*_\\]/.test(last);
    if (!isOver) return address;
    address = address.slice(0, -1);
  }
}

/**
 * What's at `pos` of the text: `{ from, to, url }` for an address, `{ from, to, written }`
 * for a text in quotes in code, which may be a path, or null.
 */
export function linkAt(state, pos) {
  const { from, text } = state.doc.lineAt(pos);
  const at = pos - from;
  for (const { 0: found, index } of text.matchAll(ADDRESS)) {
    const url = trimmed(found);
    if (index <= at && at <= index + url.length) {
      return { from: from + index, to: from + index + url.length, url };
    }
  }
  if (![pos, pos + 1].some((p) => modeAt(state, Math.min(p, state.doc.length)) === "string")) {
    return null;
  }
  for (const { 0: found, index } of text.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
    if (index <= at && at <= index + found.length) {
      const written = found.slice(1, -1).replace(/\\(.)/g, "$1");
      return { from: from + index, to: from + index + found.length, written };
    }
  }
  return null;
}
