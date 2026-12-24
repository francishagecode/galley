// The structure of a document for the visual editor, as the engine's parser
// describes it (engine/src/structure.rs): nested nodes with their ranges.
//
//   k      what it is: heading, list, enum, term, strong, emph, raw, math, link,
//          label, ref, esc, quote, br, comment, par (a blank line), soft (a line
//          break that's a space), call, name, setup, include, content, str, code
//   f, t   where it is, markers included
//   b      its content: [from, to]
//   x      a term item's term, raw text's language
//   n, s   a number and a string, depending on the kind
//   block  an equation or raw text on lines of its own
//   a      a call's arguments: { n, f, t, v: [from, to], k, s, after, c }
//   c      the nodes in it

/** The nodes after `changes`, until the engine has parsed the new text. */
export function mapNodes(nodes, changes) {
  const out = [];
  for (const n of nodes) {
    const node = mapNode(n, changes);
    if (node) out.push(node);
  }
  return out;
}

// Text typed at the edge of a node's content is in it, and text typed at the
// edge of the node isn't.
const inner = ([from, to], changes) => [changes.mapPos(from, -1), changes.mapPos(to, 1)];

function mapNode(n, changes) {
  const f = changes.mapPos(n.f, 1);
  const t = changes.mapPos(n.t, n.b && n.b[1] === n.t ? 1 : -1);
  if (f >= t) return null;
  const node = { ...n, f, t };
  if (n.b) node.b = inner(n.b, changes);
  if (n.x) node.x = inner(n.x, changes);
  if (n.c) node.c = mapNodes(n.c, changes);
  if (n.a) {
    node.a = n.a.map((arg) => ({
      ...arg,
      f: changes.mapPos(arg.f, 1),
      t: changes.mapPos(arg.t, -1),
      v: [changes.mapPos(arg.v[0], 1), changes.mapPos(arg.v[1], -1)],
      ...(arg.c && { c: mapNode(arg.c, changes) ?? undefined }),
    }));
  }
  return node;
}

/**
 * Gives headings and list items the spaces at their end, which the parser
 * leaves out: someone typing the next word is still in them.
 */
export function tidy(nodes, doc) {
  walk(nodes, (node, parents, siblings) => {
    if (node.k !== "heading" && !ITEMS.has(node.k)) return;
    const old = node.t;
    const spaces = /^[ \t]*/.exec(doc.sliceString(old, old + 80))[0].length;
    if (!spaces) return;
    const t = old + spaces;
    // The first one after a marker is part of that.
    if (node.b[0] === node.b[1] && node.k !== "term") node.b = [old + 1, t];
    else node.b = [node.b[0], t];
    node.t = t;
    for (const parent of parents) {
      if (parent.t === old && ITEMS.has(parent.k)) {
        parent.t = t;
        parent.b = [parent.b[0], t];
      }
    }
    const next = siblings[siblings.indexOf(node) + 1];
    if (next?.f === old) next.f = t;
  });
  return nodes;
}

/** The parts of `node` that hold markup: { f, t, c }. */
export function bodies(node) {
  if (node.k === "call") {
    return (node.a ?? []).flatMap((arg) => (arg.c ? bodies(arg.c) : []));
  }
  if (node.k === "term") {
    const inTerm = (n) => n.f < node.x[1];
    const c = node.c ?? [];
    return [
      { f: node.x[0], t: node.x[1], c: c.filter(inTerm) },
      { f: node.b[0], t: node.b[1], c: c.filter((n) => !inTerm(n)) },
    ];
  }
  if (node.k === "ref") return (node.c ?? []).flatMap(bodies);
  if (["heading", "list", "enum", "strong", "emph", "content"].includes(node.k)) {
    return [{ f: node.b[0], t: node.b[1], c: node.c ?? [] }];
  }
  return [];
}

export function walk(nodes, visit, parents = []) {
  for (const node of nodes) {
    if (visit(node, parents, nodes) === false) continue;
    for (const body of bodies(node)) walk(body.c, visit, [...parents, node]);
  }
}

