// What the keys do in the visual editor, as changes to the source. Each takes a
// state and returns a transaction, or null to leave the key to what CodeMirror
// does. They only look at the state, so they can be tested without a window.
import { EditorSelection } from "@codemirror/state";
import { balanced, indentOf, isApart, repairs } from "./guard.js";
import { settle } from "./layout.js";
import { planned, visualField } from "./state.js";
import { ITEMS, blocks, bodies, markBody, markName, pathAt, trailing, walk } from "./tree.js";

const valueOf = (state) => state.field(visualField);

/** A transaction whose changes are sound as they are, but for `repairs`. */
export function plan(state, { changes, selection, event = "input" }) {
  const set = state.changes(changes);
  const doc = set.apply(state.doc);
  const fixes = repairs(valueOf(state).nodes, set, doc);
  let all = set;
  if (typeof selection === "number") selection = EditorSelection.cursor(selection);
  if (Array.isArray(selection)) selection = EditorSelection.range(...selection);
  if (fixes.length) {
    const more = state.update({ changes: set }).state.changes(fixes);
    all = set.compose(more);
    selection = selection && EditorSelection.create([selection]).map(more, 1).main;
  }
  return {
    changes: all,
    ...(selection && { selection }),
    annotations: planned.of(true),
    userEvent: event,
    scrollIntoView: true,
  };
}

// ---------------------------------------------------------------------------
// Where things are.

/** What the cursor is in, innermost last, apart from styles such as bold. */
function placeAt(state, pos) {
  const { nodes, layout } = valueOf(state);
  const path = pathAt(nodes, pos);
  const marks = [];
  while (path.length && markName(path.at(-1))) marks.unshift(path.pop());
  const inSource = layout.code.some(([f, t]) => f < pos && pos < t);
  const raw = layout.units.find((u) => u.kind === "raw" && u.f < pos && pos < u.node.t);
  return { path, marks, block: path.at(-1) ?? null, inSource, raw };
}

/** The thing that's selected, if the selection is exactly that. */
export function selectedUnit(state) {
  const { main } = state.selection;
  if (main.empty) return null;
  return valueOf(state).layout.units.find((u) => u.f === main.from && u.t === main.to) ?? null;
}

const runAt = (state, pos) => valueOf(state).layout.runs.find((r) => r.f <= pos && pos <= r.t);

const unitBeside = (state, pos, side) =>
  valueOf(state).layout.units.find((u) => (side < 0 ? u.t : u.f) === pos);

/** The first or last place a cursor can be in a block's text. */
function edges(state, node) {
  const [body] = node.k === "term" ? [bodies(node)[1]] : bodies(node);
  const { runs } = valueOf(state).layout;
  return [settle(runs, body.f, 1), settle(runs, body.t, -1)];
}

const breaksIn = (text) => text.split("\n").length - 1;
const spaceBefore = (doc, pos) => /\s*$/.exec(doc.sliceString(Math.max(0, pos - 400), pos))[0];
const spaceAfter = (doc, pos) => /^\s*/.exec(doc.sliceString(pos, pos + 400))[0];

const isBlank = (doc, f, t) => !doc.sliceString(f, t).trim();

/**
 * What to close before `pos` and open again after it, to split the styles it's
 * in, and where to split: not between a marker and its text.
 */
function splitMarks(doc, marks, pos) {
  const inside = [...marks];
  for (;;) {
    const mark = inside.at(-1);
    if (!mark) break;
    const [f, t] = markBody(mark);
    if (pos === t || isBlank(doc, pos, t)) pos = mark.t;
    else if (pos === f) pos = mark.f;
    else break;
    inside.pop();
  }
  const open = inside.map((m) => doc.sliceString(m.f, markBody(m)[0])).join("");
  const close = inside
    .map((m) => doc.sliceString(markBody(m)[1], m.t))
    .reverse()
    .join("");
  return { pos, open, close };
}

// ---------------------------------------------------------------------------
// Enter.

