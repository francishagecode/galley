// A place in the text that's pointed out: what's being read aloud, or what a search
// found. It stays until someone types there, or puts the cursor somewhere.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

const setMarked = StateEffect.define();
const mark = Decoration.mark({ class: "cm-marked" });

/** For every editor state. */
export const markedField = StateField.define({
  create: () => Decoration.none,
  update(marks, tr) {
    const done = ["input", "delete", "select.pointer"].some((event) => tr.isUserEvent(event));
    marks = done ? Decoration.none : marks.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setMarked)) continue;
      const { value } = effect;
      marks = value ? Decoration.set(mark.range(value.from, value.to)) : Decoration.none;
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The effect that points out `{ from, to }` instead of what was, or nothing. */
export const pointOut = (range) =>
  setMarked.of(range && range.to > range.from ? { from: range.from, to: range.to } : null);
