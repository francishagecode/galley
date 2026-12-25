// Tables: picking the size of a new one, and changing the rows and columns of the one
// the cursor is in (see engine/src/table.rs).

import { snippet } from "@codemirror/autocomplete";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { h } from "./dom.js";
import { modeForInsert } from "./typst-language.js";
import { showContextMenu } from "./ui.js";
import { startInserting } from "./vim.js";

const MOST = 8; // columns and rows to pick from; there can be more added later

/** A new table as a snippet, with each cell a place to fill in that Tab goes on to. */
export function newTable(columns, rows) {
  const row = (cell) => Array.from({ length: columns }, (_, i) => cell(i + 1)).join(", ");
  return [
    "table(",
    `  columns: ${columns},`,
    // Bold needs some text in it, or Typst has a warning for each.
    `  table.header(${row((n) => `[*\${Header ${n}}*]`)}),`,
    ...Array(rows - 1).fill(`  ${row(() => "[${}]")},`),
    ")",
  ].join("\n");
}

/** Asks for a size at `at` (`{ x, y }`). Resolves to `{ columns, rows }`, or null. */
function pickSize(at) {
  return new Promise((resolve) => {
    let size = { columns: 2, rows: 2 };
    const label = h("p", { class: "table-size-label", role: "status" });
    const cells = Array.from({ length: MOST * MOST }, (_, i) =>
      h("span", { "data-column": (i % MOST) + 1, "data-row": Math.floor(i / MOST) + 1 }),
    );
    const grid = h("div", { class: "table-size-grid" }, ...cells);
    const panel = h(
      "div",
      { class: "table-size", role: "dialog", tabIndex: -1, "aria-label": "Size of the table" },
      grid,
      label,
    );

    const show = (columns, rows) => {
      const within = (n) => Math.max(1, Math.min(MOST, n));
      size = { columns: within(columns), rows: within(rows) };
      for (const cell of cells) {
        const { column, row } = cell.dataset;
        cell.classList.toggle("is-on", column <= size.columns && row <= size.rows);
      }
      const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
      label.textContent = `${count(size.columns, "column")}, ${count(size.rows, "row")}`;
    };
    const finish = (result) => {
      panel.removeEventListener("blur", cancel);
      panel.remove();
      resolve(result);
    };
    const cancel = () => finish(null);

    const cellOf = ({ target }) => target.closest("[data-column]")?.dataset;
    grid.addEventListener("pointermove", (e) => {
      const cell = cellOf(e);
      if (cell) show(Number(cell.column), Number(cell.row));
    });
    // The keyboard stays with the panel while it's clicked.
    panel.addEventListener("pointerdown", (e) => e.preventDefault());
    grid.addEventListener("click", (e) => cellOf(e) && finish(size));
    panel.addEventListener("keydown", (e) => {
      const { columns, rows } = size;
      if (e.key === "ArrowLeft") show(columns - 1, rows);
      else if (e.key === "ArrowRight") show(columns + 1, rows);
      else if (e.key === "ArrowUp") show(columns, rows - 1);
      else if (e.key === "ArrowDown") show(columns, rows + 1);
      else if (e.key === "Enter" || e.key === " ") finish(size);
      else if (e.key === "Escape") finish(null);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    panel.addEventListener("blur", cancel);

    show(size.columns, size.rows);
    document.body.append(panel);
    const { width, height } = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(6, Math.min(at.x, innerWidth - width - 6))}px`;
    panel.style.top = `${Math.max(6, Math.min(at.y, innerHeight - height - 6))}px`;
    panel.focus();
  });
}

// Code after which there has to be more.
const EXPECTS_VALUE =
  /(?:[([{,:;=+*/<>]|\b(?:and|or|not|in|return|else|context|include)|[^\w)\]]-)$/;

/** Whether `text` closes brackets that it didn't open. */
function closesMore(text) {
  let open = 0;
  for (const c of text) {
    if (/[([{]/.test(c)) open++;
    else if (/[)\]}]/.test(c) && --open < 0) return true;
  }
  return false;
}

/**
 * Where a new table goes for the cursor at `pos`, after what's there: `{ at, before,
 * indent }`, with what to write before it, and in front of each further line besides what
 * the line there begins with.
 */
export function placeForTable(state, pos) {
  const line = state.doc.lineAt(pos);
  const isWithin = closesMore(line.text.slice(pos - line.from));
  if (modeForInsert(state, pos) === "code") {
    // It's a value of that code, if one is missing there.
    const said = line.text
      .slice(0, pos - line.from)
      .trimEnd()
      .replace(/(\bimport\b.*:\s*)\*$/, "$1all");
    if (!said.trim() || EXPECTS_VALUE.test(said)) return { at: pos, before: "", indent: "" };
    if (isWithin) return { at: pos, before: ", ", indent: "" };
    const next = state.update({ changes: { from: line.to, insert: "\n" } }).state;
    const hash = modeForInsert(next, line.to + 1) === "code" ? "" : "#";
    return { at: line.to, before: `\n${hash}`, indent: "" };
  }
  // Below the line rather than in the middle of it, unless that's out of some brackets.
  if (!line.text.trim() || isWithin) return { at: pos, before: "#", indent: "" };
  const marker = /^\s*((?:[-+]|\d+\.)\s+)/.exec(line.text)?.[1] ?? "";
  const indent = " ".repeat(marker.length); // so that it's part of the list's item
  const start = line.text.trim() === marker.trim() ? "" : `\n${indent}`;
  return { at: line.to, before: `${start}#`, indent };
}

/** Puts in a new table, after what's selected. */
function insertTable(view, { columns, rows }) {
  startInserting(view); // the first cell is there to be typed over, with Vim's keys too
  const { at, before, indent } = placeForTable(view.state, view.state.selection.main.to);
  const text = newTable(columns, rows).replaceAll("\n", `\n${indent}`);
  snippet(before + text)(view, null, at, at);
}

/**
 * `button` is the toolbar's, and `invoke(command, args)` asks the engine. `say(message)`
 * tells why something can't be done.
 */
export function createTables({ view, button, invoke, say }) {
  /** What the engine makes of the text and the cursor, if neither changed meanwhile. */
  async function ask(command, args) {
    const { state } = view;
    const { head } = state.selection.main;
    const answer = await invoke(command, { text: state.doc.toString(), offset: head, ...args });
    const now = view.state;
    return now.doc === state.doc && now.selection.main.head === head ? answer : undefined;
  }

  async function change(change) {
    let changed;
    try {
      changed = await ask("change_table", { change });
    } catch (e) {
      say(String(e.message ?? e));
      return;
    }
    if (!changed) return;
    view.dispatch({
      changes: changed.edits.map(({ from, to, insert }) => ({ from, to, insert })),
      selection: EditorSelection.cursor(changed.cursor),
      effects: EditorView.scrollIntoView(changed.cursor, { y: "nearest", yMargin: 40 }),
      userEvent: "input.table",
    });
    view.focus();
  }

  /** Below the button, or at the cursor when the toolbar isn't there. */
  function place() {
    const { left, bottom, width } = button.getBoundingClientRect();
    if (width) return { x: left, y: bottom + 6 };
    const cursor = view.coordsAtPos(view.state.selection.main.head);
    return { x: cursor?.left ?? innerWidth / 2, y: (cursor?.bottom ?? innerHeight / 3) + 6 };
  }

  async function add() {
    const size = await pickSize(place());
    view.focus();
    if (size) insertTable(view, size);
  }

  /** A new table, or what can be done with the one the cursor is in. */
  async function open() {
    // One that can't be changed is one all the same, and the menu's choices say why.
    const shape = await ask("table_shape").catch(() => ({}));
    if (!shape) return add();
    const { rows, columns, row, column } = shape;
    const item = (label, what, disabled) => ({ label, disabled, action: () => change(what) });
    const { x: clientX, y: clientY } = place();
    view.focus(); // which is where Escape goes back to, not the button
    showContextMenu({ preventDefault() {}, target: button, clientX, clientY }, [
      item("Insert Row Above", "rowAbove"),
      item("Insert Row Below", "rowBelow"),
      item("Insert Column to the Left", "columnLeft"),
      item("Insert Column to the Right", "columnRight"),
      "-",
      item("Move Row Up", "moveUp", row === 0),
      item("Move Row Down", "moveDown", row === rows - 1),
      item("Move Column Left", "moveLeft", column === 0),
      item("Move Column Right", "moveRight", column === columns - 1),
      "-",
      item("Delete Row", "deleteRow", rows === 1),
      item("Delete Column", "deleteColumn", columns === 1),
      "-",
      { label: "New Table Here…", action: add },
    ]);
  }

  return { open, change };
}
