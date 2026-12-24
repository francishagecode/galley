// The line along the bottom: problems, where the cursor is, how much is
// written, and which page shows. Each is a button for what goes with it.

import { h } from "./dom.js";

const count = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** What's said about the words of a file, its selection and the whole document. */
export function wordsLabel({ file, selection, document } = {}) {
  if (!file) return { text: "", title: "" };
  const whole = document && document.words !== file.words ? document : null;
  const parts = [count(file.words, "word")];
  if (selection?.words) parts[0] = `${selection.words.toLocaleString()} of ${parts[0]}`;
  if (whole) parts.push(`${whole.words.toLocaleString()} in all`);
  const title = [
    selection?.words &&
      `Selected: ${count(selection.words, "word")}, ${count(selection.characters, "character")}`,
    `This file: ${count(file.words, "word")}, ${count(file.characters, "character")}`,
    whole && `The document: ${count(whole.words, "word")}, ${count(whole.characters, "character")}`,
    "Characters are without spaces. Code and math don't count.",
  ];
  return { text: parts.join(" · "), title: title.filter(Boolean).join("\n") };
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
  const words = h("span", { class: "status-part status-words", hidden: true });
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
    words(counts) {
      const { text, title } = wordsLabel(counts);
      set(words, text, title);
    },
    page(number, of) {
      set(page, of ? `Page ${number} of ${of}` : "", "Go to a page");
    },
  };
}
