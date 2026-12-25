// The user's own snippets: typing one's name offers its text.

import { snippet, snippetCompletion } from "@codemirror/autocomplete";
import { modeAt } from "./typst-language.js";
import { startInserting } from "./vim.js";

const literally = (text) => text.replace(/[{}]/g, "\\$&");

/**
 * The text of a snippet as CodeMirror takes it. In ours only `${…}` is a place
 * to fill in: other braces, `#{…}` included, are code. Text that's `selected` goes to
 * where it says `${selection}`, or else to the first place there is.
 */
export function snippetTemplate(text, selected = "") {
  const fields = [...text.matchAll(/\$\{([^{}\n]*)\}/g)];
  const isForSelection = ([, name]) => name.trim() === "selection";
  const own = fields.some(isForSelection);
  let out = "";
  let at = 0;
  fields.forEach((field, i) => {
    const before = text.slice(at, field.index);
    out += literally(before);
    if (selected && (own ? isForSelection(field) : i === 0)) {
      // Its other lines are indented like the one it's put in.
      const [indent] = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", field.index) + 1));
      out += literally(selected.replace(/\n(?=.)/g, `\n${indent}`));
    } else out += isForSelection(field) ? "${}" : field[0];
    at = field.index + field[0].length;
  });
  return out + literally(text.slice(at));
}

/** Puts a snippet's text in for what's selected, which goes into it. */
export function insertOwnSnippet(view, text) {
  const { state } = view;
  const { from, to } = state.selection.main;
  // Every line gets the first one's indentation, which these have already.
  const [indent] = /^[ \t]*/.exec(state.doc.lineAt(from).text);
  const selected = state.sliceDoc(from, to).replaceAll(`\n${indent}`, "\n");
  const template = snippetTemplate(text, selected);
  // Without a place for it the snippet comes after it.
  const isIn = template !== snippetTemplate(text);
  startInserting(view); // the places are there to be typed into, with Vim's keys too
  snippet(template)(view, null, isIn ? from : to, to);
  view.focus();
}

/** A name that can be typed: one word. */
export const isSnippetName = (name) => /^[\p{L}\p{N}_-]+$/u.test(name);

/** A completion source for the snippets that `list()` gives (`{ name, text }`). */
export function snippetSource(list) {
  return (context) => {
    const snippets = list().filter(({ name, text }) => isSnippetName(name) && text);
    const word = context.matchBefore(/#?[\p{L}\p{N}_-]+/u);
    if (!snippets.length || (!word && !context.explicit)) return null;
    if (["comment", "raw", "string"].includes(modeAt(context.state, context.pos))) return null;
    const typed = word?.text.replace("#", "").toLowerCase() ?? "";
    const fitting = snippets.filter(({ name }) => name.toLowerCase().startsWith(typed));
    if (!fitting.length) return null;
    return {
      // A "#" before it goes too: the text brings its own where it needs one.
      from: word?.from ?? context.pos,
      options: fitting.map(({ name, text }) =>
        snippetCompletion(snippetTemplate(text), {
          label: name,
          detail: "snippet",
          type: "text",
          boost: 50,
        }),
      ),
      filter: false,
    };
  };
}
