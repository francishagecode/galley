/**
 * Moving a document's sections around, and changing their level. A section is a
 * heading with everything up to the next one of its level or above. (Tested in
 * tests/sections.test.js; the outline and main.js use it.)
 */

import { topHeadings } from "./typst-language.js";

/** The sections of `doc` (CodeMirror's text) in order: `{ from, to, level }`. */
export function sectionsOf(doc) {
  const headings = topHeadings(doc.iterLines());
  return headings.map(({ from, level }, i) => {
    const next = headings.slice(i + 1).find((other) => other.level <= level);
    return { from, to: next?.from ?? doc.length, level };
  });
}

/** The index of the innermost section `pos` is in; -1 before the first. */
export function sectionAt(sections, pos) {
  return sections.findLastIndex(({ from }) => from <= pos);
}

/**
 * Where section `index` can go: before headings of its level or above, so that it
 * doesn't come between another heading and what's under it, or at the end. One in
 * a chapter doesn't go before the first chapter.
 */
export function placesFor(sections, index, end) {
  const { from, to, level } = sections[index];
  const starts = sections.filter((other) => other.level <= level).map((other) => other.from);
  const chapter = sections.findIndex((other) => other.level < level);
  const first = chapter >= 0 && chapter < index ? sections[chapter].from : -1;
  return [...starts, end].filter((at) => at > first && (at < from || at > to));
}

/** Where to move section `index` to have it one up (`by` -1) or down (1); null if it can't. */
export function placeBeside(sections, index, by) {
  const { from, to, level } = sections[index];
  if (by < 0) {
    const before = sections.slice(0, index).findLast((other) => other.level <= level);
    return before?.level === level ? before.from : null;
  }
  const after = sections.find((other) => other.from === to && other.from > from);
  return after?.level === level ? after.to : null;
}

// Between sections there may be blank lines and page breaks.
const BETWEEN = /^\s*(#(pagebreak|colbreak)\([^()]*\)\s*)?$/;

/** Where what's written before `pos` (the start of a line, or the end) ends. */
function endBefore(doc, pos) {
  let line = doc.lineAt(pos);
  if (pos === line.from) {
    if (line.number === 1) return 0;
    line = doc.line(line.number - 1);
  }
  while (BETWEEN.test(line.text)) {
    if (line.number === 1) return 0;
    line = doc.line(line.number - 1);
  }
  return line.to;
}

/** Where a section's own text is, without the space and page breaks after it. */
export const ownText = (doc, { from, to }) => ({ from, to: endBefore(doc, to) });

/**
 * Moves section `index` to `at`, one of `placesFor`. Gives `{ changes, from }`,
 * with where it starts afterwards.
 *
 * What's between sections stays between them: blank lines, and the page break
 * before each chapter. A section that passes a heading above its own level leaves
 * that heading what's before it.
 */
export function moveSection(doc, sections, index, at) {
  const { from, to, level } = sections[index];
  const text = (a, b) => doc.sliceString(a, b);
  const apart = (between) => (between.includes("\n") ? between : "\n\n");
  const end = endBefore(doc, to);
  const own = text(from, end);

  if (at > to) {
    const before = endBefore(doc, from);
    const passed = sections.find((other) => other.from === to);
    const last = endBefore(doc, at); // of what it goes past
    if (passed.level < level && before > 0) {
      const gap = apart(text(before, from));
      return {
        changes: [
          { from: before, to: end },
          { from: last, insert: gap + own },
        ],
        from: last - (end - before) + gap.length,
      };
    }
    const gap = apart(text(end, to));
    return {
      changes: [
        { from, to },
        { from: last, insert: gap + own },
      ],
      from: last - (to - from) + gap.length,
    };
  }

  const before = endBefore(doc, at);
  const last = endBefore(doc, from);
  const gap = apart(text(last, from));
  const passed = sections.find((other) => other.from === at);
  const taken = { from: last, to: end };
  if (passed.level < level && before > 0) {
    return { changes: [{ from: before, insert: gap + own }, taken], from: before + gap.length };
  }
  return {
    changes: [{ from: at, insert: own + (passed.level < level ? "\n\n" : gap) }, taken],
    from: at,
  };
}

/** Changes that put section `index` and all under it a level up (`by` -1) or down; null if it can't. */
export function changeLevel(doc, sections, index, by) {
  const { from, to, level } = sections[index];
  const inside = sections.filter((other) => other.from >= from && other.from < to);
  if (level + by < 1 || inside.some((other) => other.level + by > 6)) return null;
  return inside.map((section) => {
    const at = section.from + /^\s*/.exec(doc.lineAt(section.from).text)[0].length;
    return by < 0 ? { from: at, to: at + 1 } : { from: at, insert: "=" };
  });
}
