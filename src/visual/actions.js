// What the toolbar and shortcuts do in the visual editor.
import { startCompletion } from "@codemirror/autocomplete";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { selectedUnit } from "./edits.js";
import * as format from "./format.js";
import { visualField, visualHost } from "./state.js";
import { markName, plainText, walk } from "./tree.js";

const { markOf, toggleMark, setHeading, toggleList, insertBlock, insertInline } = format;

const heading = (level) => (state) => {
  const now = format.blockAt(state);
  return setHeading(state, now.type === "heading" && now.level === level ? 0 : level);
};

const chosenText = (state) => {
  const { from, to } = state.selection.main;
  return selectedUnit(state) ? "" : state.doc.sliceString(from, to);
};

const TABLE =
  "#table(\n  columns: 3,\n  table.header([], [], []),\n  [], [], [],\n  [], [], [],\n)";
const FENCE = "```";

const actions = {
  text: (state) => setHeading(state, 0),
  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  bold: (state) => toggleMark(state, markOf("strong")),
  italic: (state) => toggleMark(state, markOf("emph")),
  underline: (state) => toggleMark(state, markOf("underline")),
  strike: (state) => toggleMark(state, markOf("strike")),
  code: (state) => toggleMark(state, { name: "raw" }),
  sub: (state) => toggleMark(state, markOf("sub")),
  super: (state) => toggleMark(state, markOf("super")),
  highlight: (state) => toggleMark(state, markOf("highlight")),
  smallcaps: (state) => toggleMark(state, markOf("smallcaps")),
  color: (state, value) => format.setMark(state, "text", value && `fill: ${value}`),
  list: (state) => toggleList(state, "list"),
  numlist: (state) => toggleList(state, "enum"),
  quote: format.toggleQuote,
  align: (state, side) => format.setAlign(state, side),
  link: (state) => {
    if (format.hasMark(state, "link")) {
      return format.setMark(state, "link", null, ...linkAt(state));
    }
    const chosen = chosenText(state);
    const url = /^https?:\/\/\S+$/.test(chosen.trim()) ? chosen.trim() : "https://";
    if (chosen.trim()) return format.setMark(state, "link", JSON.stringify(url));
    const open = `#link("${url}")[`;
    return insertInline(state, `${open}link]`, [open.length, open.length + 4]);
  },
  mathInline: (state) => {
    const text = chosenText(state);
    return insertInline(state, "$" + text + "$", [1 + text.length, 1 + text.length]);
  },
  mathBlock: (state) => insertBlock(state, "$  $", [2, 2]),
  codeBlock: (state) => {
    const text = chosenText(state);
    if (!text) return insertBlock(state, `${FENCE}\n\n${FENCE}`, [4, 4]);
    const { from, to } = state.selection.main;
    const { nodes } = state.field(visualField);
    const plain = text.includes("\n") ? text : plainText(state.doc, from, to, nodes);
    return insertInline(state, `${FENCE}\n${plain}\n${FENCE}`, [4, 4]);
  },
  table: (state) => insertBlock(state, TABLE, [0, TABLE.length]),
  rule: (state) => insertBlock(state, "#line(length: 100%)", [0, 19]),
  pagebreak: (state) => insertBlock(state, "#pagebreak()", [0, 12]),
  outline: (state) => insertBlock(state, "#outline()", [0, 10]),
  footnote: (state) => insertInline(state, "#footnote[]", [10, 10]),
  comment: (state) => insertBlock(state, "// ", [3, 3]),
  reference: (state) => {
    const { from } = state.selection.main;
    const before = from && /\S/.test(state.doc.sliceString(from - 1, from)) ? " " : "";
    return insertInline(state, `${before}@`);
  },
};

function linkAt(state) {
  const link = format.marksAt(state).findLast((n) => markName(n) === "link");
  return link ? [link.f, link.t] : [];
}

/** The editor that has the cursor: a table's cell, or `view` itself. */
export function activeView(view) {
  const cell = document.activeElement?.closest(".cm-v-table .cm-editor");
  return (cell && view.dom.contains(cell) && EditorView.findFromDOM(cell)) || view;
}

