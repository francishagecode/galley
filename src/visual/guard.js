// Keeps the markup sound while it's hidden. Someone who deletes half a bold
// word doesn't see its stars, so nothing may be left with only one of them, and
// a cursor goes where it looks like it is.
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { settle } from "./layout.js";
import { insideTable, planned, visualField } from "./state.js";
import { ITEMS, isMark, mapNodes, markBody, movement, pathAt, trailing, walk } from "./tree.js";

export const guard = EditorState.transactionFilter.of((tr) => {
  const value = tr.startState.field(visualField, false);
  if (!value?.ready || tr.annotation(planned)) return tr;
  // Find looks through the source: what it finds in a marker is shown as such,
  // and what it replaces is replaced as it's written.
  if (tr.isUserEvent("select.search") || tr.isUserEvent("input.replace")) return tr;
  if (!tr.docChanged) {
    return tr.selection && tr.isUserEvent("select") ? settled(tr, value) : tr;
  }
  if (!["input", "delete", "move"].some((e) => tr.isUserEvent(e))) return tr;
  // Replaces the word that's being typed, which there may be no node for yet.
  if (tr.isUserEvent("input.complete")) return tr;
  return sound(tr, value);
});

// ---------------------------------------------------------------------------
// Cursors.

/** Puts the cursor where it can be, or selects the thing it's beside. */
function settled(tr, { layout }) {
  const { selection } = tr;
  // All of it is all of it: what's typed then starts from nothing.
  const { main } = selection;
  if (!main.empty && main.from === 0 && main.to === tr.startState.doc.length) return tr;
  const ranges = selection.ranges.map((range) => {
    const head = settle(layout.runs, range.head);
    const anchor = range.empty ? head : settle(layout.runs, range.anchor);
    if (range.empty) {
      const unit = layout.units.find((u) => isApart(u, layout) && (u.f === head || u.t === head));
      if (unit) return EditorSelection.range(unit.f, unit.t, range.goalColumn);
    }
    if (head === range.head && anchor === range.anchor) return range;
    return range.empty
      ? EditorSelection.cursor(head, range.assoc, undefined, range.goalColumn)
      : EditorSelection.range(anchor, head, range.goalColumn);
  });
  if (ranges.every((r, i) => r === selection.ranges[i])) return tr;
  return [tr, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }];
}

/** Whether a unit is a block with no text to put a cursor in. */
export const isApart = (unit, layout) =>
  unit.block && !unit.open && !layout.code.some(([f, t]) => f === unit.f && t === unit.t);

// ---------------------------------------------------------------------------
// Changes.

function sound(tr, value) {
  const { startState } = tr;
  const { doc } = startState;
  const changes = [];
  let same = true;
  let cursor = null; // in the text before, with what's inserted there
  tr.changes.iterChanges((f, t, _f, _t, inserted) => {
    let insert = inserted.toString();
    const kept = t > f ? balanced(value, doc, f, t, insert) : [];
    if (t > f && (kept.length !== 1 || kept[0][0] !== f || kept[0][1] !== t)) same = false;
    let at = kept.length ? kept[0][0] : f;
    let after = "";
    if (t === f && insert) {
      const fit = fitted(value, startState, f, insert);
      if (fit) {
        same = false;
        if (fit.drop) changes.push({ from: fit.drop[0], to: fit.drop[1] });
        at = fit.at ?? at;
        insert = fit.before + insert;
        after = fit.after;
      }
    }
    for (const [from, to] of kept) changes.push({ from, to });
    if (insert || after) changes.push({ from: at, insert: insert + after });
    cursor = { at, length: insert.length };
  });
  let spec = tr;
  let made = tr.changes;
  if (!same) {
    made = startState.changes(changes);
    const head = cursor && made.mapPos(cursor.at, -1) + cursor.length;
    spec = {
      changes: made,
      selection: cursor ? EditorSelection.cursor(Math.min(head, made.newLength)) : undefined,
      effects: tr.effects,
      scrollIntoView: tr.scrollIntoView,
      userEvent: tr.annotation(Transaction.userEvent),
    };
  }
  const fixes = repairs(value.nodes, made, made.apply(doc), value.typing);
  if (!fixes.length) return spec;
  return [spec, { changes: fixes, sequential: true }];
}

