// Decides how a document looks in the visual editor: which of its text is
// hidden (markers), how the rest is styled, and what is shown as a widget
// instead. The text itself never changes, so whatever this can't show well is
// at worst shown as it's written.
import { RangeSetBuilder, RangeValue } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import {
  ITEMS,
  blocks,
  isMark,
  markBody,
  markName,
  namedArg,
  plainText,
  positional,
  trailing,
} from "./tree.js";
import { colorOf, lengthOf } from "./values.js";
import { simpleTable } from "./table-model.js";
import {
  BulletWidget,
  ChipWidget,
  FigureLabelWidget,
  GapWidget,
  LangWidget,
  LineBreakWidget,
  NumberWidget,
  RenderedWidget,
  TableWidget,
  TextWidget,
} from "./widgets.js";

/**
 * Lays out `nodes`, the structure of `doc`, with `sel` ({ from, to }) selected.
 * `fragment(f, t)` is the engine's rendering of what's at a range, if known.
 *
 * Returns
 *   decorations  what CodeMirror shows
 *   atomic       ranges the cursor can't be inside of: [from, to] pairs
 *   runs         hidden text by place, with where in it a cursor can be
 *   units        what's shown as one thing: { f, t, kind, node, ... }
 *   wants        what to ask the engine to render: { f, t, inline, text }
 *   code         ranges shown as source because the selection is in them
 *   asked        what this depends on about the selection
 */
export function layout(doc, nodes, sel, fragment = () => null) {
  return new Layout(doc, sel, fragment).run(nodes);
}

const hide = Decoration.replace({});

/** How a layout depends on what's selected. */
export const SELECTION = {
  // Within a range, but not all of it: its source is shown.
  in: ({ from, to }, f, t) =>
    from >= f && to <= t && !(from === f && to === t) && (from !== to || (from > f && from < t)),
  // The same, or right after it while it's being typed.
  open: (sel, f, t) => SELECTION.in(sel, f, t) || sel.typing === t,
  // Within its edges.
  within: ({ from, to }, f, t) => from >= f && to <= t,
  // Exactly it.
  is: ({ from, to }, f, t) => from === f && to === t && f < t,
};

const atom = new (class extends RangeValue {})();

/** The ranges in `pairs`, in order, as CodeMirror wants them. */
export function atomicSet(pairs) {
  const builder = new RangeSetBuilder();
  let end = 0;
  for (const [f, t] of pairs) {
    if (f >= end && t > f) builder.add(f, (end = t), atom);
  }
  return builder.finish();
}

/**
 * Hidden text from `f` to `t`, with the places in it where a cursor can be and
 * the line break after each but the last. Those are kept from its start on, so
 * that moving a run, as every letter typed before it does, is only that.
 */
export class Run {
  constructor(f, t, own) {
    this.f = f;
    this.t = t;
    this.own = own;
  }

  static at(f, t, stops, breaks) {
    const from = (pos) => pos - f;
    return new Run(f, t, { stops: stops.map(from), breaks: breaks.map(from) });
  }

  get stops() {
    return this.own.stops.map((at) => at + this.f);
  }

  get breaks() {
    return this.own.breaks.map((at) => at + this.f);
  }

  moved(by) {
    return new Run(this.f + by, this.t + by, this.own);
  }
}

export class Layout {
  constructor(doc, sel, fragment) {
    this.doc = doc;
    this.sel = sel;
    this.fragment = fragment;
    this.shares = new Map();
    this.deco = [];
    this.lines = []; // { pos, cls, style }
    this.covers = []; // replaced ranges
    this.hidden = []; // those with no width: { f, t, k }
    this.solid = []; // replaced ranges that show something
    this.units = [];
    this.wants = [];
    this.code = [];
    this.asked = [];
  }

  run(nodes) {
    const body = { f: 0, t: this.doc.length, c: nodes };
    this.markup(body, { cls: "", indent: 0, depth: 0, top: true });
    this.lineDecorations();
    const { runs, atomic } = joinRuns(this.hidden);
    for (const [f, t] of this.solid) atomic.push([f, t]);
    atomic.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return {
      decorations: Decoration.set(this.deco, true),
      atomic,
      runs,
      units: this.units,
      wants: this.wants,
      code: this.code,
      asked: this.asked,
    };
  }

  text(f, t) {
    return this.doc.sliceString(f, t);
  }

  // ---- What the rest is made of.

  /**
   * Hides a range. `k` says where a cursor next to it goes: "m" is a marker in
   * a line of text, "p" what comes before a block's text, "q" what comes after
   * it, "s" what separates two blocks, and "x" a block that can't be seen.
   */
  hide(f, t, k) {
    if (f >= t) return;
    this.cover(f, t, hide);
    this.hidden.push({ f, t, k });
  }

  cover(f, t, deco) {
    this.covers.push([f, t]);
    this.deco.push(deco.range(f, t));
  }

