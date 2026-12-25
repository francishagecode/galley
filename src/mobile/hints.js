// What an empty heading is for, in grey after its marks.
import { Decoration, placeholder, ViewPlugin } from "@codemirror/view";

const hint = (text) => Decoration.line({ class: "cm-hint", attributes: { "data-hint": text } });
const title = hint("Title");
const heading = hint("Heading");

function decorate({ state, visibleRanges }) {
  const marks = [];
  for (const { from, to } of visibleRanges) {
    for (const match of state.sliceDoc(from, to).matchAll(/^(=+) +$/gm)) {
      marks.push((match[1].length === 1 ? title : heading).range(from + match.index));
    }
  }
  return Decoration.set(marks);
}

const headings = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = decorate(view);
    }
    update(update) {
      if (update.docChanged || update.viewportChanged) this.decorations = decorate(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export const hints = () => [placeholder("Write…"), headings];
