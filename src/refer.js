// Referring to a heading, a figure, an equation or a source, picked by what it
// says rather than by its label. What has no label yet gets one.

import { fuzzyScore, quickPick } from "./ui.js";

// How labels start for each kind of thing, unless the document has its own way.
const STARTS = { heading: "sec", figure: "fig", table: "tab", equation: "eq" };
const NAMES = {
  ...{ heading: "Section", figure: "Figure", table: "Table" },
  ...{ equation: "Equation", source: "Source", other: "Label" },
};

const MAX_LABEL = 40;

/** `text` as a label could have it: "Größe & Form" is "grosse-form". */
export function slug(text) {
  const words = text
    .replaceAll("ß", "ss")
    .normalize("NFKD")
    // Only Latin letters stay the same without their marks.
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu);
  let slug = "";
  for (const word of words ?? []) {
    if (slug && slug.length + word.length >= MAX_LABEL) break;
    slug += `${slug && "-"}${word}`;
  }
  return slug.slice(0, MAX_LABEL);
}

/**
 * A label for `target` that none of `targets` has. It starts like those of its
 * kind do: `fig:`, `fig-` or with nothing, whatever most of them have.
 */
export function newLabel(target, targets) {
  const labels = targets.filter((it) => it.label && it.kind !== "source");
  const same = labels.filter((it) => it.kind === target.kind);
  const starts = Map.groupBy(same, ({ label }) => /^\p{L}+[:_.-]/u.exec(label)?.[0] ?? "");
  const [most] = [...starts].sort(([, a], [, b]) => b.length - a.length);
  // Without any of its kind, at least the same sign as the others have.
  const sign = labels.map(({ label }) => /^(?:sec|fig|tab|tbl|eq)([:_.-])/.exec(label)?.[1]);
  const usual = `${STARTS[target.kind]}${sign.find(Boolean) ?? ":"}`;
  // Words like "first-" and "second-" aren't a way to start labels.
  const own = most && (most[0] === "" || most[1].length > 1 || most[0] === usual);
  const start = own ? most[0] : usual;

  const taken = new Set(targets.map((it) => it.label));
  const name = start + (slug(target.text) || (start ? "1" : STARTS[target.kind]));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`;
}

/** Whether `<label>` and `@label` can be written; `label("…")` works for any. */
const isPlain = (label) =>
  /^[\p{L}\p{N}_](?:[\p{L}\p{N}\p{M}_:.-]*[\p{L}\p{N}\p{M}_-])?$/u.test(label);

/**
 * What to write to refer to `target`. `mode` is as `modeAt` has it, `before` and
 * `after` the text around the place, and `selected` what's replaced.
 */
export function referenceTo(target, { mode, before = "", after = "", selected = "" }) {
  const { label, kind, text, numbered } = target;
  const code = isPlain(label) ? `<${label}>` : `label(${JSON.stringify(label)})`;
  const hash = mode === "code" ? "" : "#";
  if (mode === "code" && /\b(?:ref|link|cite|locate|query)\(\s*$/.test(before)) return code;
  // Unless the label would go on with what comes after.
  const short = mode === "markup" && isPlain(label) && !/^(?:[.:]*[\p{L}\p{N}_-]|\[)/u.test(after);
  if (kind === "source") {
    const cite = short ? `@${label}` : `${hash}cite(${code})`;
    return selected ? `${selected} ${cite}` : cite;
  }
  if (selected || !numbered) {
    const shown = selected || escapeMarkup(text) || label;
    return `${hash}link(${code})[${shown}]`;
  }
  return short ? `@${label}` : `${hash}ref(${code})`;
}

const escapeMarkup = (text) =>
  text
    .replace(/[\\#$*_`[\]@<>~]|\/(?=\/)/g, "\\$&")
    // At the start, these would make it a list, a heading or a term.
    .replace(/^[-+=/](?=[\s=]|$)/, "\\$&")
    .replace(/^(\d+)\.(?=\s|$)/, "$1\\.");

/** Offers `targets` (see `list` in engine/src/refer.rs); resolves to one. */
export function pickReference(targets) {
  return quickPick({
    placeholder: "Refer to a section, a figure or a source…",
    items: targets.map((target) => {
      const { kind, label, text, page } = target;
      const about = [NAMES[kind], label, page != null && `page ${page + 1}`];
      return { label: text || label, detail: about.filter(Boolean).join(" · "), value: target };
    }),
    score: (query, { value }) => referenceScore(query, value),
    empty: targets.length ? "Nothing matches" : "There's nothing to refer to yet",
  });
}

/** How well a target fits what's typed: its text or its label, words before letters. */
export function referenceScore(query, { text, label, kind }) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = `${NAMES[kind]} ${label ?? ""} ${text}`.toLowerCase();
  if (words.every((word) => all.includes(word))) return 1000 - all.indexOf(words[0] ?? "") / 100;
  return Math.max(fuzzyScore(query, text), fuzzyScore(query, label ?? ""));
}