/**
 * The nodes whose content `pos` is in, outermost first. At its edges, a
 * position is still in the content.
 */
export function pathAt(nodes, pos) {
  const path = [];
  let level = nodes;
  outer: for (;;) {
    for (const node of level) {
      if (node.f > pos || node.t < pos) continue;
      for (const body of bodies(node)) {
        if (body.f <= pos && pos <= body.t) {
          path.push(node);
          level = body.c;
          continue outer;
        }
      }
    }
    return path;
  }
}

/** The markup `pos` is in: its range, nodes, and the node it belongs to. */
export function markupAt(nodes, pos, length) {
  let at = { f: 0, t: length, c: nodes, node: null };
  for (const node of pathAt(nodes, pos)) {
    if (INLINE.has(node.k) || isMark(node)) continue;
    const body = bodies(node).find((b) => b.f <= pos && pos <= b.t);
    at = { ...body, node };
  }
  return at;
}

const INLINE = new Set(["strong", "emph"]);

// Functions that only change how a piece of text looks. Their text is edited
// in place, and shown like this.
export const MARKS = {
  strong: "strong",
  emph: "emph",
  underline: "underline",
  strike: "strike",
  overline: "overline",
  highlight: "highlight",
  sub: "sub",
  super: "super",
  smallcaps: "smallcaps",
  text: "text",
  link: "link",
};

/** The content block after a call's parentheses, if it has just one. */
export function trailing(node) {
  const after = (node.a ?? []).filter((a) => a.after);
  return after.length === 1 ? after[0] : null;
}

/** Whether `node` is a call that only changes how its text looks. */
export function isMark(node) {
  return (
    node.k === "call" &&
    Object.hasOwn(MARKS, node.s) &&
    Boolean(trailing(node)) &&
    !(trailing(node).c.c ?? []).some((n) => n.k === "par" || ITEMS.has(n.k) || n.k === "heading")
  );
}

export const markName = (node) =>
  node.k === "strong" || node.k === "emph" || node.k === "raw"
    ? node.k
    : isMark(node)
      ? MARKS[node.s]
      : null;

/** The range of text in a mark, whichever way it's written. */
export function markBody(node) {
  if (node.k !== "call") return node.b;
  return trailing(node).c.b;
}

export const ITEMS = new Set(["list", "enum", "term"]);

export const namedArg = (node, name) => (node.a ?? []).find((a) => a.n === name);
export const positional = (node) => (node.a ?? []).filter((a) => !a.n);

// Calls that break the paragraph they're in.
const BLOCK_CALLS = new Set([
  "align",
  "block",
  "bibliography",
  "colbreak",
  "columns",
  "divider",
  "figure",
  "grid",
  "heading",
  "image",
  "line",
  "math.equation",
  "outline",
  "pad",
  "page",
  "pagebreak",
  "place",
  "rect",
  "stack",
  "table",
  "title",
  "v",
]);

/** Whether `node` stands apart from the text around it. */
export function isBlock(node) {
  switch (node.k) {
    case "heading":
    case "list":
    case "enum":
    case "term":
    case "setup":
    case "include":
      return true;
    case "math":
    case "raw":
      return Boolean(node.block);
    case "call":
      if (node.s === "quote") return namedArg(node, "block")?.s === "true";
      return BLOCK_CALLS.has(node.s);
    default:
      return false;
  }
}

/**
 * Splits markup into blocks, the way it reads on the page:
 *
 *   { kind: "text", f, t, nodes }   a paragraph, or part of one
 *   { kind: "node", f, t, node }    something that stands apart; `label` when
 *                                   it's followed by one, which is included
 *
 * with `gap`, the range between a block and the one before it.
 */