export function enter(state) {
  const { doc } = state;
  const { main } = state.selection;
  if (!main.empty) return null;
  const pos = main.head;
  const { path, marks, block, inSource, raw } = placeAt(state, pos);
  if (raw) {
    const line = doc.lineAt(pos);
    const indent = /^[ \t]*/.exec(line.text)[0].slice(0, pos - line.from);
    return plan(state, {
      changes: { from: pos, insert: `\n${indent}` },
      selection: pos + 1 + indent.length,
    });
  }
  if (inSource) return null;

  const figure = valueOf(state).layout.units.find(
    (u) => u.kind === "figure" && u.open && u.f < pos && pos < u.t,
  );
  if (figure) return paragraphAt(state, figure.t);

  if (block?.k === "heading") return enterInHeading(state, block, marks, pos);
  if (block && ITEMS.has(block.k)) return enterInItem(state, path, marks, pos);

  // An empty paragraph at the end of a box or quote ends that.
  if (block?.k === "call" && isBlank(doc, doc.lineAt(pos).from, pos)) {
    const [, end] = trailing(block)?.c.b ?? [];
    if (end != null && isBlank(doc, pos, end) && breaksIn(spaceBefore(doc, pos)) >= 2) {
      const from = pos - spaceBefore(doc, pos).length;
      const unit = valueOf(state).layout.units.find((u) => u.node === block);
      const after = unit?.t ?? block.t;
      return plan(state, {
        changes: [
          { from, to: pos },
          { from: after, insert: gapFor(doc, after, 1) },
        ],
        selection: after - (pos - from) + 2,
      });
    }
  }
  return splitParagraph(state, marks, pos);
}

/** Line breaks for a new paragraph at `pos`, where a block ends. */
const gapFor = (doc, pos) => {
  const after = breaksIn(spaceAfter(doc, pos));
  const more = pos + spaceAfter(doc, pos).length < doc.length;
  return "\n\n" + (after === 1 && more ? "\n" : after === 0 && more ? "\n\n" : "");
};

function splitParagraph(state, marks, at) {
  const { doc } = state;
  const { pos, open, close } = splitMarks(doc, marks, at);
  const br = nodeEndingAt(state, "br", pos);
  const before = spaceBefore(doc, pos);
  const after = spaceAfter(doc, pos);
  const container = pathAt(valueOf(state).nodes, pos).findLast((n) => ITEMS.has(n.k));
  const indent = container ? indentOf(doc, container) : "";

  if (breaksIn(before) || pos === before.length) {
    // At the start of a paragraph, or in an empty one: one more above.
    const n = breaksIn(before);
    const first = pos === before.length;
    const want = first ? n + 2 - (n % 2) : Math.max(4, n + 2 - (n % 2));
    const insert = "\n".repeat(want - n) + indent;
    return plan(state, { changes: { from: pos, insert }, selection: pos + insert.length });
  }
  if (
    breaksIn(after) ||
    pos + after.length === doc.length ||
    endsContainer(state, pos + after.length)
  ) {
    // At its end: a new one below.
    const insert = `\n\n${indent}`;
    const more = breaksIn(after) === 1 && !endsContainer(state, pos + after.length) ? "\n" : "";
    const from = br ? br.f : pos;
    const last = pos + after.length === doc.length;
    return plan(state, {
      changes: { from, to: pos, insert: insert + (last ? "" : more) },
      selection: from + insert.length,
    });
  }
  const from = pos - (/[ ]+$/.exec(before)?.[0].length ?? 0);
  const to = pos + (/^[ ]+/.exec(after)?.[0].length ?? 0);
  const insert = `${close}\n\n${indent}${open}`;
  return plan(state, { changes: { from, to, insert }, selection: from + insert.length });
}

function nodeEndingAt(state, kind, pos) {
  let found = null;
  walk(valueOf(state).nodes, (node) => {
    if (node.k === kind && node.t === pos) found = node;
    return node.f <= pos && pos <= node.t;
  });
  return found;
}

/** Whether `pos` is where the content of a call ends. */
function endsContainer(state, pos) {
  const { nodes } = valueOf(state);
  return pathAt(nodes, pos).some((n) => bodies(n).some((b) => b.t === pos && n.k === "call"));
}

/** A new paragraph below what ends at `pos`. */
export function paragraphAt(state, pos) {
  const insert = gapFor(state.doc, pos);
  return plan(state, { changes: { from: pos, insert }, selection: pos + 2 });
}

