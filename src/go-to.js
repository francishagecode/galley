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
 * Offers the places a name or label is used (`found`, as the engine describes
 * it); resolves to the chosen one. `fileName(path)` is what a file is shown as.
 */
export function pickUse({ name, uses }, fileName) {
  return quickPick({
    placeholder: `${uses.length} ${uses.length === 1 ? "use" : "uses"} of ${name}`,
    items: uses.map((use) => ({
      label: use.text,
      detail: `${use.path ? `${fileName(use.path)}:` : "line "}${use.line}${use.defines ? " · defined here" : ""}`,
      value: use,
    })),
    empty: "No use matches",
  });
}

/** Offers `todos` (`{ path, line, text }`); resolves to the chosen one. */
export function pickTodo(todos, fileName) {
  return quickPick({
    placeholder: `${todos.length} ${todos.length === 1 ? "thing" : "things"} to do`,
    items: todos.map((it) => ({
      label: it.text,
      detail: `${it.path ? `${fileName(it.path)}:` : "line "}${it.line}`,
      value: it,
    })),
    empty: "Nothing matches",
  });
}

/** Asks for another name for `found`; `rename(name)` makes the change, or throws why not. */
export function askNewName({ name, kind, uses }, rename) {
  const files = new Set(uses.map(({ path }) => path)).size;
  const input = field("New name", { value: name });
  return showDialog({
    title: `Rename ${kind === "label" ? "label" : ""} “${name}”`.replace("  ", " "),
    intro: `It's written in ${uses.length} ${uses.length === 1 ? "place" : "places"}${files > 1 ? ` in ${files} files` : ""}, which all change. You can undo it in each file.`,
    body: [input],
    submit: "Rename",
    async onSubmit() {
      const to = input.input.value.trim();
      if (!to) throw new Error("Give it a name.");
      return to === name || rename(to);
    },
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
