// Styles for the selected text, and what kind of paragraph it's in.
//
// Styles are changed on a flat view of the text: pieces, each with the marks it
// has, which are written out again with as few markers as it takes. Only what's
// touched is rewritten, and what isn't a mark is copied as it is.
import { EditorSelection } from "@codemirror/state";
import { balanced, indentOf } from "./guard.js";
import { settle } from "./layout.js";
import { plan } from "./edits.js";
import { planned, visualField } from "./state.js";
import {
  ITEMS,
  blocks,
  bodies,
  markBody,
  markName,
  namedArg,
  pathAt,
  plainText,
  positional,
  trailing,
} from "./tree.js";

const valueOf = (state) => state.field(visualField);

const DELIMITER = { strong: "*", emph: "_" };

/** The marks the toolbar can set, by how they're written. */
export function markOf(name, args = "") {
  const plain = DELIMITER[name];
  if (plain) return { name, open: plain, close: plain };
  return { name, open: `#${name}${args && `(${args})`}[`, close: "]" };
}

const sameMark = (a, b) => (DELIMITER[a.name] ? a.name === b.name : a.open === b.open);

// ---------------------------------------------------------------------------
// The text as pieces.

/** The blocks of text that a selection is in: { f, t, nodes }. */
export function textBlocks(state, from, to) {
  const { doc } = state;
  const found = [];
  const look = (body) => {
    for (const block of blocks(body, doc)) {
      if (block.t < from || block.f > to) continue;
      if (block.kind === "text") {
        found.push({ f: block.f, t: block.t, nodes: block.nodes, block });
        continue;
      }
      const { node } = block;
      if (node.k === "heading") {
        found.push({ f: node.b[0], t: node.b[1], nodes: node.c ?? [], node, block });
      } else if (ITEMS.has(node.k)) {
        for (const inner of bodies(node)) look(inner);
      } else if (node.k === "call") {
        const body = trailing(node)?.c ?? (node.s === "figure" && namedArg(node, "caption")?.c);
        if (body?.b) look({ f: body.b[0], t: body.b[1], c: body.c ?? [] });
      }
    }
  };
  // Only from the blank line before to the one after.
  const { nodes } = valueOf(state);
  const last = nodes.findLastIndex((n) => n.k === "par" && n.t < from);
  const next = nodes.findIndex((n) => n.k === "par" && n.f > to);
  look({
    f: nodes[last]?.t ?? 0,
    t: nodes[next]?.f ?? doc.length,
    c: nodes.slice(last + 1, next < 0 ? undefined : next),
  });
  return found;
}

/** Splits a range of a line of text into pieces that have the same marks. */
function piecesOf(doc, f, t, nodes, marks = []) {
  const out = [];
  let pos = f;
  const add = (to, atom) => {
    if (to > pos) out.push({ f: pos, t: to, marks, atom });
    pos = to;
  };
  for (const node of nodes) {
    add(node.f);
    const name = markName(node);
    if (name && name !== "raw") {
      const [b0, b1] = markBody(node);
      const mark = { name, open: doc.sliceString(node.f, b0), close: doc.sliceString(b1, node.t) };
      const inner = (node.k === "call" ? trailing(node).c.c : node.c) ?? [];
      out.push(...piecesOf(doc, b0, b1, inner, [...marks, mark]));
      pos = node.t;
    } else {
      add(node.t, !["soft", "esc", "quote"].includes(node.k));
    }
  }
  add(t);
  return out;
}

/** Cuts pieces so that `pos` is at the edge of one. */
const cutAt = (pieces, pos) =>
  pieces.flatMap((p) =>
    p.f < pos && pos < p.t && !p.atom
      ? [
          { ...p, t: pos },
          { ...p, f: pos },
        ]
      : [p],
  );

const isWord = (c) => /[\p{L}\p{N}]/u.test(c);