function enterInHeading(state, node, marks, at) {
  const { doc } = state;
  const [b0, b1] = node.b;
  if (isBlank(doc, b0, b1)) {
    return plan(state, { changes: { from: node.f, to: node.t }, selection: node.f });
  }
  const { pos, open, close } = splitMarks(doc, marks, at);
  if (isBlank(doc, b0, pos)) {
    const n = breaksIn(spaceBefore(doc, node.f));
    const first = node.f === spaceBefore(doc, node.f).length;
    const insert = "\n".repeat(Math.max(first ? 2 : 4, n + 2 - (n % 2)) - n);
    return plan(state, { changes: { from: node.f, insert }, selection: at + insert.length });
  }
  // Its label stays with it.
  const label = (node.c ?? []).findLast((n) => n.k === "label");
  if (isBlank(doc, pos, label ? label.f : b1)) return paragraphAt(state, node.t);
  const to = pos + spaceAfter(doc, pos).length;
  const insert = `${close}\n\n${doc.sliceString(node.f, b0)}${open}`;
  return plan(state, { changes: { from: pos, to, insert }, selection: pos + insert.length });
}

// ---------------------------------------------------------------------------
// Lists.

const columnOf = (doc, pos) => pos - doc.lineAt(pos).from;
const markerOf = (doc, item) => /^\S+/.exec(doc.sliceString(item.f, item.f + 12))[0];

function enterInItem(state, path, marks, at) {
  const { doc } = state;
  const item = path.at(-1);
  const [, b1] = item.b;
  const start = item.x ? item.x[0] : item.b[0];
  if (isBlank(doc, start, b1) || (item.x && isBlank(doc, ...item.x) && isBlank(doc, ...item.b))) {
    return path.slice(0, -1).some((n) => ITEMS.has(n.k)) ? outdent(state) : leaveList(state, item);
  }
  if (item.x && at <= item.x[1]) {
    return { selection: EditorSelection.cursor(edges(state, item)[0]), scrollIntoView: true };
  }
  const { pos, open, close } = splitMarks(doc, marks, at);
  const indent = " ".repeat(columnOf(doc, item.f));
  const marker = item.n != null ? `${item.n + 1}.` : markerOf(doc, item);
  if (isBlank(doc, start, pos)) {
    const insert = `${markerOf(doc, item)}${item.x ? " :" : ""} \n${indent}`;
    return plan(state, {
      changes: [{ from: item.f, insert }, ...renumbered(state, item, 1, true)],
      selection: at + insert.length + (item.n != null ? digits(item.n + 1) - digits(item.n) : 0),
    });
  }
  const br = nodeEndingAt(state, "br", pos);
  const from = br ? br.f : pos - (/ +$/.exec(spaceBefore(doc, pos))?.[0].length ?? 0);
  const to = pos + (/^ +/.exec(spaceAfter(doc, pos))?.[0].length ?? 0);
  const head = `${close}\n${indent}${marker} ${open}`;
  return plan(state, {
    changes: [{ from, to, insert: head + (item.x ? ": " : "") }, ...renumbered(state, item, 1)],
    selection: from + head.length,
  });
}

const digits = (n) => String(n).length;

/** Changes to the numbers written after `item`, when one is added or goes. */
function renumbered(state, item, by, itself = false) {
  if (item.n == null) return [];
  const { doc } = state;
  const changes = [];
  let last = item.n - (itself ? 1 : 0);
  let seen = itself;
  for (const node of siblingsOf(state, item)) {
    if (node === item && !itself) seen = true;
    else if (seen && node.f >= item.f && node.k === "enum") {
      if (node.n !== last + 1) break;
      last = node.n;
      changes.push({ from: node.f, to: node.f + digits(node.n), insert: String(node.n + by) });
    }
  }
  return changes.filter((c) => c.from !== item.f || itself).filter((c) => doc.length >= c.to);
}

function siblingsOf(state, item) {
  let found = [];
  const look = (nodes) => {
    if (nodes.includes(item)) {
      found = nodes;
      return true;
    }
    return nodes.some((n) => bodies(n).some((b) => look(b.c)));
  };
  look(valueOf(state).nodes);
  return found;
}