/** Where in the document the cursor is, in a table's cell too. */
export function cursorOffset(view) {
  const target = activeView(view);
  const { head } = target.state.selection.main;
  if (target === view) return head;
  const { grid } = target.dom.closest(".cm-v-table");
  return head + grid.active().f;
}

/** Runs one of the actions above on the selection. */
export function runAction(view, name, value) {
  const target = activeView(view);
  const { state } = target;
  if (!state.field(visualField, false)?.ready) return;
  const spec = actions[name](state, value);
  if (spec) target.dispatch(spec);
  target.focus();
  if (name === "link" && spec) focusBar(view);
  if (name === "reference") startCompletion(target);
}

function focusBar(view) {
  requestAnimationFrame(() => {
    const input = view.dom.querySelector(".cm-v-float input");
    input?.focus();
    input?.setSelectionRange(input.value === "https://" ? 8 : 0, input.value.length);
  });
}

/** Puts a block, or several, after the paragraph at `pos`, and selects it. */
export function placeBlock(view, text, pos) {
  const at = Math.min(pos, view.state.doc.length);
  view.dispatch({ selection: EditorSelection.cursor(at), userEvent: "select" });
  view.dispatch(insertBlock(view.state, text, [0, text.split("\n\n")[0].length]));
  view.focus();
}

/** Which of the toolbar's buttons are on. */
export function actionStates(view) {
  const { state } = activeView(view);
  if (!state.field(visualField, false)?.ready) return {};
  const block = format.blockAt(state);
  const on = (name) => format.hasMark(state, name);
  return {
    text: block.type !== "heading",
    h1: block.type === "heading" && block.level === 1,
    h2: block.type === "heading" && block.level === 2,
    h3: block.type === "heading" && block.level === 3,
    bold: on("strong"),
    italic: on("emph"),
    underline: on("underline"),
    strike: on("strike"),
    code: on("raw"),
    sub: on("sub"),
    super: on("super"),
    highlight: on("highlight"),
    smallcaps: on("smallcaps"),
    link: on("link"),
    list: block.list === "list",
    numlist: block.list === "enum",
    quote: block.quote,
    align: block.align,
  };
}

/** The names in the document that can be referred to, with what they're of. */
export function labelsIn(state) {
  const { nodes } = state.field(visualField);
  const found = [];
  walk(nodes, (node, parents, siblings) => {
    if (node.k !== "label") return;
    const parent = parents.at(-1);
    const before = siblings.findLast((n) => n.t <= node.f && n.k !== "soft");
    let detail = "";
    if (parent?.k === "heading") {
      detail = plainText(state.doc, parent.b[0], node.f, parent.c);
    } else if (before?.k === "math") {
      detail = "Equation";
    } else if (before?.s) {
      detail = before.s;
    }
    found.push({ name: node.s, detail: detail.trim().slice(0, 40) });
  });
  return found;
}

/** Completes the name after an `@`, in either editor. */
export function referenceCompletions(context) {
  const word = context.matchBefore(/@[\p{L}\p{N}_.:-]*/u);
  if (!word) return null;
  // Not in an address, `me@example.com`.
  if (/[\p{L}\p{N}]/u.test(context.state.sliceDoc(word.from - 1, word.from))) return null;
  const labels = context.state.facet(visualHost)?.labels() ?? labelsWritten(context.state.doc);
  if (!labels.length) return null;
  return {
    from: word.from,
    options: labels.map(({ name, detail }) => ({ label: `@${name}`, detail, type: "constant" })),
    validFor: /^@[\p{L}\p{N}_.:-]*$/u,
  };
}

const labelsWritten = (doc) =>
  [...doc.toString().matchAll(/<([\p{L}_][\p{L}\p{N}_.:-]*)>/gu)].map(([, name]) => ({ name }));

/** Selects what is at `pos` rather than opening its source, or goes there. */
export function goTo(view, pos) {
  const at = Math.max(0, Math.min(pos, view.state.doc.length));
  const { layout } = view.state.field(visualField);
  const unit = layout.units.findLast((u) => !u.open && u.f <= at && at < u.t && u.kind !== "math");
  view.dispatch({
    selection: unit ? EditorSelection.range(unit.f, unit.t) : EditorSelection.cursor(at),
    effects: EditorView.scrollIntoView(at, { y: "center" }),
    userEvent: "select",
  });
  view.focus();
}
