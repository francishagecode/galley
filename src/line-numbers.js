// Line numbers that count from the cursor's line, which keeps its own: what a command
// like "5 lines down" takes. CodeMirror's own don't change when the cursor moves.

import { gutter, GutterMarker } from "@codemirror/view";

class Count extends GutterMarker {
  constructor(text) {
    super();
    this.text = text;
  }
  eq(other) {
    return other.text === this.text;
  }
  toDOM() {
    return document.createTextNode(this.text);
  }
}

const cursorLine = ({ doc, selection }) => doc.lineAt(selection.main.head).number;

/** As wide as the last line's number, however far the cursor is from there. */
const widest = ({ state }) => new Count("9".repeat(Math.max(2, String(state.doc.lines).length)));

export const relativeLineNumbers = gutter({
  class: "cm-lineNumbers is-relative",
  renderEmptyElements: false,
  lineMarker(view, block) {
    const line = view.state.doc.lineAt(block.from).number;
    return new Count(String(Math.abs(line - cursorLine(view.state)) || line));
  },
  lineMarkerChange: (update) => update.selectionSet || update.docChanged,
  initialSpacer: widest,
  updateSpacer: (spacer, { view }) => {
    const next = widest(view);
    return spacer.eq(next) ? spacer : next;
  },
});