/** Turns an item into a paragraph after the list so far. */
function leaveList(state, item, cursor = null) {
  const { doc } = state;
  const line = doc.lineAt(item.f);
  const start = item.x ? item.x[0] : item.b[0];
  const before = breaksIn(spaceBefore(doc, line.from));
  const has = doc.sliceString(0, line.from).trim();
  const lead = has ? "\n".repeat(Math.max(0, 2 - before)) : "";
  const changes = [{ from: line.from, to: start, insert: lead }];
  const after = spaceAfter(doc, item.t);
  const more = item.t + after.length < doc.length;
  const empty = isBlank(doc, start, item.b[1]);
  if (more) {
    const need = 2 - breaksIn(after);
    if (need > 0) changes.push({ from: item.t, insert: "\n".repeat(need) });
  }
  if (item.x) changes.push({ from: item.x[1], to: item.b[0], insert: empty ? "" : " " });
  changes.push(...renumbered(state, item, -1));
  const at = Math.max(cursor ?? start, start);
  return plan(state, {
    changes: changes.filter((c) => c.insert || c.to > c.from),
    selection: line.from + lead.length + (at - start),
  });
}

const itemsIn = (state) => {
  const { main } = state.selection;
  const found = [];
  if (main.empty) {
    const item = pathAt(valueOf(state).nodes, main.head).findLast((n) => ITEMS.has(n.k));
    return item ? [item] : [];
  }
  // The outermost ones that are selected.
  walk(valueOf(state).nodes, (node) => {
    if (!ITEMS.has(node.k) || node.t < main.from || node.f > main.to) return true;
    const own = (node.c ?? []).find((n) => ITEMS.has(n.k))?.f ?? node.t;
    if (main.from > own) return true;
    found.push(node);
    return false;
  });
  return found;
};

/** Moves lines of a list item left or right. */
function shifted(doc, item, by) {
  const changes = [];
  const last = doc.lineAt(item.t).number;
  for (let n = doc.lineAt(item.f).number; n <= last; n++) {
    const line = doc.line(n);
    if (!line.text.trim()) continue;
    const spaces = /^ */.exec(line.text)[0].length;
    if (by > 0) changes.push({ from: line.from, insert: " ".repeat(by) });
    else changes.push({ from: line.from, to: line.from + Math.min(spaces, -by) });
  }
  return changes;
}

export function indent(state) {
  const items = itemsIn(state);
  if (!items.length) return null;
  const { doc } = state;
  const siblings = siblingsOf(state, items[0]).filter((n) => ITEMS.has(n.k));
  const above = siblings[siblings.indexOf(items[0]) - 1];
  if (!above) return { effects: [] };
  const by = columnOf(doc, bodyStartOf(above)) - columnOf(doc, items[0].f);
  if (by <= 0) return { effects: [] };
  return moved(
    state,
    items.flatMap((item) => shifted(doc, item, by)),
  );
}

const bodyStartOf = (item) => (item.x ? item.x[0] : item.b[0]);

export function outdent(state) {
  const items = itemsIn(state);
  if (!items.length) return null;
  const { doc } = state;
  const path = pathAt(valueOf(state).nodes, bodyStartOf(items[0]));
  const above = path.slice(0, path.indexOf(items[0])).findLast((n) => ITEMS.has(n.k));
  if (!above) {
    return items.length === 1
      ? leaveList(state, items[0], state.selection.main.head)
      : { effects: [] };
  }
  const by = columnOf(doc, above.f) - columnOf(doc, items[0].f);
  return moved(
    state,
    items.flatMap((item) => shifted(doc, item, by)),
  );
}

function moved(state, changes) {
  const set = state.changes(changes);
  return {
    changes: set,
    selection: state.selection.map(set, 1),
    annotations: planned.of(true),
    userEvent: "input.indent",
    scrollIntoView: true,
  };
}

// ---------------------------------------------------------------------------
// A line break.

/** The blocks that the selection is in, among those next to them. */
function chosen(state) {
  const { from, to } = state.selection.main;
  const { nodes } = valueOf(state);
  let list = blocks({ f: 0, t: state.doc.length, c: nodes }, state.doc);
  let found = null;
  while (list) {
    const first = list.findIndex((b) => b.t >= from);
    const last = list.findLastIndex((b) => b.f <= to);
    if (first < 0 || last < first) break;
    found = { list, first, last };
    if (first < last) break;
    // On into a list in the item, or what a call has several blocks of.
    const { node } = list[first];
    const inside = (node ? bodies(node) : [])
      .filter((body) => body.f <= from && to <= body.t)
      .map((body) => blocks(body, state.doc))[0];
    const held = inside?.find((b) => b.f <= from && to <= b.t);
    const isOwn = ITEMS.has(node?.k) ? ITEMS.has(held?.node?.k) : inside?.length > 1;
    list = held && isOwn ? inside : null;
  }
  return found;
}

