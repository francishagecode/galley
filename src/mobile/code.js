// Reading Typst calls out of the text, as far as editing them in a form needs:
// where a call's brackets end, and what its arguments are.

const OPEN = { "(": ")", "[": "]", "{": "}" };

/** Skips a string, comment or raw span starting at `i`; `i` itself if none does. */
function skipOpaque(text, i, inContent) {
  const two = text.slice(i, i + 2);
  if (text[i] === "\\") return Math.min(text.length, i + 2);
  if (text[i] === '"' && !inContent) {
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === '"') return j + 1;
    }
    return text.length;
  }
  if (text[i] === "`") {
    const ticks = /^`+/.exec(text.slice(i))[0];
    if (ticks.length === 2) return i + 2;
    const end = text.indexOf(ticks, i + ticks.length);
    return end < 0 ? text.length : end + ticks.length;
  }
  if (two === "//" && text[i - 1] !== ":") {
    const end = text.indexOf("\n", i);
    return end < 0 ? text.length : end;
  }
  if (two === "/*") {
    const end = text.indexOf("*/", i);
    return end < 0 ? text.length : end + 2;
  }
  return i;
}

/** Where the bracket opened at `open` closes (the closing one's index), or -1. */
export function closingBracket(text, open) {
  const stack = [OPEN[text[open]]];
  for (let i = open + 1; i < text.length; ) {
    const next = skipOpaque(text, i, stack.at(-1) === "]");
    if (next !== i) {
      i = next;
      continue;
    }
    const ch = text[i];
    if (OPEN[ch]) stack.push(OPEN[ch]);
    else if (ch === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return i;
    }
    i++;
  }
  return -1;
}

/** The arguments in `text` (what's between a call's parentheses), trimmed. */
export function splitArguments(text) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < text.length; ) {
    const next = skipOpaque(text, i, false);
    if (next !== i) {
      i = next;
      continue;
    }
    if (OPEN[text[i]]) {
      const end = closingBracket(text, i);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (text[i] === ",") {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  const last = text.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

/**
 * The innermost call of `name` around `pos`: `{ from, to, open, close }`, where
 * `from` includes a `#`, and `open` and `close` are its parentheses.
 */
export function callAround(text, name, pos) {
  const pattern = new RegExp(`#?\\b${name.replace(".", "\\.")}\\(`, "g");
  let found = null;
  for (const match of text.matchAll(pattern)) {
    if (match.index > pos) break;
    if (/[\w.-]/.test(text[match.index - 1] ?? "")) continue;
    const open = match.index + match[0].length - 1;
    const close = closingBracket(text, open);
    if (close >= 0 && pos <= close + 1) {
      found = { from: match.index, to: close + 1, open, close };
    }
  }
  return found;
}
