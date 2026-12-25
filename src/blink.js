import { EditorView, ViewPlugin } from "@codemirror/view";

const HALF = 600; // ms that the cursor shows, and then doesn't

/**
 * Has the cursor blink. CodeMirror does that with an animation, for which the
 * browser draws a frame 60 times a second for as long as the editor has the
 * keyboard, though only two in 72 differ. A timer draws just those.
 */
const plugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.start();
    }
    update({ docChanged, selectionSet, focusChanged }) {
      if (docChanged || selectionSet || focusChanged) this.start();
    }
    start() {
      clearInterval(this.timer);
      this.show(true);
      if (this.view.hasFocus) this.timer = setInterval(() => this.show(!this.shown), HALF);
    }
    show(shown) {
      if (this.shown === shown) return;
      this.shown = shown;
      // Vim's has a layer of its own.
      for (const layer of this.view.scrollDOM.querySelectorAll(":scope > .cm-cursorLayer")) {
        layer.style.opacity = shown ? "" : "0";
      }
    }
    destroy() {
      clearInterval(this.timer);
      this.show(true);
    }
  },
);

const still = EditorView.theme({
  "& > .cm-scroller > .cm-cursorLayer": { animation: "none !important" },
  // The browser's own, which is hidden but would blink all the same.
  ".cm-content": { caretAnimation: "manual" },
});

/** For the editor's extensions: a cursor that blinks, or one that doesn't. */
export const cursorBlink = (blinks) => (blinks ? [still, plugin] : still);