const numberOf = (doc, { node, f }) =>
  node?.k === "enum" ? /^\d+(?=\.)/.exec(doc.sliceString(f, f + 20))?.[0] : null;

/** Moves the blocks that are selected past the one before or after them. */
export function moveBlocks(state, dir) {
  const { doc } = state;
  const found = chosen(state);
  if (!found) return null;
  const { list, first, last } = found;
  const other = list[dir < 0 ? first - 1 : last + 1];
  if (!other) return { effects: [] };
  const own = list.slice(first, last + 1);
  const order = dir < 0 ? [...own, other] : [other, ...own];
  const start = Math.min(own[0].f, other.f);
  const end = Math.max(own.at(-1).t, other.t);
  const gap = dir < 0 ? [other.t, own[0].f] : [own.at(-1).t, other.f];
  const between = doc.sliceString(...gap);
  if (!between.includes("\n")) return { effects: [] };

  // Two paragraphs need a blank line between them, wherever they come from.
  const apart = (a, b, text) =>
    a?.kind === "text" && b?.kind === "text" && !/\n[ \t]*\n/.test(text) ? "\n" : "";
  const before = list[dir < 0 ? first - 2 : first - 1];
  const next = list[dir < 0 ? last + 1 : last + 2];
  const changes = [];
  const lead = before && apart(before, order[0], doc.sliceString(before.t, start));
  const tail = next && apart(order.at(-1), next, doc.sliceString(end, next.f));
  const middle = apart(...(dir < 0 ? [own.at(-1), other] : [other, own[0]]), between);
  const text = doc.sliceString(other.f, other.t).trimEnd();

  // Numbers stay where they were.
  const numbers = (dir < 0 ? [other, ...own] : [...own, other]).map((b) => numberOf(doc, b));
  const isNumbered = numbers.every(Boolean);
  const renumbered = (block) => numbers[order.indexOf(block)];
  const moved = isNumbered ? text.replace(/^\d+/, renumbered(other)) : text;
  if (isNumbered) {
    for (const block of own) {
      const old = numberOf(doc, block);
      changes.push({ from: block.f, to: block.f + old.length, insert: renumbered(block) });
    }
  }
  if (dir < 0) {
    changes.push({ from: other.f, to: own[0].f, insert: lead || "" });
    changes.push({ from: own.at(-1).t, insert: middle + between + moved + (tail || "") });
  } else {
    changes.push({ from: own[0].f, insert: (lead || "") + moved + between + middle });
    changes.push({ from: own.at(-1).t, to: other.t, insert: tail || "" });
  }
  const set = state.changes(changes);
  const { anchor, head } = state.selection.main;
  // Kept in the text it's in, not in what is put beside it.
  const at = (pos) => {
    const side = pos <= own[0].f ? 1 : pos >= own.at(-1).t ? -1 : 1;
    return set.mapPos(pos, side);
  };
  return plan(state, { changes: set, selection: [at(anchor), at(head)], event: "move.line" });
}

export function lineBreak(state) {
  const { doc } = state;
  const { main } = state.selection;
  if (!main.empty) return null;
  const pos = settle(valueOf(state).layout.runs, main.head);
  const { path, inSource, raw } = placeAt(state, pos);
  if (inSource || raw) return enter(state);
  const item = path.findLast((n) => ITEMS.has(n.k));
  const before = /\s$/.test(doc.sliceString(pos - 1, pos)) || !pos ? "" : " ";
  if (path.at(-1)?.k === "heading") {
    const insert = `${before}\\ `;
    return plan(state, { changes: { from: pos, insert }, selection: pos + insert.length });
  }
  const rest = spaceAfter(doc, pos);
  const atEnd = rest.includes("\n") || pos + rest.length === doc.length;
  if (atEnd || endsContainer(state, pos + rest.length)) {
    // What's typed after this goes on the next line; see `fitted`.
    const insert = `${before}\\`;
    return plan(state, { changes: { from: pos, insert }, selection: pos + insert.length });
  }
  const insert = `${before}\\\n${item ? indentOf(doc, item) : ""}`;
  const to = pos + /^ */.exec(rest)[0].length;
  return plan(state, { changes: { from: pos, to, insert }, selection: pos + insert.length });
}

