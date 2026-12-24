// Tables that can be edited as a grid: `#table(columns: 2, [A], [B], …)`, with a
// `table.header(..)` or `table.footer(..)` if any, and no cells that span. And
// the changes to the source that add, remove and align their rows and columns.
import { namedArg } from "./tree.js";

const GROUPS = { "table.header": "head", "table.footer": "foot" };

/**
 * The grid of a table call, or null when it has something a grid can't show:
 *
 *   columns  how many there are
 *   align    how each is aligned ("" when it isn't said)
 *   rows     [{ kind, group, cells: [{ f, t }] }], with the ranges of the cells'
 *            text; `group` is the header or footer call around them
 */
export function simpleTable(node, doc) {
  let columns = 1;
  let align = [];
  const cells = [];
  const add = (kind, content, group) =>
    cells.push({ kind, group, f: content.b[0], t: content.b[1] });
  for (const arg of node.a ?? []) {
    if (arg.n === "columns") {
      columns = columnCount(arg.s ?? "");
      if (!columns) return null;
    } else if (arg.n === "align") {
      align = alignments(arg.s ?? "");
      if (!align) return null;
    } else if (arg.n) {
      // Strokes, fills and so on change how it looks, not what's in it.
      continue;
    } else if (arg.k === "content") {
      add("body", arg.c, null);
    } else if (arg.k === "call" && GROUPS[arg.c.s]) {
      for (const inner of arg.c.a ?? []) {
        if (inner.n) continue;
        if (inner.k !== "content") return null;
        add(GROUPS[arg.c.s], inner.c, { f: arg.f, t: arg.t });
      }
    } else if (doc.sliceString(...arg.v).trim()) {
      return null;
    }
  }
  if (!cells.length || cells.length > 300 || columns > 24) return null;
  const rows = [];
  for (let i = 0; i < cells.length; i += columns) {
    const row = cells.slice(i, i + columns);
    if (row.some((c) => c.group?.f !== row[0].group?.f)) return null;
    rows.push({ kind: row[0].kind, group: row[0].group, cells: row });
  }
  const spread = Array.from({ length: columns }, (_, i) => align[align.length > 1 ? i : 0] ?? "");
  return { columns, rows, align: spread, f: node.f, t: node.t, node };
}

