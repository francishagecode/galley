// The user's own snippets: typing one's name offers its text.

import { snippetCompletion } from "@codemirror/autocomplete";
import { modeAt } from "./typst-language.js";

/**
 * The text of a snippet as CodeMirror takes it. In ours only `${…}` is a place
 * to fill in: other braces, `#{…}` included, are code.
 */
export function snippetTemplate(text) {
  let out = "";
  let at = 0;
  for (const field of text.matchAll(/\$\{[^{}\n]*\}/g)) {
    out += text.slice(at, field.index).replace(/[{}]/g, "\\$&") + field[0];
    at = field.index + field[0].length;
  }
  return out + text.slice(at).replace(/[{}]/g, "\\$&");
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