// ---------------------------------------------------------------------------
// Backspace and Delete.

const selectUnit = (unit) => ({
  selection: EditorSelection.range(unit.f, unit.t),
  scrollIntoView: true,
  userEvent: "select.unit",
  annotations: planned.of(true),
});

function deleteRange(state, f, t, cursor = f) {
  const parts = balanced(valueOf(state), state.doc, f, t);
  const set = state.changes(parts.map(([from, to]) => ({ from, to })));
  return plan(state, { changes: set, selection: set.mapPos(cursor, -1), event: "delete" });
}

export function deleteSelected(state) {
  const { main } = state.selection;
  if (main.empty) return null;
  return deleteRange(state, main.from, main.to);
}

const clusterBefore = (doc, pos) => {
  const line = doc.lineAt(pos);
  const text = line.text.slice(0, pos - line.from);
  const parts = [...new Intl.Segmenter().segment(text.slice(-40))];
  return parts.at(-1)?.segment.length ?? 1;
};
const clusterAfter = (doc, pos) => {
  const line = doc.lineAt(pos);
  const [first] = new Intl.Segmenter().segment(
    line.text.slice(pos - line.from, pos - line.from + 40),
  );
  return first?.segment.length ?? 1;
};

export function backspace(state) {
  const { main } = state.selection;
  if (!main.empty) return deleteSelected(state);
  const value = valueOf(state);
  const { doc } = state;
  const { layout } = value;
  const { inSource, raw } = placeAt(state, main.head);
  if (inSource) return null;
  // Nothing typed yet in what was just made bold: that goes.
  const empty = pathAt(value.nodes, main.head).findLast((n) => {
    const body = markName(n) && markBody(n);
    return body && body[0] === body[1] && body[0] === main.head;
  });
  if (empty) return deleteRange(state, empty.f, empty.t);

  const pos = settle(layout.runs, main.head);
  const run = runAt(state, pos);
  const i = run ? run.stops.indexOf(pos) : -1;
  const atStart = run && (i > 0 || pos > run.f || (i === 0 && pos === 0));
  if (!atStart) {
    if (pos === 0) return { effects: [] };
    const unit = unitBeside(state, pos, -1);
    if (unit) return unit.open ? { selection: EditorSelection.cursor(pos) } : selectUnit(unit);
    const solid = layout.atomic.find(([, t]) => t === pos);
    if (solid) return deleteRange(state, solid[0], pos);
    return deleteRange(state, pos - clusterBefore(doc, pos), pos);
  }
  if (raw) return backspaceInCode(state, raw);

  // At the start of a block.
  const { path } = placeAt(state, pos);
  for (const node of path.reverse()) {
    if (node.k === "heading" && edges(state, node)[0] === pos) {
      return plan(state, {
        changes: { from: node.f, to: node.b[0] },
        selection: node.f + (pos - node.b[0]),
        event: "delete",
      });
    }
    if (ITEMS.has(node.k)) {
      if (pos === settle(layout.runs, bodyStartOf(node), 1)) {
        const nested = path.some((n) => n !== node && ITEMS.has(n.k) && n.f < node.f);
        return nested ? outdent(state) : leaveList(state, node, pos);
      }
      break;
    }
    if (node.k === "call" && trailing(node) && edges(state, trailing(node).c)[0] === pos) {
      return unwrap(state, node, pos);
    }
  }
  if (i <= 0) return { effects: [] }; // the very start
  const above = run.stops[i - 1];
  const unit = unitBeside(state, above, -1);
  const isEmpty = isEmptyParagraph(state, run, i);
  if (isEmpty) {
    // Goes, with the line breaks before it.
    const spec = plan(state, {
      changes: { from: above, to: pos },
      selection: above,
      event: "delete",
    });
    return unit && isApart(unit, layout)
      ? { ...spec, selection: EditorSelection.range(unit.f, unit.t) }
      : spec;
  }
  if (unit && isApart(unit, layout)) return selectUnit(unit);
  if (unit?.kind === "raw") {
    const [, end] = edges(state, { ...unit.node, k: "content" });
    return { selection: EditorSelection.cursor(end), scrollIntoView: true };
  }
  const beside = unitBeside(state, pos, 1);
  if (beside && isApart(beside, layout)) return selectUnit(beside);
  // Joins the paragraph to the one above; an empty one above just goes.
  if (i > 1)
    return plan(state, { changes: { from: above, to: pos }, selection: above, event: "delete" });
  return deleteRange(state, above, pos);
}