const listOf = (code) => {
  const inner = /^\(([^()]*)\)$/.exec(code.trim());
  return inner && !inner[1].includes(":")
    ? inner[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
};

function columnCount(code) {
  if (/^\d+$/.test(code)) return +code;
  const [, list, times] = /^(\([^()]*\))\s*\*\s*(\d+)$/.exec(code.trim()) ?? [];
  if (list) return (listOf(list)?.length ?? 0) * +times || null;
  return listOf(code)?.length ?? (/^(auto|[\d.]+(fr|pt|em|cm|mm|in|%))$/.test(code) ? 1 : null);
}

const SIDE = /^(left|center|right|auto)(\s*\+\s*(top|horizon|bottom))?$/;

function alignments(code) {
  const list = listOf(code) ?? [code.trim()];
  if (!list.every((s) => SIDE.test(s) || /^(top|horizon|bottom)$/.test(s))) return null;
  return list.map((s) => /left|center|right/.exec(s)?.[0] ?? "");
}

// ---------------------------------------------------------------------------
// Changes.

/** Whitespace before the first cell of a row, for the next to line up. */
function separator(doc, row) {
  const at = row.group?.f ?? row.cells[0].f - 1;
  const line = doc.lineAt(at);
  const lead = doc.sliceString(line.from, at);
  return lead.trim() ? " " : `\n${lead}`;
}

const blanks = (n) => Array(n).fill("[]").join(", ");

/** Adds an empty row after row `r`, or before the first body row with -1. */
export function addRow(table, doc, r) {
  const { rows, columns } = table;
  const body = rows.find((row) => row.kind === "body") ?? rows.at(-1);
  if (r < 0 || rows[r].kind === "head") {
    const above = rows.findLast((row) => row.kind === "head");
    if (above) {
      const sep = separator(doc, body === above ? above : body);
      return [{ from: above.group.t, insert: `,${sep}${blanks(columns)}` }];
    }
    const at = rows[0].cells[0].f - 1;
    return [{ from: at, insert: `${blanks(columns)},${separator(doc, rows[0])}` }];
  }
  const row = rows[r].kind === "foot" ? (rows[r - 1] ?? rows[r]) : rows[r];
  const missing = columns - row.cells.length;
  const fill = missing > 0 ? `, ${blanks(missing)}` : "";
  const sep = separator(doc, row);
  return [{ from: row.cells.at(-1).t + 1, insert: `${fill},${sep}${blanks(columns)}` }];
}

/** Changes the list of columns' widths, or what's like it, at `c`. */
function editList(table, doc, name, c, value) {
  const arg = namedArg(table.node, name);
  if (!arg) return [];
  const [from, to] = arg.v;
  const code = doc.sliceString(from, to);
  if (/^\d+$/.test(code)) {
    return [{ from, to, insert: String(+code + (value === null ? -1 : 1)) }];
  }
  const times = /^(\([^()]*\))\s*\*\s*(\d+)$/.exec(code.trim());
  const list = times ? Array(+times[2]).fill(listOf(times[1])).flat() : listOf(code);
  if (!list) return [];
  if (value === null) list.splice(c, 1);
  else list.splice(c, 0, value);
  return [{ from, to, insert: `(${list.join(", ")}${list.length === 1 ? "," : ""})` }];
}

/** Adds an empty column after column `c`; -1 for one before the first. */
export function addColumn(table, doc, c) {
  const changes = [];
  for (const { cells } of table.rows) {
    if (c < 0) changes.push({ from: cells[0].f - 1, insert: "[], " });
    else if (cells[c]) changes.push({ from: cells[c].t + 1, insert: ", []" });
  }
  changes.push(...editList(table, doc, "columns", c + 1, "auto"));
  if (!namedArg(table.node, "columns")) {
    changes.push({ from: openAt(table, doc), insert: `columns: ${table.columns + 1}, ` });
  }
  changes.push(...editList(table, doc, "align", c + 1, "auto"));
  return changes;
}

const openAt = (table, doc) => table.f + doc.sliceString(table.f, table.f + 40).indexOf("(") + 1;

/** Removes a cell or cells in a row, with a comma. */
function without(doc, first, last, next, before) {
  if (next) return { from: first.f - 1, to: next };
  const to = last.t + 1;
  return { from: before ?? first.f - 1, to };
}

export function removeRow(table, doc, r) {
  const { rows } = table;
  if (rows.length === 1) return null;
  const row = rows[r];
  const next = rows[r + 1];
  const above = rows[r - 1];
  if (row.group && rows.filter((o) => o.group?.f === row.group.f).length === 1) {
    if (next) return [{ from: row.group.f, to: next.group?.f ?? next.cells[0].f - 1 }];
    return [{ from: above.cells.at(-1).t + 1, to: row.group.t }];
  }
  const sameNext = next && next.group?.f === row.group?.f;
  const after = sameNext ? next.cells[0].f - 1 : null;
  if (!sameNext && next) {
    // The last body row, before a footer.
    return [{ from: row.cells[0].f - 1, to: next.group?.f ?? next.cells[0].f - 1 }];
  }
  const before =
    above && (above.group?.f === row.group?.f ? above.cells.at(-1).t + 1 : above.group.t);
  return [without(doc, row.cells[0], row.cells.at(-1), after, before)];
}

export function removeColumn(table, doc, c) {
  if (table.columns === 1) return null;
  const changes = [];
  for (const { cells } of table.rows) {
    if (!cells[c]) continue;
    const next = cells[c + 1] ? cells[c + 1].f - 1 : null;
    changes.push(without(doc, cells[c], cells[c], next, c > 0 ? cells[c - 1].t + 1 : null));
  }
  changes.push(
    ...editList(table, doc, "columns", c, null),
    ...editList(table, doc, "align", c, null),
  );
  return changes;
}

/** Makes the first row the table's header, or an ordinary row again. */
export function toggleHeader(table, doc) {
  const [row] = table.rows;
  const from = row.cells[0].f - 1;
  const to = row.cells.at(-1).t + 1;
  if (row.kind === "head") {
    return [{ from: row.group.f, to: row.group.t, insert: doc.sliceString(from, to) }];
  }
  return [
    { from, insert: "table.header(" },
    { from: to, insert: ")" },
  ];
}

export function alignColumn(table, doc, c, side) {
  const list = table.align.map((a, i) => (i === c ? side : a) || "auto");
  const value = `(${list.join(", ")}${list.length === 1 ? "," : ""})`;
  const arg = namedArg(table.node, "align");
  if (arg) return [{ from: arg.v[0], to: arg.v[1], insert: value }];
  const columns = namedArg(table.node, "columns");
  if (columns) return [{ from: columns.t, insert: `, align: ${value}` }];
  return [{ from: openAt(table, doc), insert: `align: ${value}, ` }];
}
