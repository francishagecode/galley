// Focus mode: only the text, the paragraph being written brighter than the rest,
// and its line kept at the same height, like paper in a typewriter.
import { Compartment } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { blockAt } from "./edits.js";

const dimmed = Decoration.line({ class: "cm-dimmed" });

function decorate(view) {
  const { doc, selection } = view.state;
  const head = doc.lineAt(selection.main.head).number;
  const block = blockAt(doc, head) ?? { first: head, last: head };
  const marks = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      if (line.number < block.first || line.number > block.last)
        marks.push(dimmed.range(line.from));
      pos = line.to + 1;
    }
  }
  return Decoration.set(marks);
}

const dimming = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = decorate(view);
    }
    update(update) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = decorate(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const typewriter = EditorView.updateListener.of((update) => {
  if (!update.docChanged && !update.selectionSet) return;
  if (!update.state.selection.main.empty) return;
  const { view } = update;
  requestAnimationFrame(() => {
    const { head } = view.state.selection.main;
    view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "center" }) });
  });
});

const compartment = new Compartment();
let on = false;

/** For every editor state; what it adds follows `setFocus`. */
export const focusExtension = () => compartment.of(on ? [dimming, typewriter] : []);

export function setFocus(view, value) {
  on = value;
  document.body.classList.toggle("focus-mode", on);
  applyFocus(view);
}

/** Brings a state that was made before in line. */
export function applyFocus(view) {
  if (compartment.get(view.state)) {
    view.dispatch({ effects: compartment.reconfigure(on ? [dimming, typewriter] : []) });
  }
}

export const isFocused = () => on;