/** Takes the marks off spaces at their edges: `*this* one`, not `*this *one`. */
function trimmed(pieces, doc) {
  const parts = pieces.flatMap((p) => {
    if (p.atom) return [p];
    const [, lead, core, tail] = /^(\s*)([^]*?)(\s*)$/.exec(doc.sliceString(p.f, p.t));
    const a = p.f + lead.length;
    const b = a + core.length;
    return [
      { ...p, t: a, space: true },
      { ...p, f: a, t: b },
      { ...p, f: b, t: b + tail.length, space: true },
    ].filter((x) => x.f < x.t);
  });
  return parts.map((p, i) => {
    if (!p.space) return p;
    const before = parts.slice(0, i).findLast((x) => !x.space)?.marks ?? [];
    const after = parts.slice(i).find((x) => !x.space)?.marks ?? [];
    const has = (list, m) => list.some((x) => sameMark(x, m));
    return { ...p, marks: p.marks.filter((m) => has(before, m) && has(after, m)) };
  });
}

/** Writes pieces out, with the markers around them. */
function write(pieces, doc) {
  const out = []; // strings, and { mark, open } for the markers
  const stack = [];
  const lasts = (mark, i) => {
    let j = i;
    while (pieces[j]?.marks.some((m) => sameMark(m, mark))) j++;
    return j;
  };
  const close = () => out.push({ ...stack.pop(), end: true });
  pieces.forEach((piece, i) => {
    const goesOn = stack.findIndex((s) => !piece.marks.some((m) => sameMark(m, s.mark)));
    if (goesOn >= 0) while (stack.length > goesOn) close();
    const missing = piece.marks
      .filter((m) => !stack.some((s) => sameMark(m, s.mark)))
      .map((mark, order) => ({ mark, order: mark.inner ? 100 : order, until: lasts(mark, i) }))
      .sort((a, b) => b.until - a.until || a.order - b.order);
    for (const { mark } of missing) {
      const entry = { mark, use: { open: mark.open, close: mark.close } };
      stack.push(entry);
      out.push({ ...entry });
    }
    out.push(doc.sliceString(piece.f, piece.t));
  });
  while (stack.length) close();

  // `*` isn't a marker between two letters: there it's `#strong[..]`.
  const text = (o, end) => (typeof o === "string" ? o : end ? o.use.close : o.use.open);
  return { out, text };
}

