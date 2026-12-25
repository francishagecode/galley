// Tables as a grid of fields: made, or read out of the text and put back, so
// nobody has to count commas on a phone.
import { h } from "../dom.js";
import { callAround, closingBracket, splitArguments } from "./code.js";
import { insertBlock } from "./edits.js";
import { icon } from "./icons.js";
import { openSheet, toast } from "./sheet.js";

const ALIGN = ["left", "center", "right"];

/**
 * Reads the arguments of a `table(…)`: `{ cells, header, align, named }`, `cells`
 * being rows of markup and `named` the other settings as they're written. Null
 * when it has something a plain grid can't show, like a cell across two columns.
 */
export function parseTable(source) {
  const args = splitArguments(source);
  if (!args) return null;
  let columns = 0;
  let align = null;
  const named = [];
  const cells = [];
  let header = false;

  for (const arg of args) {
    const [, key, value] = /^([a-z][\w-]*)\s*:\s*([\s\S]*)$/.exec(arg) ?? [];
    if (key === "columns") {
      columns = /^\d+$/.test(value) ? +value : /^\(/.test(value) ? splitArguments(value.slice(1, -1))?.length : 0; // prettier-ignore
      if (!columns) return null;
      if (!/^\d+$/.test(value)) named.push(arg);
    } else if (key === "align" && /^\(/.test(value)) {
      const parts = splitArguments(value.slice(1, -1));
      if (parts?.every((part) => ALIGN.includes(part))) align = parts;
      else named.push(arg);
    } else if (key === "align" && ALIGN.includes(value)) align = value;
    else if (key) named.push(arg);
    else if (/^table\.header\(/.test(arg) && !cells.length && arg.endsWith(")")) {
      const inside = splitArguments(arg.slice(arg.indexOf("(") + 1, -1));
      if (!inside?.length || !inside.every(isContent)) return null;
      header = true;
      cells.push(...inside);
    } else if (isContent(arg)) cells.push(arg);
    else return null;
  }
  if (!columns) return null;
  const rows = [];
  for (let i = 0; i < cells.length; i += columns) {
    const row = cells.slice(i, i + columns).map((cell) => cell.slice(1, -1).trim());
    while (row.length < columns) row.push("");
    rows.push(row);
  }
  if (!rows.length) rows.push(Array(columns).fill(""));
  if (typeof align === "string") align = Array(columns).fill(align);
  return { cells: rows, header, align, named };
}

const isContent = (arg) => arg[0] === "[" && closingBracket(arg, 0) === arg.length - 1;

/** Writes the arguments of a `table(…)`, one row to a line. */
export function printTable({ cells, header, align, named = [] }) {
  const columns = cells[0].length;
  const lines = [];
  if (!named.some((arg) => arg.startsWith("columns"))) lines.push(`columns: ${columns}`);
  lines.push(...named);
  if (align?.every((side) => side === align[0])) {
    if (align[0] !== "left") lines.push(`align: ${align[0]}`);
  } else if (align) lines.push(`align: (${align.join(", ")},)`);
  const rows = cells.map((row) => row.map((cell) => `[${cell}]`).join(", "));
  if (header) rows[0] = `table.header(${rows[0]})`;
  return `\n${[...lines, ...rows].map((line) => `  ${line},\n`).join("")}`;
}

/** The table around the cursor: where it is in the text, and what's in it. */
function tableAt(state) {
  const text = state.doc.toString();
  const call = callAround(text, "table", state.selection.main.head);
  if (!call) return null;
  return { ...call, table: parseTable(text.slice(call.open + 1, call.close)) };
}

/** Whether the cursor is in a table, which is never far from where it begins. */
export function isInTable(state) {
  const { head } = state.selection.main;
  const from = Math.max(0, head - 5000);
  const before = state.sliceDoc(from, head);
  if (!before.includes("table(")) return false;
  const text = before + state.sliceDoc(head, head + 5000);
  return callAround(text, "table", head - from) !== null;
}

/** Edits the table the cursor is in, or makes a new one. */
export function openTable(view, { haptic }) {
  const at = tableAt(view.state);
  if (at && !at.table) {
    toast("This table has cells a plain grid can't show. Change it in the text.");
    return;
  }
  const table = at?.table ?? {
    cells: [
      ["", "", ""],
      ["", "", ""],
      ["", "", ""],
    ],
    header: true,
    align: null,
    named: [],
  };
  const { cells } = table;
  const align = table.align ?? Array(cells[0].length).fill("left");
  let current = { row: 0, column: 0 };

  const grid = h("div", { class: "table-grid scrolls", "data-drag": "" });
  const headerBox = h("input", { type: "checkbox", checked: table.header });
  const count = h("span", { class: "table-size" });

  function draw(focus) {
    grid.style.setProperty("--columns", cells[0].length);
    grid.classList.toggle("has-header", headerBox.checked);
    grid.replaceChildren(
      ...cells.flatMap((row, r) =>
        row.map((value, c) => {
          const field = h("textarea", {
            rows: 1,
            value,
            "aria-label": `Row ${r + 1}, column ${c + 1}`,
            enterkeyhint: "next",
            autocapitalize: "sentences",
          });
          field.style.textAlign = align[c];
          field.addEventListener("input", () => {
            // A line break in a cell is Typst's `\`.
            row[c] = field.value;
          });
          field.addEventListener("focus", () => {
            current = { row: r, column: c };
            showTools();
          });
          field.addEventListener("keydown", (e) => {
            if (e.key !== "Enter" || e.shiftKey) return;
            e.preventDefault();
            next(r, c);
          });
          return field;
        }),
      ),
    );
    count.textContent = `${cells[0].length} × ${cells.length}`;
    if (focus) fieldAt(current.row, current.column)?.focus();
    showTools();
  }

  const fieldAt = (r, c) => grid.children[r * cells[0].length + c];

  // Cells copied from a spreadsheet, or a table on a web page, spread out from here.
  grid.addEventListener("paste", (e) => {
    const pasted = e.clipboardData?.getData("text/plain").replace(/\r/g, "").replace(/\n$/, "");
    if (!pasted?.includes("\t")) return;
    e.preventDefault();
    const { row, column } = current;
    pasted.split("\n").forEach((line, r) => {
      if (row + r === cells.length) cells.push(Array(cells[0].length).fill(""));
      line.split("\t").forEach((value, c) => {
        if (column + c === cells[0].length) {
          for (const each of cells) each.push("");
          align.push(align.at(-1));
        }
        cells[row + r][column + c] = plainText(value.trim());
      });
    });
    draw(true);
  });

  /** On to the next cell, and at the end to a new row. */
  function next(r, c) {
    if (c + 1 < cells[0].length) current = { row: r, column: c + 1 };
    else current = { row: r + 1, column: 0 };
    if (current.row === cells.length) {
      cells.push(Array(cells[0].length).fill(""));
      draw(true);
    } else fieldAt(current.row, current.column).focus();
  }

  const tool = (name, label, action, text) =>
    h(
      "button",
      {
        type: "button",
        class: "tool",
        "aria-label": label,
        on: {
          mousedown: (e) => e.preventDefault(),
          click() {
            haptic();
            action();
          },
        },
      },
      name && icon(name),
      h("span", {}, text ?? label),
    );

  const alignTool = tool("align", "Align the column", () => {
    align[current.column] = ALIGN[(ALIGN.indexOf(align[current.column]) + 1) % 3];
    draw(true);
  });
  const tools = h(
    "div",
    { class: "table-tools" },
    tool("plus", "Add a row", () => {
      cells.splice(current.row + 1, 0, Array(cells[0].length).fill(""));
      current.row++;
      draw(true);
    }, "Row"), // prettier-ignore
    tool("plus", "Add a column", () => {
      for (const row of cells) row.splice(current.column + 1, 0, "");
      align.splice(current.column + 1, 0, "left");
      current.column++;
      draw(true);
    }, "Column"), // prettier-ignore
    tool("trash", "Remove the row", () => {
      if (cells.length === 1) return;
      cells.splice(current.row, 1);
      current.row = Math.min(current.row, cells.length - 1);
      draw(true);
    }, "Row"), // prettier-ignore
    tool("trash", "Remove the column", () => {
      if (cells[0].length === 1) return;
      for (const row of cells) row.splice(current.column, 1);
      align.splice(current.column, 1);
      current.column = Math.min(current.column, cells[0].length - 1);
      draw(true);
    }, "Column"), // prettier-ignore
    alignTool,
  );
  function showTools() {
    alignTool.lastChild.textContent = { left: "Left", center: "Center", right: "Right" }[
      align[current.column]
    ];
  }
  headerBox.addEventListener("change", () =>
    grid.classList.toggle("has-header", headerBox.checked),
  );

  const done = h("button", { type: "button", class: "primary-btn wide" }, at ? "Done" : "Insert");
  const sheet = openSheet({
    title: at ? "Table" : "New table",
    className: "is-table is-tall",
    body: [
      h(
        "div",
        { class: "table-options" },
        h("label", { class: "check" }, headerBox, h("span", {}, "The first row is a header")),
        count,
      ),
      grid,
      tools,
      done,
    ],
  });
  draw();

  done.addEventListener("click", () => {
    const text = printTable({
      cells: cells.map((row) => row.map((cell) => cell.trim().replace(/\n+/g, " \\\n    "))),
      header: headerBox.checked,
      align: align.some((side) => side !== "left") ? align : null,
      named: named(table, cells[0].length),
    });
    if (at) {
      view.dispatch({
        changes: { from: at.open + 1, to: at.close, insert: text },
        selection: { anchor: at.open + 1 },
        userEvent: "input",
      });
    } else view.dispatch(insertBlock(view.state, `#table(${text})`));
    sheet.close();
  });
}

/** Text from elsewhere, so that it isn't read as markup. */
const plainText = (text) => text.replace(/[\\*_`$#@<>[\]]/g, "\\$&");

/** The other settings, without widths for columns that aren't the same any more. */
function named(table, columns) {
  return table.named.filter((arg) => {
    const widths = /^columns\s*:\s*\(([\s\S]*)\)$/.exec(arg);
    return !widths || splitArguments(widths[1]).length === columns;
  });
}