export function blocks({ f, t, c }, doc) {
  const text = (a, b) => doc.sliceString(a, b);
  const out = [];
  let end = f; // of the last block
  let run = null;

  const close = (to) => {
    if (!run) return;
    // Without the spaces and line breaks around it.
    while (run.nodes.at(-1)?.k === "soft" && !text(run.nodes.at(-1).t, to).trim()) run.nodes.pop();
    const raw = text(run.f, to);
    const start = run.nodes[0]?.f ?? to;
    const lead = Math.min(raw.length - raw.trimStart().length, start - run.f);
    const last = run.nodes.at(-1)?.t ?? run.f;
    const tail = Math.min(raw.length - raw.trimEnd().length, to - last);
    if (raw.trim()) {
      // Spaces at the end stay: the next word may be on its way.
      const spaces = /^[ \t]*/.exec(text(to - tail, Math.min(t, to - tail + 80)))[0].length;
      push({ kind: "text", f: run.f + lead, t: to - tail + spaces, nodes: run.nodes });
    }
    run = null;
  };
  const push = (block) => {
    block.gap = [end, block.f];
    end = block.t;
    out.push(block);
  };
  const openAt = (pos) => (run ??= { f: pos, nodes: [] });

  let pos = f;
  for (let i = 0; i < c.length; i++) {
    const node = c[i];
    if (node.f > pos && !run && text(pos, node.f).trim()) openAt(pos);
    pos = node.t;
    if (node.k === "par") {
      close(node.f);
      continue;
    }
    if (node.k === "soft") {
      const before = c[i - 1];
      const after = c[i + 1];
      const apart = (n, at) =>
        n && at && (isBlock(n) || (n.k === "comment" && alone(c, n, f, t, text)));
      if (
        !run ||
        apart(before, before?.t === node.f) ||
        apart(after, after?.f === node.t) ||
        (before?.k === "label" && out.at(-1)?.label === before)
      ) {
        close(node.f);
      } else {
        run.nodes.push(node);
      }
      continue;
    }
    if (isBlock(node) || (node.k === "comment" && alone(c, node, f, t, text))) {
      close(node.f);
      const block = { kind: "node", f: node.f, t: node.t, node };
      if (!ITEMS.has(node.k)) {
        // A label names what's before it, on the same line or the next.
        let j = i + 1;
        if (c[j]?.k === "soft" && c[j].f === node.t && node.k !== "heading") j++;
        const label = c[j];
        const between = label?.k === "label" ? text(node.t, label.f) : "x";
        if (!between.trim() && node.k !== "setup") {
          block.label = label;
          block.t = label.t;
          pos = label.t;
          i = j;
        }
      }
      push(block);
      continue;
    }
    openAt(node.f).nodes.push(node);
  }
  if (!run && pos < t && text(pos, t).trim()) openAt(pos);
  close(t);
  return out;
}

/** Whether `node` has its line, or lines, to itself. */
function alone(siblings, node, f, t, text) {
  const i = siblings.indexOf(node);
  const breaks = (n) => n && (n.k === "par" || n.k === "soft");
  const start =
    i === 0 ? !text(f, node.f).trim() : breaks(siblings[i - 1]) && siblings[i - 1].t === node.f;
  const end =
    i === siblings.length - 1
      ? !text(node.t, t).trim()
      : breaks(siblings[i + 1]) && siblings[i + 1].f === node.t;
  return start && end;
}

/** What `node` or a range of markup says, without its markers. */
export function plainText(doc, f, t, nodes) {
  let out = "";
  let pos = f;
  const add = (to) => {
    if (to > pos) out += doc.sliceString(pos, to);
  };
  for (const node of nodes ?? []) {
    if (node.t <= f || node.f >= t) continue;
    add(node.f);
    pos = node.t;
    if (node.k === "esc") out += node.s;
    else if (node.k === "soft" || node.k === "par" || node.k === "br") out += " ";
    else if (node.k === "raw") out += doc.sliceString(node.b[0], node.b[1]);
    else if (node.k === "quote" || node.k === "link" || node.k === "math") {
      out += doc.sliceString(node.f, node.t);
    } else if (node.k === "strong" || node.k === "emph" || isMark(node)) {
      const [from, to] = markBody(node);
      out += plainText(doc, from, to, node.k === "call" ? trailing(node).c.c : node.c);
    }
  }
  add(t);
  return out;
}