/** The markers of everything that has an opening and a closing one. */
export function pairs(nodes) {
  const found = [];
  walk(nodes, (node) => {
    if (node.k === "strong" || node.k === "emph" || node.k === "raw" || node.k === "content") {
      found.push({ node, f: node.f, t: node.t, b: node.b, mark: node.k !== "raw" || !node.block });
    } else if (node.k === "call" && trailing(node)) {
      found.push({ node, f: node.f, t: node.t, b: markBody(node), mark: isMark(node) });
    }
  });
  return found;
}

/**
 * What to delete of `f` to `t`: not one marker of a pair without the other, and
 * all of something that would be left with nothing in it.
 */
export function balanced({ nodes, layout }, doc, f, t, insert = "") {
  // From somewhere in a thing to somewhere outside it: all of that thing.
  for (const unit of layout.units) {
    if (unit.open || unit.unseen || unit.kind === "wrap" || unit.kind === "box") continue;
    const inside = unit.f <= f && t <= unit.t;
    if (!inside && f < unit.t && t > unit.f) {
      f = Math.min(f, unit.f);
      t = Math.max(t, unit.t);
    }
  }
  const keep = [];
  const drop = [];
  for (const {
    f: a,
    t: d,
    b: [b, c],
    mark,
  } of pairs(nodes)) {
    if (f >= d || t <= a || (f <= a && t >= d)) continue;
    // Within its first marker, which can only be when that is shown.
    if ((f >= a && t <= b && f < b) || (f >= c && t > c && t <= d)) {
      if (layout.code.some(([x, y]) => x <= f && t <= y)) continue;
    }
    if (mark && !insert && f <= b && t >= c && c > b) {
      drop.push([a, d]);
    } else {
      if (f < b && t > a) keep.push([a, b]);
      if (f < d && t > c) keep.push([c, d]);
    }
  }
  // Settings that can't be seen on the page stay, on lines of their own.
  for (const { f: a, t: d, unseen } of layout.units) {
    if (!unseen || a < f || d > t || (a === f && d === t)) continue;
    keep.push([Math.max(doc.lineAt(a).from - 1, f), Math.min(doc.lineAt(d).to + 1, t)]);
  }
  // Up to the start of a heading or list item: its marker too.
  walk(nodes, (node) => {
    if ((node.k === "heading" || ITEMS.has(node.k)) && t >= node.f && t < bodyStart(node)) {
      if (f < node.f && doc.sliceString(f - 1, f).trim()) t = bodyStart(node);
    }
  });
  let parts = [[f, t], ...drop].sort((a, b) => a[0] - b[0]);
  parts = parts.reduce((out, [a, b]) => {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
    return out;
  }, []);
  for (const [a, b] of keep) {
    if (drop.some(([x, y]) => x <= a && b <= y)) continue;
    parts = parts.flatMap(([x, y]) =>
      b <= x || a >= y
        ? [[x, y]]
        : [
            [x, a],
            [b, y],
          ].filter(([m, n]) => m < n),
    );
  }
  return parts;
}

const bodyStart = (node) => (node.x ? node.x[0] : node.b[0]);

/** What has to go with text typed at `pos` for it to be what it looks like. */
function fitted({ nodes, layout, typing }, state, pos, insert) {
  const { doc } = state;
  if (layout.code.some(([f, t]) => f < pos && pos < t)) return null;
  if (insert === " ") return spaced(nodes, doc, pos);
  if (!insert.trim()) return null;
  if ((insert === "]" || insert === "[") && isLoose(state, nodes, pos, insert)) {
    return { before: "\\", after: "" };
  }
  for (const unit of layout.units) {
    if (!unit.block || unit.kind === "box" || unit.kind === "wrap" || typing === unit.t) continue;
    if (unit.kind === "table" && unit.open) continue;
    if (pos === unit.t) return { before: gapAfter(doc, pos, "\n\n"), after: "" };
    if (pos === unit.f && isApart(unit, layout)) return { before: "", after: "\n\n" };
  }
  let fit = null;
  walk(nodes, (node, parents) => {
    if (fit || node.f > pos || node.t < pos) return node.f <= pos && pos <= node.t;
    if (node.k === "soft" && node.t === pos && /^[-+=/\d]/.test(insert)) {
      // At the start of a line this would start a list or heading.
      fit = { drop: [node.f, node.t], before: " ", after: "", at: node.f };
    } else if (node.k === "br" && node.t === pos && !/^\s/.test(insert)) {
      const item = parents.findLast((p) => ITEMS.has(p.k));
      fit = { before: `\n${item ? indentOf(doc, item) : ""}`, after: "" };
    } else if (node.k === "comment" && node.t === pos && !node.block) {
      fit = { before: "\n", after: "" };
    }
    return true;
  });
  return fit;
}

