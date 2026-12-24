// The visual editor: the document's Typst source, shown the way it reads rather
// than the way it's written. The source is still what's edited and saved, and
// nothing in it is changed but what someone edits.
//
//   tree.js      the document's structure, from Typst's parser
//   layout.js    what to hide, style and replace, from the structure
//   state.js     keeps those current, and asks the engine for them
//   guard.js     keeps the source sound under edits, and the cursor in sight
//   edits.js     what Enter, Backspace and so on do
//   format.js    styles and kinds of paragraph, for the toolbar
//   bar.js       the bar beside what's selected
//   paste.js     what is copied and pasted
//   table-*.js   tables
import { EditorSelection, EditorState, Prec, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, keymap, placeholder } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { highlightTree } from "@lezer/highlight";
import { typstHighlightStyle } from "../typst-language.js";
import { bars } from "./bar.js";
import * as edits from "./edits.js";
import { guard } from "./guard.js";
import { settle } from "./layout.js";
import { clipboard } from "./paste.js";
import { insideTable, planned, visualField, visualHost, visualSync } from "./state.js";
import { visualTables } from "./table-editor.js";
import { ITEMS, markBody, markName, pathAt, walk } from "./tree.js";

export { refreshVisual } from "./state.js";

/** How it's edited, whatever shows it. */
export function visualEditing(host) {
  return [
    visualHost.of(host),
    visualField,
    visualSync,
    guard,
    Prec.high(keymap.of(keys)),
    brackets,
    EditorView.updateListener.of(tidyUp),
  ];
}

/** The extension for an editor that shows its text this way. */
export function visualMode(host) {
  return [
    visualEditing(host),
    visualTables,
    clipboard,
    mouse,
    sourceColors,
    bars,
    host.cellExtensions ? placeholder("Start writing") : [],
    EditorView.editorAttributes.of((view) => ({
      class: `cm-visual${view.state.field(visualField).ready ? "" : " is-loading"}`,
    })),
  ];
}

// ---------------------------------------------------------------------------
// Keys.

const command = (make) => (view) => {
  const spec = make(view.state);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
};

const unitAt = (state, pos, side) => {
  const { units } = state.field(visualField).layout;
  return units.find((u) => (side > 0 ? u.f : u.t) === pos) ?? null;
};

function select(view, range) {
  view.dispatch({
    selection: range,
    annotations: planned.of(true),
    userEvent: "select",
    scrollIntoView: true,
  });
  return true;
}

/**
 * Moves the cursor by what `step` does, over what is hidden: every key press
 * moves it on screen. Something shown as one thing is selected on the way.
 */
const move = (step, forward, extend) => (view) => {
  const { state } = view;
  const { main } = state.selection;
  const { layout } = state.field(visualField);
  const unit = edits.selectedUnit(state);
  if (!extend && !main.empty && !unit) return false;
  if (state.selection.ranges.length > 1) return false;
  let pos = main.head;
  if (unit && !extend) pos = forward ? unit.t : unit.f;
  const from = settle(layout.runs, pos);
  for (let i = 0; i < 12; i++) {
    if (!extend) {
      const next = unitAt(state, pos, forward ? 1 : -1);
      if (next && !next.open && !next.enter && !(unit === next)) {
        return select(view, EditorSelection.range(next.f, next.t));
      }
    }
    const { head } = step(view, EditorSelection.cursor(pos), forward);
    if (head === pos) {
      pos = from;
      break;
    }
    pos = head;
    const at = settle(layout.runs, pos, forward ? 1 : -1);
    if (at === from && !unit) continue;
    const apart =
      !extend && layout.units.find((u) => (u.f === at || u.t === at) && u.block && !u.open);
    if (apart && apart !== unit && !(apart.f < at && at < apart.t)) {
      return select(view, EditorSelection.range(apart.f, apart.t));
    }
    pos = at;
    break;
  }
  return select(
    view,
    extend ? EditorSelection.range(main.anchor, pos) : EditorSelection.cursor(pos),
  );
};

const byChar = (view, range, forward) => view.moveByChar(range, forward);
const byGroup = (view, range, forward) => view.moveByGroup(range, forward);

/** Up and down from something that's selected as one: past all of it. */
const pass = (forward) => (view) => {
  const { state } = view;
  const unit = edits.selectedUnit(state);
  if (!unit) return false;
  const { goalColumn = 0 } = state.selection.main;
  let range = EditorSelection.cursor(forward ? unit.t : unit.f, 0, undefined, goalColumn);
  for (let i = 0; i < 4; i++) {
    const next = view.moveVertically(range, forward);
    if (next.head === range.head) break;
    range = next;
    if (next.head > unit.t || next.head < unit.f) {
      view.dispatch({
        selection: next,
        userEvent: "select",
        scrollIntoView: true,
      });
      return true;
    }
  }
  // Nothing below it: a new paragraph, or there'd be no way to write one.
  const { doc } = state;
  if (forward && unit.block && !doc.sliceString(unit.t).trim()) {
    view.dispatch(edits.paragraphAt(state, unit.t));
  }
  return true;
};

