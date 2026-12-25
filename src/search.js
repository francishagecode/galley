// Finding text in all of a project's files: the matching itself, without any
// of the panel (see search-panel.js).

const WORD = "[\\p{L}\\p{N}_]";

/**
 * A global RegExp for what was typed. With `regex` it's a regular expression,
 * and throws if it isn't a valid one. Returns null when there's nothing to find.
 */
export function searchPattern(query, { matchCase = false, wholeWord = false, regex = false } = {}) {
  if (!query) return null;
  const flags = `gmu${matchCase ? "" : "i"}`;
  let source = regex ? query : query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  if (wholeWord) source = `(?<!${WORD})(?:${source})(?!${WORD})`;
  return new RegExp(source, flags);
}

/** What `match` becomes: `$1`, `$<name>` and `$&` in `template` stand for parts of it. */
export function expandReplacement(match, template) {
  return template.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g, (all, what, name) => {
    if (what === "$") return "$";
    if (what === "&") return match[0];
    if (name !== undefined) return match.groups?.[name] ?? "";
    return Number(what) > 0 && Number(what) < match.length ? (match[Number(what)] ?? "") : all;
  });
}

const BEFORE = 30; // how much of a long line shows before the match
const AFTER = 120;

/**
 * The matches of `pattern` in `text`, at most `limit`: where each is (`from`,
 * `to`, and `line` from 1), the text around it, and `match` to replace it with.
 */
export function findMatches(text, pattern, limit = Infinity) {
  const found = [];
  let line = 1;
  let lineStart = 0;
  let counted = 0; // how far lines have been counted
  pattern.lastIndex = 0;
  for (let match; found.length < limit && (match = pattern.exec(text)); ) {
    if (!match[0]) {
      // It matches nothing here, over and over, so on to the next character,
      // which can be two of the string's.
      pattern.lastIndex += text.codePointAt(match.index) > 0xffff ? 2 : 1;
      continue;
    }
    const from = match.index;
    for (let at; (at = text.indexOf("\n", counted)) >= 0 && at < from; ) {
      line++;
      counted = lineStart = at + 1;
    }
    const to = from + match[0].length;
    const end = text.indexOf("\n", from);
    const lineEnd = end < 0 ? text.length : end;
    const shownTo = Math.min(to, lineEnd);
    const lead = text.slice(lineStart, from).trimStart();
    found.push({
      from,
      to,
      line,
      before: lead.length > BEFORE ? `…${lead.slice(-BEFORE)}` : lead,
      text: text.slice(from, shownTo),
      after: text.slice(shownTo, Math.min(lineEnd, shownTo + AFTER)),
      match,
    });
  }
  return found;
}
