// What a function takes, above the line while its call is written (see
// engine/src/signature.rs).

import { Facet, StateEffect, StateField } from "@codemirror/state";
import { EditorView, ViewPlugin, showTooltip } from "@codemirror/view";
import { h } from "./dom.js";
import { hasVim } from "./vim.js";

// With more parameters than this, only the ones that matter now are shown.
const ALL_UP_TO = 7;

/** The parameters to show of a signature, with `null` for some left out. */
export function shownParams({ params, active }) {
  if (params.length <= ALL_UP_TO) return params.map((param, i) => ({ ...param, on: i === active }));
  const shown = [];
  params.forEach((param, i) => {
    if (param.positional || i === active) shown.push({ ...param, on: i === active });
    else if (shown.at(-1) !== null) shown.push(null);
  });
  return shown;
}

function draw(signature) {
  const { name, params, active } = signature;
  const line = [`${name}(`];
  shownParams(signature).forEach((param, i) => {
    if (i) line.push(", ");
    line.push(param ? h("span", { class: param.on ? "is-on" : "" }, param.label) : "…");
  });
  line.push(")");
  const { takes, docs } = params[active] ?? {};
  return h(
    "div",
    { class: "cm-info cm-signature" },
    h("div", { class: "signature-line" }, ...line),
    takes && h("div", { class: "signature-takes" }, takes),
    docs && h("div", { class: "signature-docs" }, docs),
  );
}

const theme = EditorView.baseTheme({
  ".cm-signature": { maxWidth: "560px", whiteSpace: "normal" },
  ".cm-signature .signature-line": { fontFamily: "var(--ed-font)", fontSize: "12px" },
  ".cm-signature .is-on": { color: "var(--accent-text, var(--fg))", fontWeight: "600" },
  ".cm-signature .signature-takes": {
    fontFamily: "var(--ed-font)",
    fontSize: "11.5px",
    color: "var(--fg-dim)",
    marginTop: "3px",
  },
  ".cm-signature .signature-docs": { color: "var(--fg-dim)", marginTop: "3px" },
});

const show = StateEffect.define(); // a signature, or null

const shown = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(show)) return effect.value;
    if (!value) return null;
    if (tr.docChanged) {
      const from = tr.changes.mapPos(value.from, 1);
      const to = tr.changes.mapPos(value.to, 1);
      value = { ...value, from, to };
    }
    // Out of the parentheses there's nothing to say; the engine sees to the rest.
    const { head } = tr.state.selection.main;
    return head > value.from && head <= value.to ? value : null;
  },
  provide: (field) =>
    showTooltip.computeN([field, "selection"], (state) => {
      const signature = state.field(field);
      if (!signature) return [];
      // At the call, or above the line in one that goes over several.
      const line = state.doc.lineAt(state.selection.main.head);
      const pos = Math.max(line.from, signature.from);
      return [{ pos, above: true, strictSide: true, create: () => ({ dom: draw(signature) }) }];
    }),
});

// Where signatures come from: `{ ask, wanted }`, see `signatureHints`.
const source = Facet.define({ combine: (values) => values[0] });

const RETRY = 400; // ms

const plugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.turn = 0;
      this.asking = false; // it's asked for, and may show in a moment
    }
    update({ state, docChanged, selectionSet, transactions }) {
      if (!docChanged && !selectionSet) return;
      const open = state.field(shown) !== null || this.asking;
      const { wanted } = state.facet(source);
      if (open || (docChanged && wanted() && transactions.some(startsCall))) this.look();
    }
    async look() {
      const turn = ++this.turn;
      this.asking = true;
      await null; // until everyone knows of the edit that this is about
      if (turn !== this.turn) return;
      const { doc, selection } = this.view.state;
      const { ask } = this.view.state.facet(source);
      const { head, empty } = selection.main;
      let found = empty ? await ask(head) : null;
      // The engine is busy with a long document: what's there stays meanwhile.
      while (found === undefined && turn === this.turn) {
        await new Promise((resolve) => setTimeout(resolve, RETRY));
        if (turn === this.turn) found = await ask(head);
      }
      if (turn !== this.turn) return;
      this.asking = false;
      if (this.view.state.doc !== doc) return;
      if (!found && !this.view.state.field(shown)) return;
      this.view.dispatch({ effects: show.of(found) });
    }
    /** Whatever was asked for isn't wanted any more. */
    stop() {
      this.turn++;
      this.asking = false;
    }
    destroy() {
      this.stop();
    }
  },
  {
    eventObservers: {
      blur() {
        this.stop();
      },
      // Vim takes this key before any keymap.
      keydown(e, view) {
        const leaves = e.key === "Escape" || (e.ctrlKey && e.key === "[");
        if (leaves && hasVim(view)) hideSignature(view);
      },
    },
  },
);

/**
 * `ask(offset)` resolves to the signature there, to null if there's none, or to
 * undefined if that can't be told yet. `wanted()` says whether to show it while
 * typing.
 */
export function signatureHints({ ask, wanted }) {
  return {
    extension: [
      ...[shown, plugin, theme, source.of({ ask, wanted })],
      EditorView.focusChangeEffect.of((_state, focusing) => (focusing ? null : show.of(null))),
    ],
    /** Shows it for the call at the cursor; resolves to nothing. */
    show: (view) => view.plugin(plugin)?.look(),
  };
}

/**
 * Whether a parenthesis was typed or completed, or a comma that could be between
 * arguments: after a parenthesis, or something else in brackets or quotes.
 */
function startsCall(tr) {
  if (!tr.isUserEvent("input.type") && !tr.isUserEvent("input.complete")) return false;
  let starts = false;
  tr.changes.iterChanges((_fromA, _toA, from, _toB, inserted) => {
    const text = inserted.sliceString(0, 200);
    if (text.includes(",")) {
      const line = tr.newDoc.lineAt(from);
      starts ||= /[()\]}"]/.test(line.text.slice(0, from - line.from));
    }
    starts ||= text.includes("(");
  });
  return starts;
}

/** Puts it away; whether there was one. */
export function hideSignature(view) {
  view.plugin(plugin)?.stop();
  if (!view.state.field(shown, false)) return false;
  view.dispatch({ effects: show.of(null) });
  return true;
}