const enter = (view) => {
  const unit = edits.selectedUnit(view.state);
  if (unit?.kind === "table" && focusTable(view, unit)) return true;
  if (unit) {
    view.dispatch(edits.openUnit(unit));
    return true;
  }
  if (!view.state.selection.main.empty) view.dispatch(edits.deleteSelected(view.state));
  return command(edits.enter)(view);
};

function focusTable(view, unit) {
  const grid = [...(view.plugin(visualTables)?.grids ?? [])].find((g) => g.unit()?.f === unit.f);
  return grid?.focusCell(0, 0) ?? false;
}

/** Shows what's open as source the usual way again. */
const close = (view) => {
  const { state } = view;
  const { layout } = state.field(visualField);
  const { head } = state.selection.main;
  const unit = layout.units.find(
    (u) => u.f <= head && head <= u.t && layout.code.some(([f, t]) => f === u.f && t === u.t),
  );
  if (!unit) return false;
  return select(view, EditorSelection.range(unit.f, unit.t));
};

/** A paragraph below the block the cursor is in. */
const below = (view) => {
  const { state } = view;
  const { nodes, layout } = state.field(visualField);
  const { head } = state.selection.main;
  const unit = layout.units.find((u) => u.block && u.f <= head && head <= u.t);
  const item = pathAt(nodes, head).find((n) => ITEMS.has(n.k) || n.k === "heading");
  const next = nodes.find((n) => n.k === "par" && n.f >= head);
  const at = unit?.t ?? item?.t ?? next?.f ?? state.doc.length;
  view.dispatch(edits.paragraphAt(state, at));
  return true;
};

const tab = (make, by) => (view) => {
  const { state } = view;
  const { layout } = state.field(visualField);
  const { from, to } = state.selection.main;
  const inCode =
    layout.code.some(([f, t]) => f < from && to < t) ||
    layout.units.some((u) => u.kind === "raw" && u.f < from && to < u.t);
  if (inCode) return false;
  const spec = make(state);
  if (spec) view.dispatch(spec);
  else if (by > 0 && state.facet(insideTable)) return false;
  return true; // the keyboard stays in the text
};

const keys = [
  { key: "Enter", run: enter, shift: command(edits.lineBreak) },
  { key: "Mod-Enter", run: below },
  { key: "Backspace", run: command(edits.backspace), shift: command(edits.backspace) },
  { key: "Delete", run: command(edits.deleteForward) },
  { key: "ArrowLeft", run: move(byChar, false), shift: move(byChar, false, true) },
  { key: "ArrowRight", run: move(byChar, true), shift: move(byChar, true, true) },
  {
    key: "Mod-ArrowLeft",
    mac: "Alt-ArrowLeft",
    run: move(byGroup, false),
    shift: move(byGroup, false, true),
  },
  {
    key: "Mod-ArrowRight",
    mac: "Alt-ArrowRight",
    run: move(byGroup, true),
    shift: move(byGroup, true, true),
  },
  { key: "ArrowUp", run: pass(false) },
  { key: "ArrowDown", run: pass(true) },
  { key: "Tab", run: tab(edits.indent, 1), shift: tab(edits.outdent, -1) },
  { key: "Alt-ArrowUp", run: command((state) => edits.moveBlocks(state, -1)) },
  { key: "Alt-ArrowDown", run: command((state) => edits.moveBlocks(state, 1)) },
  { key: "Escape", run: close },
];

// ---------------------------------------------------------------------------
// The mouse.

const mouse = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    const { target } = event;
    const { state } = view;
    const host = state.facet(visualHost);

    const link = target.closest(".cm-v-link");
    if (link && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      host.open?.({ link: link.dataset.href });
      return true;
    }
    const open = target.closest("[data-open]");
    if (open) {
      event.preventDefault();
      host.open?.({ file: open.dataset.open });
      return true;
    }
    const lang = target.closest(".cm-v-lang");
    if (lang) {
      event.preventDefault();
      chooseLanguage(view, lang);
      return true;
    }
    const shown = target.closest("[data-unit]");
    if (shown && view.contentDOM.contains(shown)) {
      const pos = view.posAtDOM(shown);
      const { units } = state.field(visualField).layout;
      const unit = units.find((u) => u.f === pos) ?? units.find((u) => u.f <= pos && pos <= u.t);
      if (!unit) return false;
      event.preventDefault();
      view.focus();
      if (event.shiftKey) return false;
      const chosen = edits.selectedUnit(state)?.f === unit.f;
      if (unit.enter || (chosen && unit.kind !== "table")) view.dispatch(edits.openUnit(unit));
      else select(view, EditorSelection.range(unit.f, unit.t));
      return true;
    }
    return clickBelow(event, view);
  },
});