function joined({ out, text }, before, after) {
  const strings = () => out.map((o) => text(o, o.end));
  let all = strings();
  const charBefore = (i) => all.slice(0, i).join("").slice(-1) || before;
  const charAfter = (i) =>
    all
      .slice(i + 1)
      .join("")
      .slice(0, 1) || after.slice(0, 1);
  out.forEach((o, i) => {
    if (typeof o === "string" || !DELIMITER[o.mark.name] || o.use.open.startsWith("#")) return;
    if (isWord(charBefore(i)) && isWord(charAfter(i))) {
      o.use.open = `#${o.mark.name}[`;
      o.use.close = "]";
      all = strings();
    }
  });
  // An argument list or a field after a call has to be told apart from it.
  return all
    .map((s, i) => {
      const o = out[i];
      if (typeof o === "string" || !o.end || o.use.close !== "]") return s;
      const next =
        all
          .slice(i + 1)
          .join("")
          .slice(0, 2) || after;
      return /^([([]|\.[\p{L}_])/u.test(next) ? `${s};` : s;
    })
    .join("");
}

/**
 * Changes the marks of the text from `from` to `to`: `change(marks)` returns
 * what a piece's become.
 */
function restyle(state, from, to, change) {
  const { doc } = state;
  const changes = [];
  const map = []; // where the pieces end up, for the selection
  for (const block of textBlocks(state, from, to)) {
    const a = Math.max(from, block.f);
    const b = Math.min(to, block.t);
    const inside = doc.sliceString(a, b);
    const start = a + (inside.length - inside.trimStart().length);
    const end = b - (inside.length - inside.trimEnd().length);
    if (start >= end) continue;
    // Only the marks that the selection touches are written anew.
    const near = block.nodes.filter((n) => n.f <= end && n.t >= start);
    const f = Math.min(start, near[0]?.f ?? start);
    const t = Math.max(end, near.at(-1)?.t ?? end);
    let pieces = cutAt(cutAt(piecesOf(doc, f, t, near), start), end);
    pieces = pieces.map((p) => {
      const chosen = p.f >= start && p.t <= end;
      return { ...p, chosen, marks: chosen ? change(p.marks) : p.marks };
    });
    pieces = trimmed(pieces, doc);
    const written = write(pieces, doc);
    const insert = joined(written, doc.sliceString(f - 1, f), doc.sliceString(t, t + 2));
    let at = 0;
    let n = 0;
    const all = written.out.map((o) => written.text(o, o.end));
    written.out.forEach((o, i) => {
      if (typeof o === "string") map.push({ ...pieces[n++], block: changes.length, at });
      at += all[i].length;
    });
    if (insert !== doc.sliceString(f, t)) changes.push({ from: f, to: t, insert });
    else for (const m of map) if (m.block === changes.length) m.block = null;
  }
  if (!changes.length) return null;
  const set = state.changes(changes);
  const place = ({ block, at, f }, offset) =>
    block === null ? set.mapPos(f + offset) : set.mapPos(changes[block].from, -1) + at + offset;
  const chosen = map.filter((m) => m.chosen);
  const last = chosen.at(-1);
  return plan(state, {
    changes: set,
    selection: [place(chosen[0], 0), place(last, last.t - last.f)],
    event: "input.format",
  });
}

/** Whether all of the selected text has a mark, or the cursor is in it. */
export function hasMark(state, name) {
  const { from, to, head, empty } = state.selection.main;
  const { nodes } = valueOf(state);
  const inMark = (pos) =>
    pathAt(nodes, pos).some((n) => markName(n) === name && !(empty && pos === n.t));
  if (name === "raw") {
    let found = false;
    for (const block of textBlocks(state, from, to)) {
      found ||= block.nodes.some(
        (n) => n.k === "raw" && n.f <= from && to <= n.t && (!empty || head < n.t),
      );
    }
    return found;
  }
  if (empty) return inMark(head);
  const { doc } = state;
  let some = false;
  for (const block of textBlocks(state, from, to)) {
    const pieces = cutAt(cutAt(piecesOf(doc, block.f, block.t, block.nodes), from), to);
    for (const p of pieces) {
      if (p.t <= from || p.f >= to || !doc.sliceString(p.f, p.t).trim()) continue;
      if (!p.marks.some((m) => m.name === name)) return false;
      some = true;
    }
  }
  return some;
}

/** The marks around the cursor or selection, innermost last, with their nodes. */
export function marksAt(state) {
  const { from, to } = state.selection.main;
  const { nodes } = valueOf(state);
  return pathAt(nodes, from).filter(
    (n) => markName(n) && markBody(n)[0] <= from && to <= markBody(n)[1],
  );
}

/** Bold, italic and so on, for the selection or from here on. */
export function toggleMark(state, mark) {
  const { from, to, empty, head } = state.selection.main;
  const { doc } = state;
  if (mark.name === "raw") return toggleRaw(state);
  if (empty) {
    const within = pathAt(valueOf(state).nodes, head).findLast((n) => markName(n) === mark.name);
    const word = wordAt(doc, head);
    if (within) {
      const [b0, b1] = markBody(within);
      if (b0 === b1)
        return plan(state, { changes: { from: within.f, to: within.t }, selection: within.f });
      if (head === b1 || !word) return leave(within);
    }
    if (!word) return start(state, mark, head);
    const spec = restyle(state, word[0], word[1], swap(state, mark, ...word));
    if (!spec) return null;
    return { ...spec, selection: EditorSelection.cursor(spec.selection.from + (head - word[0])) };
  }
  return restyle(state, from, to, swap(state, mark, from, to));
}

function swap(state, mark, from, to) {
  const chosen = state.update({ selection: EditorSelection.range(from, to) }).state;
  const without = (marks) => marks.filter((m) => m.name !== mark.name);
  return hasMark(chosen, mark.name) ? without : (marks) => [...without(marks), mark];
}

/** Text typed next is outside the mark that the cursor is at the end of. */
const leave = (node) => ({
  selection: EditorSelection.cursor(node.t),
  annotations: planned.of(true),
  userEvent: "select.leave",
});

function start(state, mark, head) {
  const { doc } = state;
  const at = settle(valueOf(state).layout.runs, head);
  const inWord = DELIMITER[mark.name] && isWord(doc.sliceString(at - 1, at));
  const { open, close } = inWord ? { open: `#${mark.name}[`, close: "]" } : mark;
  return plan(state, { changes: { from: at, insert: open + close }, selection: at + open.length });
}

function wordAt(doc, pos) {
  const line = doc.lineAt(pos);
  const at = pos - line.from;
  const before = /[\p{L}\p{N}'’-]*$/u.exec(line.text.slice(0, at))[0].length;
  const after = /^[\p{L}\p{N}'’-]*/u.exec(line.text.slice(at))[0].length;
  return before && after ? [pos - before, pos + after] : null;
}

/** Sets a mark that has a value, such as a colour or a link; null takes it off. */
export function setMark(state, name, args, from, to) {
  const main = state.selection.main;
  const color = (m) =>
    name === "text" ? /^#text\(fill: [^,]*\)\[$/.test(m.open) : m.name === name;
  const mark = args && { ...markOf(name, args), inner: name === "text" };
  return restyle(state, from ?? main.from, to ?? main.to, (marks) => {
    const others = marks.filter((m) => !color(m));
    return mark ? [...others, mark] : others;
  });
}

const SPECIAL = /[\\*_`$#@<>~[\]]/g;

/** Text as markup that says just that. */
export function escaped(text, atStart = false) {
  let out = text
    .replace(SPECIAL, "\\$&")
    .replace(/\/(?=[/*])/g, "\\/")
    .replace(/--|\.\.\.|-\?/g, (m) => `\\${m[0]}${m.slice(1)}`);
  if (atStart) out = out.replace(/^(\s*)(=+|[-+/]|\d+\.)(?=\s)/, "$1\\$2");
  return out;
}

function toggleRaw(state) {
  const { doc } = state;
  const { from, to, empty, head } = state.selection.main;
  for (const block of textBlocks(state, from, to)) {
    const node = block.nodes.find((n) => n.k === "raw" && n.f <= from && to <= n.t);
    if (!node) continue;
    const [b0, b1] = node.b;
    if (empty && head === b1) return b0 === b1 ? null : leave(node);
    const insert = escaped(doc.sliceString(b0, b1));
    return plan(state, {
      changes: { from: node.f, to: node.t, insert },
      selection: [node.f, node.f + insert.length],
    });
  }
  if (empty) {
    return plan(state, { changes: { from: head, insert: "``" }, selection: head + 1 });
  }
  const changes = [];
  for (const block of textBlocks(state, from, to)) {
    const near = block.nodes.filter((n) => n.f < to && n.t > from);
    const f = Math.min(Math.max(from, block.f), near[0]?.f ?? to);
    const t = Math.max(Math.min(to, block.t), near.at(-1)?.t ?? from);
    const text = plainText(doc, f, t, near);
    const fence = text.includes("`") ? "```" : "`";
    const space = fence.length > 1 ? " " : "";
    if (text.trim()) changes.push({ from: f, to: t, insert: fence + space + text + space + fence });
  }
  if (!changes.length) return null;
  const set = state.changes(changes);
  const first = set.mapPos(changes[0].from, -1);
  const last = set.mapPos(changes.at(-1).to, 1);
  return plan(state, { changes: set, selection: [first + 1, last - 1] });
}

// ---------------------------------------------------------------------------
// Kinds of paragraph.

/** What the cursor is in: { type, level, align }. */
export function blockAt(state) {
  const { from, to } = state.selection.main;
  const { nodes, layout } = valueOf(state);
  const path = pathAt(nodes, from);
  const align = path.findLast((n) => n.k === "call" && n.s === "align");
  const quote = path.findLast((n) => n.k === "call" && n.s === "quote");
  const out = {
    type: "text",
    level: 0,
    align:
      /\b(left|center|right)\b/.exec(align ? (positional(align)[0]?.s ?? "") : "")?.[0] ?? "left",
    quote: Boolean(quote),
    list: path.findLast((n) => ITEMS.has(n.k))?.k ?? null,
  };
  const heading = path.find((n) => n.k === "heading");
  if (heading) return { ...out, type: "heading", level: heading.n };
  if (layout.units.some((u) => u.kind === "raw" && u.f < from && to < u.t)) out.type = "raw";
  return out;
}

const lineStart = (doc, pos) => doc.lineAt(pos).from;
const breaksBefore = (doc, pos) => /\s*$/.exec(doc.sliceString(0, pos))[0].split("\n").length - 1;
const breaksAfter = (doc, pos) =>
  /^\s*/.exec(doc.sliceString(pos, pos + 500))[0].split("\n").length - 1;

/** The paragraphs, headings and items selected, as what to turn into others. */
function targets(state) {
  const { from, to } = state.selection.main;
  const { nodes } = valueOf(state);
  return textBlocks(state, from, to).map((text) => {
    const item = pathAt(nodes, text.f).findLast((n) => ITEMS.has(n.k));
    const own = item && (item.x ? item.x[0] : item.b[0]) === text.f ? item : null;
    return { ...text, heading: text.node ?? null, item: own };
  });
}

/** The marker in front of a target's text, with the spaces before it. */
function markerRange(doc, { f, heading, item }) {
  if (heading) return [heading.f, heading.b[0]];
  if (item) return [lineStart(doc, item.f), f];
  return [f, f];
}

/** Makes paragraphs of `level` 1 to 6 headings, or plain ones with 0. */
export function setHeading(state, level) {
  const { doc } = state;
  const list = targets(state);
  if (!list.length) return emptyBlock(state, level ? `${"=".repeat(level)} ` : "");
  const changes = [];
  for (const target of list) {
    const [f, t] = markerRange(doc, target);
    if (level) {
      changes.push({ from: f, to: t, insert: `${"=".repeat(level)} ` });
      // A heading is one line.
      for (const n of target.nodes) {
        if (n.k === "soft") changes.push({ from: n.f, to: n.t, insert: " " });
        else if (n.k === "br" && target.nodes.some((s) => s.k === "soft" && s.f === n.t)) {
          changes.push({ from: n.f, to: n.t, insert: "\\" });
        }
      }
    } else if (t > f) {
      const above = doc.sliceString(0, f).trim() ? Math.max(0, 2 - breaksBefore(doc, f)) : 0;
      const end = target.heading?.t ?? target.item.t;
      const below = doc.sliceString(end).trim() ? Math.max(0, 2 - breaksAfter(doc, end)) : 0;
      changes.push({ from: f, to: t, insert: "\n".repeat(above) });
      if (below) changes.push({ from: end, insert: "\n".repeat(below) });
    }
  }
  return kept(state, changes);
}

/** Changes the text around the selection, which stays on the same words. */
function kept(state, changes) {
  if (!changes.length) return null;
  const set = state.changes(changes);
  const { anchor, head } = state.selection.main;
  return plan(state, { changes: set, selection: [set.mapPos(anchor, 1), set.mapPos(head, 1)] });
}

/** Starts a block in an empty paragraph. */
function emptyBlock(state, marker) {
  const { head } = state.selection.main;
  if (!marker) return null;
  return plan(state, { changes: { from: head, insert: marker }, selection: head + marker.length });
}

const MARKERS = { list: "-", enum: "+", term: "/" };

/** Makes paragraphs items of a list, or takes them out if they all are. */
export function toggleList(state, kind) {
  const { doc } = state;
  const list = targets(state);
  if (!list.length) return emptyBlock(state, `${MARKERS[kind]} `);
  if (list.every((t) => t.item?.k === kind)) return setHeading(state, 0);
  const changes = [];
  const marker = `${MARKERS[kind]} `;
  list.forEach((target, i) => {
    const [f, t] = markerRange(doc, target);
    const indent = target.item ? /^ */.exec(doc.lineAt(target.item.f).text)[0] : "";
    changes.push({ from: f, to: t, insert: indent + marker });
    const shift = target.item ? 0 : marker.length;
    if (shift && !target.heading) {
      for (const n of target.nodes) if (n.k === "soft") changes.push({ from: n.t, insert: "  " });
    }
    const next = list[i + 1];
    if (next && !target.item && !next.item) {
      const [g] = markerRange(doc, next);
      const end = target.heading?.t ?? target.t;
      changes.push({ from: end, to: g, insert: "\n" });
    }
  });
  return kept(state, changes);
}

/** The blocks that are selected, from the first's start to the last's end. */
function selectedBlocks(state) {
  const { from, to } = state.selection.main;
  const { nodes } = valueOf(state);
  const path = pathAt(nodes, from).filter((n) => n.k === "call" && n.t >= to && !markName(n));
  const around = path.at(-1);
  const body = around ? trailing(around)?.c : null;
  const inner = body?.b
    ? { f: body.b[0], t: body.b[1], c: body.c ?? [] }
    : { f: 0, t: state.doc.length, c: nodes };
  const list = blocks(inner, state.doc).filter((b) => b.t >= from && b.f <= to);
  return list.length ? { f: list[0].f, t: list.at(-1).t } : null;
}

/** Puts what's selected in a call: `#align(center)[..]`. */
export function wrapBlocks(state, open) {
  const range = selectedBlocks(state);
  const { head } = state.selection.main;
  if (!range) {
    return plan(state, {
      changes: { from: head, insert: `${open}]` },
      selection: head + open.length,
    });
  }
  const long = state.doc.sliceString(range.f, range.t).includes("\n\n");
  const changes = [
    { from: range.f, insert: open + (long ? "\n" : "") },
    { from: range.t, insert: `${long ? "\n" : ""}]` },
  ];
  const set = state.changes(changes);
  const { anchor } = state.selection.main;
  const lead = changes[0].insert.length;
  return plan(state, { changes: set, selection: [anchor + lead, head + lead] });
}

/** Takes the call around some content away, and keeps the selection. */
function unwrapped(state, node) {
  const { doc } = state;
  const [b0, b1] = trailing(node).c.b;
  const text = doc.sliceString(b0, b1);
  const from = Math.min(b0 + (text.length - text.trimStart().length), b1);
  const to = Math.max(from, b1 - (text.length - text.trimEnd().length));
  return kept(state, [
    { from: node.f, to: from },
    { from: to, to: node.t },
  ]);
}

const around = (state, name) =>
  pathAt(valueOf(state).nodes, state.selection.main.from).findLast(
    (n) => n.k === "call" && n.s === name,
  );

export function toggleQuote(state) {
  const node = around(state, "quote");
  return node ? unwrapped(state, node) : wrapBlocks(state, "#quote(block: true)[");
}

export function setAlign(state, side) {
  const node = around(state, "align");
  if (!node) return side === "left" ? null : wrapBlocks(state, `#align(${side})[`);
  if (side === "left") return unwrapped(state, node);
  const [how] = positional(node);
  return kept(state, [{ from: how.v[0], to: how.v[1], insert: side }]);
}

// ---------------------------------------------------------------------------
// Putting things in.

/** Puts something in the line of text; `select` is what of it to select. */
export function insertInline(state, text, select = [text.length, text.length]) {
  const { from, to } = state.selection.main;
  const gone = from < to ? balanced(valueOf(state), state.doc, from, to, text) : [];
  const at = gone[0]?.[0] ?? from;
  return plan(state, {
    changes: [...gone.map(([f, t]) => ({ from: f, to: t })), { from: at, insert: text }],
    selection: [at + select[0], at + select[1]],
  });
}

/** Puts a block below the paragraph the cursor is in, or in an empty one. */
export function insertBlock(state, text, select = null) {
  const { doc } = state;
  const { nodes, layout } = valueOf(state);
  const { head } = state.selection.main;
  const item = pathAt(nodes, head).find((n) => ITEMS.has(n.k));
  const unit = layout.units.find((u) => u.block && u.f <= head && head <= u.t);
  const [block] = textBlocks(state, head, head);
  const at = item?.t ?? unit?.t ?? block?.block.t ?? head;
  const isEmpty = !item && !unit && !block;
  const before = isEmpty || !doc.sliceString(0, at).trim() ? "" : "\n\n";
  const more = doc.sliceString(at).trim();
  const after = more ? "\n".repeat(Math.max(0, 2 - breaksAfter(doc, at))) : "";
  const start = at + before.length;
  const [a, b] = select ?? [text.length, text.length];
  return plan(state, {
    changes: { from: at, insert: before + text + after },
    selection: [start + a, start + b],
  });
}

export { indentOf };