/**
 * What a space after a `*`, `_` or `#` means. Typst would take those to start
 * something, and find it wrong. At the start of a paragraph they are what other
 * editors and Markdown have for headings and lists.
 */
function spaced(nodes, doc, pos) {
  const line = doc.lineAt(pos);
  const text = line.text.slice(0, pos - line.from);
  const [marker] = /(?<!\\)(#+|\*|_)$/.exec(text) ?? [];
  if (!marker) return null;
  const from = pos - marker.length;
  const starts = !text.slice(0, -marker.length).trim();
  if (starts && marker !== "_") {
    const drop = [from, pos];
    return { drop, before: marker === "*" ? "-" : "=".repeat(marker.length), after: "", at: from };
  }
  if (/\S$/.test(text.slice(0, -marker.length)) || marker.length > 1) return null;
  let closes = false;
  walk(nodes, (node) => {
    closes ||= node.t === pos && (node.k === "strong" || node.k === "emph");
    return node.f <= pos && pos <= node.t;
  });
  return closes ? null : { drop: [from, pos], before: `\\${marker}`, after: "", at: from };
}

/**
 * Whether a bracket typed in a call's content would end that, rather than being
 * text or part of a call that's being typed.
 */
function isLoose(state, nodes, pos, bracket) {
  const { doc } = state;
  const holder = pathAt(nodes, pos).findLast((n) => n.k === "call" || n.k === "content");
  if (!holder && !state.facet(insideTable)) return false;
  const [start] = holder
    ? holder.k === "call"
      ? (trailing(holder)?.c.b ?? [holder.f])
      : holder.b
    : [0];
  const text = doc.sliceString(start, pos);
  if (bracket === "[") return !/#[\w.-]+(\([^]*\))?$/.test(text);
  let depth = 0;
  for (const [c] of text.matchAll(/\\.|[[\]]/g)) depth += c === "[" ? 1 : c === "]" ? -1 : 0;
  return depth <= 0;
}

const gapAfter = (doc, pos, gap) => (pos > doc.lineAt(pos).from ? gap : "");

/** The spaces that keep a line in a list item. */
export function indentOf(doc, item) {
  const start = bodyStart(item);
  return " ".repeat(start - doc.lineAt(item.f).from);
}

const isWord = (c) => /[\p{L}\p{N}]/u.test(c);

/**
 * Rewrites what a change turns into something else: `*bold*` right beside a
 * letter isn't bold, and a parenthesis after `#emph[..]` would be its argument.
 */
export function repairs(nodes, changes, doc, typing = null) {
  const near = [];
  changes.iterChanges((_f, _t, f, t) => near.push([f - 1, t + 1]));
  // Those far from it can't be, and there may be many.
  const move = movement(changes);
  const beside = nodes.filter((n) => n.t >= move.first - 1 && n.f <= move.last + 1);
  const touched = (pos) => near.some(([f, t]) => f <= pos && pos <= t);
  const at = (pos) => doc.sliceString(pos, pos + 1);
  const fixes = [];
  walk(mapNodes(beside, changes, move), (node) => {
    const { f, t } = node;
    if (node.k === "strong" || node.k === "emph") {
      const [b0, b1] = node.b;
      if (!touched(f) && !touched(t)) return;
      if (b1 <= b0 || t - b1 !== 1 || b0 - f !== 1) return;
      const broken =
        (isWord(doc.sliceString(f - 1, f)) && isWord(at(b0))) ||
        (isWord(doc.sliceString(b1 - 1, b1)) && isWord(at(t)));
      if (!broken) return;
      fixes.push({ from: f, to: b0, insert: `#${node.k}[` }, { from: b1, to: t, insert: "]" });
    } else if (["call", "name", "code"].includes(node.k) && touched(t)) {
      // Someone is typing it: `#sym`, `.`, `arrow`.
      if (typing != null) {
        const to = changes.mapPos(typing, -1);
        if (to >= t && /^\.?$/.test(doc.sliceString(t, to))) return;
      }
      const next = doc.sliceString(t, t + 2);
      const goesOn =
        /^([([]|\.[\p{L}_])/u.test(next) || (node.k !== "call" && /^[\p{L}\p{N}_-]/u.test(next));
      if (goesOn && doc.sliceString(t - 1, t) !== ";") fixes.push({ from: t, insert: ";" });
    }
  });
  return fixes;
}