/** Below the text is where the next paragraph goes. */
function clickBelow(event, view) {
  const { state } = view;
  if (event.clientY <= view.documentTop + view.contentHeight - 8 || state.facet(insideTable))
    return false;
  const { units, runs } = state.field(visualField).layout;
  const last = units.findLast((u) => u.block && !state.doc.sliceString(u.t).trim());
  event.preventDefault();
  view.focus();
  if (last) view.dispatch(edits.paragraphAt(state, last.t));
  else select(view, EditorSelection.cursor(settle(runs, state.doc.length, 1)));
  return true;
}

function chooseLanguage(view, button) {
  const input = document.createElement("input");
  input.className = "cm-v-lang";
  input.value = button.dataset.lang;
  input.placeholder = "rust, python, …";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Language");
  const pos = view.posAtDOM(button);
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    input.replaceWith(button);
    view.focus();
    if (!save) return;
    const { units } = view.state.field(visualField).layout;
    const unit = units.find((u) => u.kind === "raw" && u.f <= pos && pos <= u.t);
    if (!unit) return;
    const { node } = unit;
    const at = node.b[0];
    const insert = input.value.trim().replace(/[^\w+#.-]/g, "");
    view.dispatch({
      changes: { from: at, to: node.x ? node.x[1] : at, insert },
      annotations: planned.of(true),
      userEvent: "input",
    });
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      finish(e.key === "Enter");
    }
  });
  input.addEventListener("blur", () => finish(true));
  button.replaceWith(input);
  input.focus();
  input.select();
}

// ---------------------------------------------------------------------------
// The rest.

/** Colours for the code that's shown as code. */
const sourceColors = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = this.colors(view);
    }
    update(update) {
      const before = update.startState;
      if (
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(before) !== syntaxTree(update.state) ||
        before.field(visualField).layout !== update.state.field(visualField).layout
      ) {
        this.decorations = this.colors(update.view);
      }
    }
    colors(view) {
      const builder = new RangeSetBuilder();
      const { code } = view.state.field(visualField).layout;
      const tree = syntaxTree(view.state);
      let end = 0;
      for (const [f, t] of [...code].sort((a, b) => a[0] - b[0])) {
        const from = Math.max(f, view.viewport.from, end);
        const to = Math.min(t, view.viewport.to);
        if (from >= to) continue;
        highlightTree(
          tree,
          typstHighlightStyle,
          (a, b, cls) => {
            const x = Math.max(a, from, end);
            const y = Math.min(b, to);
            if (x < y) builder.add(x, (end = y), Decoration.mark({ class: cls }));
          },
          from,
          to,
        );
      }
      return builder.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

/** Brackets close themselves in code, and nothing does in text. */
const brackets = EditorState.languageData.of((state, pos) => {
  const { code } = state.field(visualField).layout;
  const line = state.doc.lineAt(pos);
  const typed = line.text.slice(0, pos - line.from);
  const inCode = code.some(([f, t]) => f < pos && pos <= t) || /#[\w.-]+(\([^()]*)?$/.test(typed);
  return [{ closeBrackets: { brackets: inCode ? ["(", "[", "{", '"', "$"] : [] } }];
});

/** Takes away what was made bold and then left empty. */
function tidyUp(update) {
  if (!update.selectionSet || update.docChanged) return;
  if (!update.view.hasFocus && !update.view.state.facet(visualHost).hasFocus?.()) return;
  const { state, view } = update;
  const value = state.field(visualField);
  if (!value.fresh) return;
  const before = update.startState.selection.main.head;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(before);
  let empty = null;
  walk(value.nodes, (node) => {
    if (node.f > line.to || node.t < line.from) return false;
    const body = markName(node) && node.k !== "raw" && markBody(node);
    if (body && body[0] === body[1] && body[0] === before && head !== before) empty = node;
    return true;
  });
  if (!empty) return;
  queueMicrotask(() => {
    if (view.state !== state) return;
    view.dispatch({ changes: { from: empty.f, to: empty.t }, annotations: planned.of(true) });
  });
}