/** Whether a stop of a run is in an empty paragraph. */
function isEmptyParagraph(state, run, i) {
  if (i < run.stops.length - 1) return true;
  const { length } = state.doc;
  const pos = run.stops[i];
  return (
    i > 0 && (run.t === length || endsContainer(state, run.t)) && isBlank(state.doc, pos, run.t)
  );
}

function backspaceInCode(state, raw) {
  const { doc } = state;
  if (!isBlank(doc, ...raw.node.b)) return { effects: [] };
  return plan(state, { changes: { from: raw.f, to: raw.t }, selection: raw.f, event: "delete" });
}

/** Takes the call around some content away: `#align(center)[text]`. */
export function unwrap(state, node, pos) {
  const { doc } = state;
  const body = trailing(node).c;
  const [b0, b1] = body.b;
  const lead = spaceAfter(doc, b0).length;
  const text = doc.sliceString(b0, b1);
  const tail = isBlank(doc, b0, b1) ? 0 : text.length - text.trimEnd().length;
  return plan(state, {
    changes: [
      { from: node.f, to: Math.min(b0 + lead, b1) },
      { from: b1 - tail, to: node.t },
    ],
    selection: Math.max(node.f, pos - (Math.min(b0 + lead, b1) - node.f)),
    event: "delete",
  });
}

export function deleteForward(state) {
  const { main } = state.selection;
  if (!main.empty) return deleteSelected(state);
  const { doc } = state;
  const { layout } = valueOf(state);
  const { inSource, raw } = placeAt(state, main.head);
  if (inSource) return null;
  const pos = settle(layout.runs, main.head);
  const run = runAt(state, pos);
  let from = pos;
  if (run) {
    const i = run.stops.indexOf(pos);
    if (i < run.stops.length - 1) {
      const below = run.stops[i + 1];
      const unit = unitBeside(state, below, 1);
      if (unit && isApart(unit, layout)) {
        if (isEmptyParagraph(state, run, i)) {
          const spec = plan(state, { changes: { from: pos, to: below }, selection: pos });
          return { ...spec, selection: EditorSelection.range(pos, pos + unit.t - unit.f) };
        }
        return selectUnit(unit);
      }
      if (unit?.kind === "raw" && !isEmptyParagraph(state, run, i)) return { effects: [] };
      return deleteRange(state, pos, below);
    }
    from = run.t;
    if (raw && from >= raw.node.b[1]) return { effects: [] };
    if (from === doc.length || endsContainer(state, from)) return { effects: [] };
  }
  if (from >= doc.length) return { effects: [] };
  const unit = unitBeside(state, from, 1);
  if (unit) return unit.open ? { effects: [] } : selectUnit(unit);
  const solid = layout.atomic.find(([f]) => f === from);
  const to = solid ? solid[1] : from + clusterAfter(doc, from);
  return deleteRange(state, from, to, pos);
}

// ---------------------------------------------------------------------------
// Things shown as one.

/** Puts the cursor in the source of something, to edit it. */
export function openUnit(unit, atEnd = true) {
  const { node } = unit;
  let pos = unit.f + 1;
  if (node.b && node.k === "math") {
    pos = atEnd ? node.b[1] : node.b[0];
  } else if (unit.enterAt) {
    pos = unit.enterAt;
  } else if (node.k === "call" && node.a?.length) {
    const arg = trailing(node) ?? node.a.find((a) => !a.n) ?? node.a[0];
    pos = arg.k === "content" ? arg.c.b[atEnd ? 1 : 0] : arg.k === "str" ? arg.v[1] - 1 : arg.v[1];
  } else if (node.k === "comment") {
    pos = atEnd && !node.block ? node.t : unit.f + 2;
  }
  pos = Math.max(unit.f + 1, Math.min(pos, unit.t - 1));
  return {
    selection: EditorSelection.cursor(pos),
    scrollIntoView: true,
    annotations: planned.of(true),
    userEvent: "select.unit",
  };
}