  /** Shows `widget` instead of a range that the cursor steps over. */
  replace(f, t, widget) {
    this.cover(f, t, Decoration.replace({ widget }));
    this.solid.push([f, t]);
  }

  /** A widget that's part of what is hidden there: a list item's bullet. */
  prefix(f, t, widget) {
    this.cover(f, t, Decoration.replace({ widget }));
    this.hidden.push({ f, t, k: "p" });
  }

  widget(pos, widget, side = -1) {
    this.deco.push(Decoration.widget({ widget, side }).range(pos));
  }

  mark(f, t, spec) {
    if (f < t) this.deco.push(Decoration.mark(spec).range(f, t));
  }

  line(pos, ctx, cls = "", style = "") {
    const indent = ctx.indent
      ? `padding-left:calc(var(--v-edge) + ${ctx.indent} * var(--v-step));`
      : "";
    this.lines.push({ pos, cls: `${ctx.cls} ${cls}`, style: indent + (ctx.style ?? "") + style });
  }

  /** Whether the selection is within a range, and so its source is shown. */
  isIn(f, t) {
    return this.ask("in", f, t);
  }

  /** The same for code, which may go on after what is there. */
  isOpen(f, t) {
    return this.ask("open", f, t);
  }

  isWithin(f, t) {
    return this.ask("within", f, t);
  }

  isSelected(f, t) {
    return this.ask("is", f, t);
  }

  ask(how, f, t) {
    const was = SELECTION[how](this.sel, f, t);
    this.asked.push({ how, f, t, was });
    return was;
  }

  /** Shows a range as it's written. */
  source(f, t, ctx, block) {
    this.code.push([f, t]);
    this.mark(f, t, { class: block ? "cm-v-source" : "cm-v-source cm-v-source-inline" });
    if (!block) return;
    const last = this.doc.lineAt(t).number;
    for (let n = this.doc.lineAt(f).number; n <= last; n++) {
      const line = this.doc.line(n);
      const at = Math.max(line.from, f);
      const edge = `${at === f ? " is-first" : ""}${n === last ? " is-last" : ""}`;
      this.line(at, ctx, `cm-v-source-line${edge}`);
    }
  }

  // ---- Blocks.

  markup(body, ctx) {
    const list = grouped(blocks(body, this.doc));
    if (!list.length) {
      this.gap(body.f, body.t, ctx, { first: true, last: true });
      return;
    }
    let count = 0;
    list.forEach((block, i) => {
      const [from, to] = block.gap;
      this.gap(from, to, ctx, { first: i === 0 });
      const node = block.kind === "node" ? block.node : null;
      if (node?.k === "enum") {
        count = node.n ?? count + 1;
      } else if (!node || node.k !== "comment") {
        count = 0;
      }
      this.block(block, ctx, count);
    });
    this.gap(list.at(-1).t, body.t, ctx, { last: true });
  }

  /**
   * What's between two blocks: a line break or two, of which only one is left.
   * More blank lines are empty paragraphs. The page doesn't show those, but
   * they're where someone who presses Enter twice is.
   */
  gap(from, to, ctx, { first = false, last = false }) {
    const text = this.text(from, to);
    const breaks = [];
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) breaks.push(from + i);
    const n = breaks.length;
    const half = Math.floor(n / 2);
    const only = first && last;
    const empty = first || last ? half : Math.max(0, half - 1);

    // The line breaks that stay, and where a cursor can be: before the gap,
    // in each empty paragraph and after the gap.
    const kept = [];
    const stops = [];
    if (first && !only) {
      for (let j = 0; j < empty; j++) {
        stops.push(breaks[2 * j]);
        kept.push(j < empty - 1 ? breaks[2 * j + 1] : breaks[n - 1]);
      }
      stops.push(to);
    } else {
      stops.push(from);
      for (let j = 1; j <= empty; j++) {
        stops.push(breaks[2 * j] ?? to);
        kept.push(breaks[2 * j - 1]);
      }
      if (!last) {
        if (n) kept.push(breaks[n - 1]);
        stops.push(to);
      }
    }

    let pos = from;
    for (const at of [...kept, to]) {
      if (at > pos) this.cover(pos, at, hide);
      pos = at + 1;
    }
    if (first && stops[0] > from) this.hidden.push({ f: from, t: stops[0], k: "p" });
    for (let j = 1; j < stops.length; j++) {
      if (stops[j] > stops[j - 1]) {
        const at = kept[j - 1]; // the line break that's between them on screen
        this.hidden.push({ f: stops[j - 1], t: stops[j], k: n ? "s" : "m", at });
      }
    }
    if (last && stops.at(-1) < to) this.hidden.push({ f: stops.at(-1), t: to, k: "q" });

