// A small square of the color before each `rgb(…)` and `luma(…)` in the text; a
// click on it picks another one.

import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { modeAt } from "./typst-language.js";
import { h } from "./dom.js";

const NUMBER = String.raw`\s*(\d+(?:\.\d+)?%?)\s*`;
const COLOR = new RegExp(
  String.raw`(?<![\w.-])(?:rgb\(\s*"#?([\da-f]{3,8})"\s*\)|rgb\(${NUMBER},${NUMBER},${NUMBER}(?:,${NUMBER})?\)|luma\(${NUMBER}\))`,
  "gi",
);

/** "255" or "100%" as a number up to 255. */
function channel(text) {
  const value = text.endsWith("%") ? (parseFloat(text) * 255) / 100 : parseFloat(text);
  return Math.min(255, Math.round(value));
}

const hexOf = (channels) => channels.map((c) => c.toString(16).padStart(2, "0")).join("");

/** The colors written in `text`: `{ from, to, hex }`, with 6 digits, or 8 if it lets light through. */
export function colorsIn(text) {
  const found = [];
  for (const match of text.matchAll(COLOR)) {
    const [whole, digits, ...rest] = match;
    let hex;
    if (digits) {
      if (digits.length === 5 || digits.length === 7) continue;
      hex = digits.length < 6 ? digits.replace(/./g, "$&$&") : digits;
    } else {
      const [r, g, b, a, grey] = rest;
      hex = grey ? hexOf([grey, grey, grey].map(channel)) : hexOf([r, g, b].map(channel));
      if (a) hex += hexOf([channel(a)]);
    }
    found.push({ from: match.index, to: match.index + whole.length, hex: hex.toLowerCase() });
  }
  return found;
}

class Swatch extends WidgetType {
  constructor(hex, length) {
    super();
    this.hex = hex;
    this.length = length; // of what's written, which comes right after
  }
  eq(other) {
    return other.hex === this.hex && other.length === this.length;
  }
  toDOM(view) {
    const input = h("input", { type: "color", tabIndex: -1, "aria-label": "Pick a color" });
    const el = h("span", { class: "cm-swatch" }, input);
    let before = null; // what was written, while a color is being picked
    let picked = null; // and what's there instead by now
    const write = (insert, annotations) => {
      const from = view.posAtDOM(el);
      const changes = { from, to: from + el.swatch.length, insert };
      view.dispatch({ changes, annotations, userEvent: "input.color" });
    };
    input.addEventListener("input", () => {
      const from = view.posAtDOM(el);
      before ??= view.state.sliceDoc(from, from + el.swatch.length);
      picked = `rgb("${input.value}${el.swatch.hex.slice(6)}")`;
      write(picked, Transaction.addToHistory.of(false));
    });
    // All the colors on the way there are one step to undo. Not if this went away with its
    // picker open, as the file changed or another one shows.
    const finish = () => {
      if (before === null) return;
      const from = el.isConnected ? view.posAtDOM(el) : 0;
      if (el.isConnected && view.state.sliceDoc(from, from + picked.length) === picked) {
        write(before, Transaction.addToHistory.of(false));
        write(picked, isolateHistory.of("full"));
      }
      before = null;
    };
    input.addEventListener("change", () => {
      finish();
      view.focus();
    });
    // Afterwards, as taking it out of the page is one way to lose the focus.
    input.addEventListener("blur", () => setTimeout(finish));
    this.updateDOM(el);
    return el;
  }
  // The same element for another color, as its picker may be open.
  updateDOM(el) {
    el.swatch = { hex: this.hex, length: this.length };
    el.style.setProperty("--swatch", `#${this.hex}`);
    const input = el.querySelector("input");
    const value = `#${this.hex.slice(0, 6)}`;
    if (input.value !== value) input.value = value;
    return true;
  }
  ignoreEvent() {
    return true;
  }
}

function mark(view) {
  const builder = new RangeSetBuilder();
  let done = 0; // several ranges can be of one long line
  for (const { from, to } of view.visibleRanges) {
    const { doc } = view.state;
    const start = Math.max(done, doc.lineAt(from).from);
    done = Math.max(done, doc.lineAt(to).to);
    const text = doc.sliceString(start, done);
    for (const color of colorsIn(text)) {
      const at = start + color.from;
      const mode = modeAt(view.state, at + 1);
      if (mode !== "code" && mode !== "math") continue;
      const widget = new Swatch(color.hex, color.to - color.from);
      builder.add(at, at, Decoration.widget({ widget, side: 1 }));
    }
  }
  return builder.finish();
}

const plugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = mark(view);
    }
    update({ docChanged, viewportChanged, startState, state, view }) {
      const parsed = syntaxTree(startState) !== syntaxTree(state);
      if (docChanged || viewportChanged || parsed) this.decorations = mark(view);
    }
  },
  { decorations: ({ decorations }) => decorations },
);

const theme = EditorView.baseTheme({
  ".cm-swatch": {
    display: "inline-block",
    position: "relative",
    width: "0.8em",
    height: "0.8em",
    marginRight: "0.3em",
    verticalAlign: "-0.08em",
    borderRadius: "3px",
    boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--fg) 30%, transparent)",
    // The squares show through a color that isn't opaque.
    background:
      "linear-gradient(var(--swatch), var(--swatch)), repeating-conic-gradient(#999 0 25%, #fff 0 50%) 0 0 / 0.4em 0.4em",
    overflow: "hidden",
  },
  ".cm-swatch input": {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    padding: "0",
    border: "0",
    opacity: "0",
    cursor: "pointer",
  },
});

/** For the editor's extensions. */
export const swatches = [plugin, theme];
