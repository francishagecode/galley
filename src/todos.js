// What's still to be done, as people note it in comments ("// TODO: a source") or with a
// package's `#todo[…]`: listed for the project, and marked in the text.

import { syntaxTree } from "@codemirror/language";
import { Decoration, EditorView, MatchDecorator, ViewPlugin } from "@codemirror/view";

const WORD = String.raw`\b(?:TODO|FIXME|XXX)\b`;

// Raw text, which is passed over; a comment; or a call. "https://" isn't a comment.
const PLACES = new RegExp(
  [
    /(?<!`)(`{3,})(?!`)[^]*?\1|`[^`\n]*`/,
    /(?<!:)\/\/(?<line>.*)|\/\*(?<block>[^]*?)\*\//,
    /#(?:[\w-]+\.)?(?<call>(?:inline-)?todo)(?=[[(])/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "g",
);

const LONGEST = 200;

/** `text` in one line, without what only marks the comment. */
const tidy = (text) =>
  text
    .replace(/\n[ \t]*(?:\*|\/\/)?/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LONGEST);

/** What's in the brackets that begin at `at`, or all that's left if they don't end. */
function argumentsAt(text, at) {
  let depth = 0;
  for (let i = at; i < text.length && i < at + 2 * LONGEST; i++) {
    if (text[i] === "\\") i++;
    else if ("[(".includes(text[i])) depth++;
    else if ("])".includes(text[i]) && --depth === 0) return text.slice(at + 1, i);
  }
  return text.slice(at + 1, at + LONGEST);
}

/** What `text` says is to be done: `{ from, line, text }`, from the start to the end. */
export function todosIn(text) {
  const found = [];
  let [line, counted] = [1, 0];
  const add = (from, said) => {
    for (; counted < from; counted++) if (text[counted] === "\n") line++;
    found.push({ from, line, text: tidy(said) });
  };
  for (const place of text.matchAll(PLACES)) {
    const { line: rest, block, call } = place.groups;
    if (call) {
      const at = place.index + place[0].length;
      const given = argumentsAt(text, at);
      // What it says comes after how it looks: `#todo(position: "inline")[Fix this]`.
      const after = at + given.length + 2;
      const said = text[at] === "(" && text[after] === "[" ? argumentsAt(text, after) : given;
      add(place.index, `TODO: ${said}`);
      continue;
    }
    const comment = rest ?? block;
    if (!comment) continue;
    const start = place.index + 2;
    const words = [...comment.matchAll(new RegExp(WORD, "g"))];
    words.forEach(({ index }, i) => {
      add(start + index, comment.slice(index, words[i + 1]?.index));
    });
  }
  return found;
}

const mark = Decoration.mark({ class: "cm-todo" });
const matcher = new MatchDecorator({
  regexp: new RegExp(WORD, "g"),
  decorate(add, from, to, _match, view) {
    if (syntaxTree(view.state).resolveInner(from, 1).name === "comment") add(from, to, mark);
  },
});

/** Marks those words in comments. */
export const todoMarks = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.marks = matcher.createDeco(view);
    }
    update(update) {
      // Whether it's a comment is only known once the text was read that far, and what's
      // written may begin or end one around the lines after it.
      const isRead = syntaxTree(update.startState) !== syntaxTree(update.state);
      this.marks = isRead
        ? matcher.createDeco(update.view)
        : matcher.updateDeco(update, this.marks);
    }
  },
  { decorations: (it) => it.marks },
);

export const todoTheme = EditorView.baseTheme({
  ".cm-todo": { color: "var(--warn)", fontWeight: "600", fontStyle: "normal" },
});