    const empties = first
      ? stops.slice(0, only ? undefined : -1)
      : stops.slice(1, last ? undefined : -1);
    for (const at of empties) this.line(at, ctx, "cm-v-p cm-v-empty");
  }

  block(block, ctx, count) {
    if (block.kind === "text") {
      const [node, more] = block.nodes;
      if (node && !more && node.f === block.f && node.t === block.t && !markName(node)) {
        if (this.alone(node, ctx)) return;
      }
      this.lineClass = "cm-v-p";
      this.line(block.f, ctx, this.lineClass);
      this.inline(block.nodes, ctx);
      return;
    }
    const { node, label } = block;
    switch (node.k) {
      case "heading":
        this.heading(node, ctx);
        if (label) this.label(node.t, label);
        return;
      case "list":
      case "enum":
      case "term":
        return this.item(node, ctx, count);
      case "raw":
        return this.codeBlock(node, label, ctx);
      case "math":
        return this.math(block, ctx);
      case "setup":
        return this.setup(block, ctx);
      case "comment":
        return this.comment(node, ctx, true);
      case "call":
        return this.call(block, ctx);
      default:
        return this.rendered(block, ctx, { kind: node.k });
    }
  }

  /** A call and the like with a paragraph to itself. */
  alone(node, ctx) {
    if (!["call", "name", "code"].includes(node.k)) return false;
    this.call({ f: node.f, t: node.t, node }, ctx);
    return true;
  }

  heading(node, ctx) {
    const level = Math.min(node.n ?? 1, 6);
    if (!this.hasSpace(node)) {
      this.line(node.f, ctx, "cm-v-p");
      return this.inline(node.c ?? [], ctx);
    }
    this.lineClass = `cm-v-p cm-v-h cm-v-h${level}`;
    this.line(node.f, ctx, this.lineClass);
    this.hide(node.f, node.b[0], "p");
    this.inline(node.c ?? [], ctx);
    if (node.b[0] === node.b[1]) {
      this.widget(node.b[0], new TextWidget(`Heading ${level}`, "cm-v-placeholder"), 1);
      return;
    }
    // Its number, as in the document.
    this.wants.push({ f: node.f, t: node.t, inline: false, text: true });
    const shown = this.fragment(node.f, node.t)?.text;
    if (shown) {
      const words = squash(plainText(this.doc, node.b[0], node.b[1], node.c));
      const all = squash(shown);
      if (words && all.length > words.length && all.endsWith(words)) {
        const number = start(shown, all.length - words.length);
        if (/\d|^[ivxlcA-Z]+\W?$/i.test(number) && number.length < 16) {
          this.widget(node.b[0], new NumberWidget(number), -1);
        }
      }
    }
  }

  /** Whether a heading or item's marker is followed by a space (yet). */
  hasSpace(node) {
    const start = node.x ? node.x[0] : node.b[0];
    return /\s/.test(this.text(start - 1, start));
  }

  item(node, ctx, count) {
    const inside = { ...ctx, indent: ctx.indent + 1, depth: ctx.depth + 1 };
    if (!ctx.depth) inside.cls += " cm-v-in-li";
    if (!this.hasSpace(node)) {
      this.line(node.f, ctx, "cm-v-p");
      return this.inline(node.c ?? [], ctx);
    }
    this.line(node.f, inside, `cm-v-li cm-v-${node.k}`);
    if (node.k === "term") {
      const [f, t] = node.x;
      const own = (node.c ?? []).filter((n) => n.f < t);
      this.hide(node.f, f, "p");
      this.mark(f, t, { class: "cm-v-term-name" });
      this.inline(own, inside);
      if (node.b[0] > t) this.replace(t, node.b[0], new GapWidget());
      this.markup({ f: node.b[0], t: node.b[1], c: (node.c ?? []).slice(own.length) }, inside);
      return;
    }
    const bullet = node.k === "enum" ? `${count}.` : ["•", "‣", "–"][Math.min(ctx.depth, 2)];
    this.prefix(node.f, node.b[0], new BulletWidget(bullet, node.k));
    if (node.b[0] < node.b[1]) {
      this.markup({ f: node.b[0], t: node.b[1], c: node.c ?? [] }, inside);
    }
  }

  codeBlock(node, label, ctx) {
    const { doc } = this;
    const end = label ? label.t : node.t;
    const [b0, b1] = node.b;
    const start = node.x ? node.x[1] : b0;
    const firstLine = doc.lineAt(node.f);
    const lastLine = doc.lineAt(node.t);
    // The fences have lines of their own, as usual, and there's a line between.
    const open = this.text(start, firstLine.to);
    const close = this.text(Math.max(lastLine.from, b0), b1);
    if (open.trim() || close.trim() || lastLine.number - firstLine.number < 2) {
      return this.source(node.f, node.t, ctx, true);
    }
    this.units.push({ f: node.f, t: end, kind: "raw", node, label, block: true, open: true });
    this.hide(node.f, firstLine.to + 1, "p");
    this.hide(lastLine.from - 1, node.t, "q");
    const lang = node.x ? this.text(...node.x) : "";
    this.widget(firstLine.to + 1, new LangWidget(lang), -1);
    for (let n = firstLine.number + 1; n < lastLine.number; n++) {
      const edge = `${n === firstLine.number + 1 ? " is-first" : ""}${n === lastLine.number - 1 ? " is-last" : ""}`;
      this.line(doc.line(n).from, ctx, `cm-v-code-line${edge}`);
    }
    if (label) this.label(node.t, label);
  }

  /** A label right after what it names. */
  label(from, label) {
    if (this.isIn(label.f, label.t)) {
      this.source(label.f, label.t, null, false);
      return;
    }
    this.hide(from, label.f, "m");
    this.replace(
      label.f,
      label.t,
      new ChipWidget("label", label.s, this.isSelected(label.f, label.t)),
    );
    this.units.push({ f: label.f, t: label.t, kind: "label", node: label });
  }

  math(block, ctx) {
    const { f, t, node, label } = block;
    this.units.push({ f, t, kind: "math", node, label, block: true, enter: true });
    this.wants.push({ f: node.f, t: node.t, inline: false });
    if (this.isIn(f, t)) return this.source(f, t, ctx, true);
    this.line(f, ctx, "cm-v-p");
    const frag = this.fragment(node.f, node.t);
    this.replace(f, t, this.render("math", node, frag, { block: true, label, f, t }));
  }

  render(kind, node, frag, { block, label, f = node.f, t = node.t, ...rest }) {
    return new RenderedWidget({
      kind,
      block: Boolean(block),
      frag,
      source: this.text(node.f, Math.min(node.t, node.f + 400)),
      label: label?.s ?? null,
      selected: this.isSelected(f, t),
      ...rest,
    });
  }

  setup(block, ctx) {
    const { f, t } = block;
    this.units.push({ f, t, kind: "setup", node: block.node, block: true });
    if (this.isOpen(f, t)) return this.source(f, t, ctx, true);
    this.line(f, ctx, "cm-v-p");
    const parts = block.group.map((n) => this.text(n.f, Math.min(n.t, n.f + 120)));
    this.replace(f, t, new ChipWidget("setup", setupSummary(parts), this.isSelected(f, t)));
  }

  comment(node, ctx, block) {
    const { f, t } = node;
    this.units.push({ f, t, kind: "comment", node, block });
    const open = node.block ? this.isIn(f, t) : this.isOpen(f, t);
    if (open) return this.source(f, t, ctx, block);
    if (block) this.line(f, ctx, "cm-v-p");
    const text = this.text(f, Math.min(t, f + 400)).replace(/^\/[/*]+|\*\/$/g, "");
    this.replace(f, t, new ChipWidget("comment", text.trim(), this.isSelected(f, t)));
  }

  /** What the engine makes of something that can't be edited in place. */
  rendered(block, ctx, { kind = "call" } = {}) {
    const { f, t, node, label } = block;
    this.units.push({ f, t, kind, node, label, block: true });
    if (this.isOpen(f, t)) {
      this.wants.push({ f: node.f, t: node.t, inline: false });
      return this.source(f, t, ctx, true);
    }
    this.line(f, ctx, "cm-v-p");
    if (node.k === "include") {
      return this.replace(f, t, new ChipWidget("include", node.s ?? "", this.isSelected(f, t)));
    }
    if (node.s === "pagebreak" || node.s === "colbreak") {
      const text = node.s === "pagebreak" ? "Page break" : "Column break";
      return this.replace(f, t, new ChipWidget("break", text, this.isSelected(f, t)));
    }
    if (node.s === "v") {
      const amount = positional(node)[0]?.s ?? "";
      const text = `Space${amount && ` · ${amount}`}`;
      return this.replace(f, t, new ChipWidget("space", text, this.isSelected(f, t)));
    }
    this.wants.push({ f: node.f, t: node.t, inline: false });
    const frag = this.fragment(node.f, node.t);
    this.replace(f, t, this.render(kind, node, frag, { block: true, label, f, t }));
  }

  call(block, ctx) {
    const { node } = block;
    const body = node.k === "call" ? trailing(node)?.c : null;
    if (body) {
      const wrap = wrapper(node);
      if (wrap) return this.wrap(block, body, { ...ctx, ...wrap(node, ctx) });
    }
    if (node.s === "figure" && this.figure(block, ctx)) return;
    if (node.s === "table" && this.table(block, node, ctx)) return;
    if (body && !NO_BODY.has(node.s)) return this.box(block, body, ctx);
    return this.rendered(block, ctx);
  }

  /** A call whose content is shown in place, in its own style: `#align(..)[..]`. */
  wrap(block, body, ctx) {
    const { f, t, node, label } = block;
    const [b0, b1] = body.b;
    this.units.push({ f, t, kind: "wrap", node, label, block: true, open: true });
    this.opener(f, b0, "p");
    if (this.text(b0, b1).trim()) {
      this.markup({ f: b0, t: b1, c: body.c ?? [] }, ctx);
    } else {
      this.line(f, ctx, "cm-v-p");
      this.hide(b0, b1, "q");
    }
    const by = namedArg(node, "attribution");
    if (by) {
      const text = by.c ? plainText(this.doc, ...by.c.b, by.c.c) : by.s;
      this.widget(b1, new TextWidget(`— ${text}`, "cm-v-attribution"), 1);
    }
    this.hide(b1, node.t, "q");
    if (label) this.label(node.t, label);
  }

  opener(f, t, k) {
    if (this.isIn(f, t)) {
      this.source(f, t, null, false);
    } else {
      this.hide(f, t, k);
    }
  }

  /**
   * Another function with content, such as one of the document's own: shown as
   * it is on the page, and as a box with the text to edit while it's edited.
   */
  box(block, body, ctx) {
    const { f, t, node, label } = block;
    const [b0, b1] = body.b;
    const frag = this.fragment(node.f, node.t);
    const editing = this.isOpen(f, t);
    const long = b1 - b0 > 1200;
    if (editing && !this.isWithin(b0, b1)) return this.rendered(block, ctx);
    if (!editing && !long && (frag || !this.text(b0, b1).trim())) return this.rendered(block, ctx);
    this.units.push({ f, t, kind: "box", node, label, block: true, open: true, enterAt: b0 });
    this.wants.push({ f: node.f, t: node.t, inline: false });
    this.prefix(f, b0, new ChipWidget("function", node.s, false));
    const inside = { ...ctx, cls: `${ctx.cls} cm-v-box` };
    this.line(f, inside, "is-first");
    if (this.text(b0, b1).trim()) {
      this.markup({ f: b0, t: b1, c: body.c ?? [] }, inside);
    } else {
      this.hide(b0, b1, "q");
    }
    this.hide(b1, node.t, "q");
    this.line(b1, inside, "is-last");
    if (label) this.label(node.t, label);
  }

  /** A figure: what's in it, with its caption to edit below. */
  figure(block, ctx) {
    const { f, t, node, label } = block;
    const [content, more] = positional(node);
    const caption = namedArg(node, "caption");
    if (!content || more || (caption && caption.k !== "content")) return false;
    const cap = caption?.c;
    const inCaption = cap && this.isWithin(...cap.b);
    if (this.isOpen(f, t) && !inCaption) {
      this.units.push({ f, t, kind: "figure", node, label, block: true });
      this.wants.push({ f: content.v[0], t: content.v[1], inline: false });
      this.source(f, t, ctx, true);
      return true;
    }
    this.units.push({ f, t, kind: "figure", node, label, block: true, open: Boolean(cap) });
    const selected = this.isSelected(f, t);
    this.line(f, { ...ctx, cls: `${ctx.cls} cm-v-figure` }, "cm-v-p");
    const table = content.c?.s === "table" ? simpleTable(content.c, this.doc) : null;
    const [from, to] = content.v;
    if (!table) this.wants.push({ f: from, t: to, inline: false });
    const shown = table
      ? new TableWidget({ table, at: from - f, selected })
      : this.render("figure", { f: from, t: to }, this.fragment(from, to), {
          block: true,
          f,
          t,
          name: content.c?.s ?? null,
        });
    if (!cap) {
      this.replace(f, t, shown);
      if (label) this.widget(t, new ChipWidget("label", label.s, false), 1);
      return true;
    }
    const [c0, c1] = cap.b;
    this.cover(f, c0, Decoration.replace({ widget: shown }));
    this.hidden.push({ f, t: c0, k: "p" });
    // "Figure 1: ", as in the document.
    this.wants.push({ f: cap.f, t: cap.t, inline: false, text: true });
    const text = this.fragment(cap.f, cap.t)?.text ?? "";
    const words = squash(plainText(this.doc, c0, c1, cap.c)).slice(0, 24);
    const at = words ? text.indexOf(words) : -1;
    this.widget(c0, new FigureLabelWidget(at > 0 ? text.slice(0, at) : ""), -1);
    this.mark(c0, c1, { class: "cm-v-caption" });
    this.inline(cap.c ?? [], ctx);
    if (c0 === c1) this.widget(c0, new TextWidget("Caption", "cm-v-placeholder"), 1);
    this.hide(c1, t, "q");
    if (label) this.widget(t, new ChipWidget("label", label.s, false), 1);
    return true;
  }

  table(block, node, ctx) {
    const { f, t, label } = block;
    const table = simpleTable(node, this.doc);
    if (!table || this.isOpen(f, t)) return false;
    this.units.push({ f, t, kind: "table", node, label, block: true });
    this.line(f, ctx, "cm-v-p");
    const selected = this.isSelected(f, t);
    this.replace(f, t, new TableWidget({ table, at: 0, selected, label: label?.s ?? null }));
    return true;
  }

  // ---- Lines of text.

  inline(nodes, ctx) {
    this.shareCitations(nodes);
    for (let i = 0; i < nodes.length; i++) this.inlineNode(nodes[i], nodes[i + 1], ctx);
  }

  /**
   * Typst sets citations in a row as one, `[1], [2]`, which it says is from the
   * first. Here each gets its own part, or a mark that it's in the first's.
   */
  shareCitations(nodes) {
    for (let i = 0; i < nodes.length; i++) {
      if (!isCitation(nodes[i])) continue;
      const row = [nodes[i]];
      for (let j = i + 1; j < nodes.length; j++) {
        if (nodes[j].k === "soft") continue;
        if (!isCitation(nodes[j]) || this.text(row.at(-1).t, nodes[j].f).trim()) break;
        row.push(nodes[j]);
        i = j;
      }
      const [first, ...rest] = row;
      const whole = rest.length && this.fragment(first.f, first.t)?.text;
      if (!whole || rest.some((node) => this.fragment(node.f, node.t)?.text)) continue;
      const parts = [/(?<=;)\s+/, /(?<=,)\s+/]
        .map((between) => whole.split(between))
        .find((list) => list.length === row.length);
      row.forEach((node, n) => this.shares.set(node.f, parts ? parts[n] : n ? "+" : whole));
    }
  }

  inlineNode(node, next, ctx) {
    const { f, t } = node;
    switch (node.k) {
      case "strong":
      case "emph":
        this.styled(node, node.b, node.c ?? [], ctx);
        return;
      case "raw":
        this.rawText(node);
        return;
      case "soft":
        if (this.broken === f) {
          // After a `\`: the line break stays.
          const at = f + this.text(f, t).indexOf("\n");
          if (at > f) this.hide(f, at, "m");
          if (t > at + 1) this.hide(at + 1, t, "p");
          this.line(f, ctx, "cm-v-continued");
          this.line(at + 1, ctx, this.lineClass);
        } else {
          this.replace(f, t, new TextWidget(" ", "cm-v-space"));
        }
        return;
      case "br":
        if (next?.k === "soft" && next.f === t) {
          this.hide(f, t, "m");
          this.broken = t;
        } else {
          this.replace(f, t, new LineBreakWidget());
        }
        return;
      case "esc":
        this.replace(f, t, new TextWidget(visible(node.s), node.s === "\u00a0" ? "cm-v-nbsp" : ""));
        return;
      case "quote":
        this.cover(f, t, Decoration.replace({ widget: new TextWidget(this.smartQuote(f)) }));
        return;
      case "link":
        this.mark(f, t, { class: "cm-v-link", attributes: { "data-href": this.text(f, t) } });
        return;
      case "math":
        this.inlineUnit(node, { enter: true });
        return;
      case "comment":
        this.comment(node, ctx, false);
        return;
      case "label":
        this.label(f, node);
        return;
      case "content":
        this.opener(f, node.b[0], "m");
        this.inline(node.c ?? [], ctx);
        this.hide(node.b[1], t, "m");
        return;
      case "call":
        if (isMark(node)) {
          this.styled(node, markBody(node), trailing(node).c.c ?? [], ctx);
          return;
        }
        if (node.s === "linebreak") {
          this.replace(f, t, new LineBreakWidget());
          return;
        }
        if (node.s === "h") {
          this.chipUnit(node, "space", positional(node)[0]?.s ?? "");
          return;
        }
        this.inlineUnit(node, {});
        return;
      case "setup":
        this.chipUnit(node, "setup", setupSummary([this.text(f, t)]));
        return;
      case "include":
        this.chipUnit(node, "include", node.s ?? "");
        return;
      case "list":
      case "enum":
      case "term":
      case "heading":
        this.inline(node.c ?? [], ctx);
        return;
      default:
        this.inlineUnit(node, {});
    }
  }

  chipUnit(node, kind, text) {
    const { f, t } = node;
    this.units.push({ f, t, kind, node });
    if (this.isOpen(f, t)) return this.source(f, t, null, false);
    this.replace(f, t, new ChipWidget(kind, text, this.isSelected(f, t)));
  }

  inlineUnit(node, { enter = false }) {
    const { f, t } = node;
    const kind = node.k === "call" && node.s === "footnote" ? "footnote" : node.k;
    this.units.push({ f, t, kind, node, enter });
    // These read as text, in the app's own type.
    const text = kind === "footnote" || kind === "ref" || node.s === "cite" || node.s === "ref";
    this.wants.push({ f, t, inline: true, text });
    if (enter ? this.isIn(f, t) : this.isOpen(f, t)) return this.source(f, t, null, false);
    const share = this.shares.get(f);
    this.replace(f, t, this.render(kind, node, this.fragment(f, t), { asText: text, share }));
  }

  styled(node, [b0, b1], children, ctx) {
    const { f, t } = node;
    this.opener(f, b0, "m");
    const spec = markSpec(node, this);
    this.mark(b0, b1, spec);
    this.inline(children, ctx);
    this.hide(b1, t, "m");
  }

  rawText(node) {
    const { f, t } = node;
    const [b0, b1] = node.b;
    let from = node.x ? node.x[1] : b0;
    if (node.x && /\s/.test(this.text(from, from + 1))) from++;
    this.hide(f, from, "m");
    this.mark(from, b1, { class: "cm-v-code" });
    this.hide(b1, t, "m");
  }

  /** The quotation mark that `"` or `'` at `pos` stands for. */
  smartQuote(pos) {
    const line = this.doc.lineAt(pos);
    const before = line.text
      .slice(0, pos - line.from)
      .replace(/[*_]+$/, "")
      .slice(-1);
    const opens = !before || /[\s([{\-–—"'/]/.test(before);
    if (this.text(pos, pos + 1) === '"') return opens ? "“" : "”";
    return opens && /\S/.test(line.text.charAt(pos - line.from + 1)) ? "‘" : "’";
  }

  // ---- Lines.

  /**
   * What was hidden can include line breaks, so a line on screen can be several
   * in the text. Its style goes to the first.
   */
  lineDecorations() {
    const { doc } = this;
    const joins = this.covers.filter(([f, t]) => doc.lineAt(f).to < t).sort((a, b) => a[0] - b[0]);
    const starts = joins.map(([f]) => f);
    const shownStart = (pos) => {
      let start = doc.lineAt(pos).from;
      while (start > 0) {
        // The last hidden range that starts before this line break.
        let lo = 0;
        let hi = starts.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (starts[mid] <= start - 1) lo = mid + 1;
          else hi = mid;
        }
        const join = joins[lo - 1];
        if (!join || join[1] < start) break;
        start = doc.lineAt(join[0]).from;
      }
      return start;
    };
    const byStart = new Map();
    for (const { pos, cls, style } of this.lines) {
      const start = shownStart(pos);
      const line = byStart.get(start) ?? { cls: new Set(), style: "" };
      for (const c of cls.split(" ")) if (c) line.cls.add(c);
      line.style = style || line.style;
      byStart.set(start, line);
    }
    for (const [start, { cls, style }] of byStart) {
      const attributes = { class: [...cls].join(" "), ...(style && { style }) };
      this.deco.push(Decoration.line({ attributes }).range(start));
    }
  }
}

// ---------------------------------------------------------------------------
// Where a cursor can be.

/**
 * Joins hidden ranges that touch, and picks the places in each where a cursor
 * can be, which look different or matter: { f, t, stops }. In a line of text
 * that's before all of it, so that typing goes on in the style of the text to
 * the left. `breaks` has the line break after each stop but the last.
 */
export function joinRuns(hidden) {
  const sorted = [...hidden].sort((a, b) => a.f - b.f || a.t - b.t);
  const runs = [];
  let run = null;
  for (const part of sorted) {
    if (run && part.f <= run.t) {
      run.parts.push(part);
      run.t = Math.max(run.t, part.t);
    } else {
      run = { f: part.f, t: part.t, parts: [part] };
      runs.push(run);
    }
  }
  const atomic = [];
  for (const run of runs) {
    run.stops = [];
    run.breaks = [];
    let start = run.f;
    let stop = start;
    let unseen = false;
    for (const part of run.parts) {
      if (part.k === "x") {
        unseen = true;
      } else if (part.k === "s") {
        // Nobody can be at a block that can't be seen.
        if (!unseen) {
          run.stops.push(stop);
          run.breaks.push(part.at ?? part.f);
        }
        unseen = false;
        start = part.t;
        stop = start;
      } else if (part.k === "p") {
        stop = part.t;
      }
    }
    run.stops.push(stop);
    delete run.parts;
    let pos = run.f;
    // In parts for each line, as a click beside a line is on that one.
    const ends = [...run.stops, ...run.breaks, run.t].sort((a, b) => a - b);
    for (const at of ends) {
      if (at > pos) atomic.push([pos, at]);
      pos = at;
    }
  }
  return { runs: runs.map((r) => Run.at(r.f, r.t, r.stops, r.breaks)), atomic };
}

/** Where the cursor goes when it's put at `pos`; `dir` is where it came from. */
export function settle(runs, pos, dir = 0) {
  let lo = 0;
  let hi = runs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (runs[mid].t < pos) lo = mid + 1;
    else hi = mid;
  }
  const run = runs[lo];
  if (!run || run.f > pos) return pos;
  const { stops } = run;
  if (stops.includes(pos)) return pos;
  if (dir > 0) return stops.find((s) => s > pos) ?? stops.at(-1);
  if (dir < 0) return stops.findLast((s) => s < pos) ?? stops[0];
  // The one on the line that `pos` is on.
  const line = run.breaks.findIndex((at) => pos <= at);
  return stops.at(line);
}

// ---------------------------------------------------------------------------

/** Setup code in a row is one thing. Comments between are part of it. */
function grouped(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const block = list[i];
    if (block.node?.k !== "setup") {
      out.push(block);
      continue;
    }
    let last = i;
    for (let j = i + 1; j < list.length; j++) {
      const k = list[j].node?.k;
      if (k === "setup") last = j;
      else if (k !== "comment") break;
    }
    const group = list.slice(i, last + 1);
    out.push({ ...block, t: group.at(-1).t, group: group.map((b) => b.node) });
    i = last;
  }
  return out;
}

/** The first `n` characters of `text`, not counting spaces. */
function start(text, n) {
  let at = 0;
  for (let left = n; left > 0 && at < text.length; at++) if (/\S/.test(text[at])) left--;
  return text.slice(0, at).trim();
}

const isCitation = (node) => node.k === "ref" || (node.k === "call" && node.s === "cite");

function setupSummary(parts) {
  const names = [];
  const add = (name) => name && !names.includes(name) && names.push(name);
  for (const part of parts) {
    const [, word, rest] = /^#?\s*([\w-]+)\s*([^]*)/.exec(part) ?? [];
    if (!/^(import|let|set|show)$/.test(word)) add(word);
    else if (word === "import") add(/^"([^"]+)"/.exec(rest)?.[1].split("/").pop());
    else add(/^[:\s]*([\w-]+(?:\.(?!with\b)[\w-]+)*)/.exec(rest)?.[1]);
  }
  return names.join(", ");
}

const NO_BODY = new Set(["footnote", "place", "context", "rotate", "scale", "stack", "grid"]);

/** How the lines in a call that only places or styles its content look. */
function wrapper(node) {
  switch (node.s) {
    case "align": {
      const [how] = positional(node).filter((a) => !a.after);
      const side = /\b(left|center|right|start|end)\b/.exec(how?.s ?? "")?.[1];
      if (!side) return null;
      return (_, ctx) => ({ cls: ctx.cls.replace(/cm-v-align-\w+/, "") + ` cm-v-align-${side}` });
    }
    case "quote":
      if (namedArg(node, "block")?.s !== "true") return null;
      return (_, ctx) => ({ cls: `${ctx.cls} cm-v-quote` });
    case "heading": {
      const level = +(namedArg(node, "level")?.s ?? namedArg(node, "depth")?.s ?? 1);
      return (_, ctx) => ({ cls: `${ctx.cls} cm-v-h cm-v-h${Math.min(level || 1, 6)}` });
    }
    case "title":
      return (_, ctx) => ({ cls: `${ctx.cls} cm-v-h cm-v-title` });
    case "par":
    case "text":
    case "strong":
    case "emph":
      return (n, ctx) => {
        const style = textStyle(n);
        const cls = n.s === "strong" ? " cm-v-strong" : n.s === "emph" ? " cm-v-emph" : "";
        return { cls: ctx.cls + cls, style: (ctx.style ?? "") + style };
      };
    default:
      return null;
  }
}

/** How `#text(..)` and its like look. */
function textStyle(node) {
  let style = "";
  const add = (name, value) => value && (style += `${name}:${value};`);
  for (const arg of node.a ?? []) {
    const value = arg.s ?? "";
    if (arg.n === "fill" || (!arg.n && !arg.after && arg.k === "code") || arg.k === "call") {
      const color = colorOf(arg);
      if (color && (!arg.n || arg.n === "fill")) add("color", color);
    }
    if (arg.n === "size" || (!arg.n && !arg.after && arg.k === "code")) {
      const size = lengthOf(value);
      if (size) add("font-size", `${size}em`);
    }
    if (arg.n === "weight") add("font-weight", weightOf(value));
    if (arg.n === "style" && /italic|oblique/.test(value)) add("font-style", "italic");
    if (arg.n === "tracking") add("letter-spacing", lengthOf(value) && `${lengthOf(value)}em`);
  }
  return style;
}

const WEIGHTS = {
  thin: 100,
  extralight: 200,
  light: 300,
  regular: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900,
};
const weightOf = (value) => WEIGHTS[value] ?? (/^\d{3}$/.test(value) ? value : null);

function markSpec(node) {
  const name = markName(node);
  if (name === "text") {
    return { class: "cm-v-text", attributes: { style: textStyle(node) } };
  }
  if (name === "highlight") {
    const color = colorOf(namedArg(node, "fill"));
    return {
      class: "cm-v-highlight",
      ...(color && { attributes: { style: `background-color:${color}` } }),
    };
  }
  if (name === "link") {
    const [to] = positional(node).filter((a) => !a.after);
    const href = to?.k === "str" ? to.s : "";
    return { class: "cm-v-link", attributes: { "data-href": href, title: href } };
  }
  return { class: `cm-v-${name}` };
}

const squash = (s) => s.replace(/\s+/g, " ").trim();

/** Characters that can't be seen, as something that can. */
const visible = (s) => (s === "\u00a0" ? "\u00a0" : s === "\u00ad" ? "\u2010" : s);

export { ITEMS };
