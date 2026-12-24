// Going to a line, a heading, a page or a problem by asking for it.

import { field, showDialog } from "./dom.js";
import { quickPick } from "./ui.js";

/** `{ line, column }` (from 1) from "12", "12:5" or "12,5"; null when it's neither. */
export function parseLine(text) {
  const match = /^\s*(\d+)\s*(?:[:,\s]\s*(\d+))?\s*$/.exec(text);
  return match ? { line: Number(match[1]), column: Number(match[2] ?? 1) } : null;
}

async function askNumber({ title, label, value, parse, problem }) {
  const input = field(label, { value: String(value), inputMode: "numeric" });
  let answer;
  const ok = await showDialog({
    title,
    body: [input],
    submit: "Go",
    className: "is-small",
    onSubmit() {
      answer = parse(input.input.value);
      if (answer === null) throw new Error(problem);
    },
  });
  return ok ? answer : null;
}

/** Asks for a line of a text with `lines` of them; resolves to `{ line, column }` or null. */
export async function askLine({ line, lines }) {
  const answer = await askNumber({
    title: "Go to line",
    label: `Line, from 1 to ${lines.toLocaleString()}`,
    value: line,
    parse: parseLine,
    problem: "Type a line number, like 12, or a line and column, like 12:5.",
  });
  return answer && { ...answer, line: Math.max(1, Math.min(lines, answer.line)) };
}

/** Asks for one of `pages` pages; resolves to its number or null. */
export async function askPage({ page, pages }) {
  const answer = await askNumber({
    title: "Go to page",
    label: `Page, from 1 to ${pages.toLocaleString()}`,
    value: page,
    parse: (text) => (/^\s*\d+\s*$/.test(text) ? Number(text) : null),
    problem: "Type the number of a page.",
  });
  return answer && Math.max(1, Math.min(pages, answer));
}

/** Offers `items` of the outline; resolves to the chosen one. */
export function pickHeading(items, { selected, fileName }) {
  return quickPick({
    placeholder: "Go to heading…",
    items: items
      .filter((item) => item.type === "heading")
      .map((item) => ({
        label: `${"\u2003".repeat(item.level - 1)}${item.number ? `${item.number} ` : ""}${item.text}`,
        detail: [
          fileName && item.path && fileName(item.path),
          item.page != null && `p. ${item.page + 1}`,
        ]
          .filter(Boolean)
          .join(" · "),
        value: item,
      })),
    match: (item) => item.label.trim(),
    selected,
    empty: "No heading matches",
  });
}

/** Offers the compile's `problems` (as the engine gives them); resolves to the chosen one. */
export function pickProblem(problems) {
  const byKind = [...problems].sort(
    (a, b) => Number(b.severity === "error") - Number(a.severity === "error"),
  );
  return quickPick({
    placeholder: "Go to problem…",
    items: byKind.map((d) => ({
      label: d.message,
      detail: [d.severity, d.file && `${d.file}${d.line ? `:${d.line}` : ""}`]
        .filter(Boolean)
        .join(" · "),
      value: d,
    })),
    empty: "No problem matches",
  });
}

/**
 * The problem after (`step` 1) or before (-1) `offset` in the file `key`, going
 * round through the other files. `problems` are `{ key, from, … }`.
 */
export function nextProblem(problems, key, offset, step) {
  const files = [...new Set(problems.map((p) => p.key))].sort();
  const ordered = [...problems].sort(
    (a, b) => files.indexOf(a.key) - files.indexOf(b.key) || a.from - b.from,
  );
  if (!ordered.length) return null;
  const here = files.includes(key) ? files.indexOf(key) : -0.5;
  const rank = (p) => files.indexOf(p.key) - here || p.from - offset;
  if (step > 0) return ordered.find((p) => rank(p) > 0) ?? ordered[0];
  return ordered.findLast((p) => rank(p) < 0) ?? ordered.at(-1);
}
