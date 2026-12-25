// The line along the bottom: problems, where the cursor is, how much is
// written, and which page shows. Each is a button for what goes with it.

import { h } from "./dom.js";
import { plainHeading } from "./outline.js";
import { quickPick } from "./ui.js";

const count = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** What's said of a document of `words` that should get to `goal`. */
function goalLabel(words, goal) {
  const left = goal - words;
  const rest = left > 0 ? `${left.toLocaleString()} to go` : "reached";
  return { share: `${Math.floor((words / goal) * 100)}%`, rest };
}

/**
 * What's said about the words of a file, its selection and the whole document,
 * which should have `goal` words, if that's set.
 */
export function wordsLabel({ file, selection, document } = {}, goal = 0) {
  if (!file) return { text: "", title: "" };
  const whole = document && document.words !== file.words ? document : null;
  const parts = [count(file.words, "word")];
  if (selection?.words) parts[0] = `${selection.words.toLocaleString()} of ${parts[0]}`;
  if (whole) parts.push(`${whole.words.toLocaleString()} in all`);
  const { share, rest } = goal ? goalLabel((document ?? file).words, goal) : {};
  if (share) parts.push(share);
  const title = [
    selection?.words &&
      `Selected: ${count(selection.words, "word")}, ${count(selection.characters, "character")}`,
    `This file: ${count(file.words, "word")}, ${count(file.characters, "character")}`,
    whole && `The document: ${count(whole.words, "word")}, ${count(whole.characters, "character")}`,
    share && `The goal: ${count(goal, "word")}, ${rest}`,
    "Characters are without spaces. Code and math don't count.",
  ];
  return { text: parts.join(" · "), title: title.filter(Boolean).join("\n") };
}

/**
 * The document's `sections` (see `sections` in engine/src/ide.rs), each with the
 * words of those under it as well.
 */
export function wordsBySection(sections) {
  const all = sections.reduce((sum, { words }) => sum + words, 0);
  const counted = sections.map((section, i) => {
    let { words } = section;
    for (const under of sections.slice(i + 1)) {
      if (!section.level || under.level <= section.level) break;
      words += under.words;
    }
    return { ...section, words, share: all ? words / all : 0 };
  });
  return { all, sections: counted.filter(({ level, words }) => level || words) };
}

/** Lists the document's sections by how much is in them; resolves to the chosen one. */
export function pickSection(sections, goal) {
  const { all, sections: counted } = wordsBySection(sections);
  const { share, rest } = goal ? goalLabel(all, goal) : {};
  return quickPick({
    placeholder: `${count(all, "word")}${share ? `, ${share} of the goal: ${rest}` : ""}`,
    items: counted.map((section) => {
      const { level, heading, words, share } = section;
      const indent = "\u2003".repeat(Math.max(0, level - 1));
      return {
        label: level ? indent + plainHeading(heading) : "Before the first heading",
        detail: `${count(words, "word")} · ${Math.round(share * 100)}%`,
        value: section,
      };
    }),
    match: (item) => item.label.trim(),
    empty: "No heading matches",
  });
}

/** `run(command)` runs a command (see commands.js) for the part that was clicked. */
export function createStatusLine(el, { run }) {
  const part = (className, command, label) =>
    h(
      "button",
      {
        type: "button",
        class: `status-part ${className}`,
        "aria-label": label,
        hidden: true,
        on: { click: () => run(command) },
      },
      "",
    );
  const problems = part("status-problems", "edit.problems");
  const cursor = part("status-cursor", "edit.goToLine");
  const page = part("status-page", "view.goToPage");
  const words = part("status-words", "view.words", "Words by section");
  el.append(problems, h("span", { class: "status-space" }), cursor, words, page);

  function set(target, text, title) {
    if (target.textContent !== text) target.textContent = text;
    if (title !== undefined && target.title !== title) target.title = title;
    if (target.hidden !== !text) target.hidden = !text;
  }

  return {
    problems(errors, warnings) {
      const parts = [errors && count(errors, "error"), warnings && count(warnings, "warning")];
      problems.classList.toggle("has-errors", errors > 0);
      set(problems, parts.filter(Boolean).join(", "), "Show the problems");
    },
    cursor(line, column) {
      set(cursor, line ? `Ln ${line}, Col ${column}` : "", "Go to a line");
    },
    words(counts, goal) {
      const { text, title } = wordsLabel(counts, goal);
      set(words, text, title);
    },
    page(number, of) {
      set(page, of ? `Page ${number} of ${of}` : "", "Go to a page");
    },
  };
}
