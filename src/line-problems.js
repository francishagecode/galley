/** Says what's wrong at the end of the line it's in. */

import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { forEachDiagnostic, setDiagnosticsEffect } from "@codemirror/lint";

class Problem extends WidgetType {
  constructor(severity, text, more) {
    super();
    Object.assign(this, { severity, text, more });
  }
  eq(other) {
    return other.severity === this.severity && other.text === this.text && other.more === this.more;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = `cm-line-problem is-${this.severity}`;
    el.textContent = this.more ? `${this.text} (and ${this.more} more)` : this.text;
    return el;
  }
  ignoreEvent() {
    return false; // a click there puts the cursor at the end of the line
  }
}

/** What to say after which line: `{ at, severity, text, more }`, one for each line. */
export function lineProblems(state) {
  const lines = new Map();
  forEachDiagnostic(state, ({ severity, message }, from) => {
    const { to: at } = state.doc.lineAt(from);
    const said = lines.get(at);
    const [text] = message.split("\n");
    if (!said) lines.set(at, { at, severity, text, more: 0 });
    else if (said.severity !== "error" && severity === "error") {
      Object.assign(said, { severity, text, more: said.more + 1 });
    } else said.more++;
  });
  return [...lines.values()].sort((a, b) => a.at - b.at);
}

const show = (state) =>
  Decoration.set(
    lineProblems(state).map(({ at, severity, text, more }) =>
      Decoration.widget({ widget: new Problem(severity, text, more), side: 1 }).range(at),
    ),
  );

const plugin = ViewPlugin.define(
  (view) => ({
    decorations: show(view.state),
    update(update) {
      const isNew = update.transactions.some((tr) =>
        tr.effects.some((effect) => effect.is(setDiagnosticsEffect)),
      );
      if (isNew || update.docChanged) this.decorations = show(update.state);
    },
  }),
  { decorations: (it) => it.decorations },
);

const theme = EditorView.baseTheme({
  ".cm-line-problem": {
    display: "inline-block",
    boxSizing: "border-box",
    maxWidth: "100%",
    overflow: "hidden",
    padding: "0 1em 0 1.5em",
    textIndent: "0",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    verticalAlign: "bottom",
    fontFamily: "var(--font-ui)",
    fontSize: "0.86em",
    fontWeight: "400",
    fontStyle: "normal",
    opacity: "0.85",
    cursor: "default",
  },
  ".cm-line-problem.is-error": { color: "var(--error)" },
  ".cm-line-problem.is-warning": { color: "var(--warn, #e0a84a)" },
});

export const problemsBesideLines = [plugin, theme];
