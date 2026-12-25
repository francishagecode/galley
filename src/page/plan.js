// Where a cursor can be when the page itself is edited. It's the visual editor's
// layout (../visual/layout.js) without what that shows: Typst has already laid
// the document out. What differs is that everything written in the document can
// be edited in place, the cells of a table and the caption of a figure too, and
// that what isn't on the page is stepped over.
import { Decoration } from "@codemirror/view";
import { Layout } from "../visual/layout.js";
import { bodies, isMark } from "../visual/tree.js";

export function pageLayout(doc, nodes, sel) {
  return new PageLayout(doc, sel, () => null).run(nodes);
}

/** Shows nothing on the page itself. */
const isUnseen = (node) =>
  ["setup", "comment"].includes(node.k) || ["pagebreak", "colbreak", "v"].includes(node.s);

class PageLayout extends Layout {
  run(nodes) {
    return { ...super.run(nodes), decorations: Decoration.none, wants: [] };
  }

  cover() {}
  widget() {}
  mark() {}
  line() {}
  lineDecorations() {}

  source(f, t) {
    this.code.push([f, t]);
  }

  opener(f, t, k) {
    this.hide(f, t, k);
  }

  setup(block) {
    this.unseen(block.f, block.t, "setup", block.node, true);
  }

  comment(node, _ctx, block) {
    this.unseen(node.f, node.t, "comment", node, block);
  }

  unseen(f, t, kind, node, block) {
    if (this.isOpen(f, t)) {
      this.units.push({ f, t, kind, node, block });
      return this.source(f, t);
    }
    // Not a unit: there's nothing there to select.
    this.units.push({ f, t, kind, node, block: false, unseen: true });
    this.hide(f, t, block ? "x" : "m");
  }

  rendered(block) {
    const { f, t, node, label } = block;
    if (isUnseen(node)) return this.unseen(f, t, node.s ?? node.k, node, true);
    this.units.push({ f, t, kind: node.k, node, label, block: true });
    if (this.isOpen(f, t)) return this.source(f, t);
    this.solid.push([f, t]);
  }

  call(block, ctx) {
    if (!this.contents(block, ctx, true)) this.rendered(block, ctx);
  }

  inlineUnit(node, options) {
    const { f, t } = node;
    if (node.k === "call" && !isMark(node)) {
      const footnote = node.s === "footnote";
      if (this.contents({ f, t, node }, {}, false, footnote ? "footnote" : "box")) return;
    }
    super.inlineUnit(node, options);
  }

  chipUnit(node, kind) {
    this.unseen(node.f, node.t, kind, node, false);
  }

  label(from, label) {
    this.hide(from, label.t, "m");
  }

  /** The content written in a call, wherever in its arguments that is. */
  contents(block, ctx, isBlock, kind = block.node.s === "table" ? "table" : "box") {
    const { f, t, node, label } = block;
    const parts = node.k === "call" ? bodies(node).sort((a, b) => a.f - b.f) : [];
    if (!parts.length) return false;
    // Still typing the call.
    if (!parts.some((p) => this.isWithin(p.f, p.t)) && this.isOpen(f, t)) {
      this.units.push({ f, t, kind, node, label, block: isBlock });
      this.source(f, t);
      return true;
    }
    this.units.push({ f, t, kind, node, label, block: isBlock, open: kind !== "footnote" });
    // A footnote's text is at the foot of the page, and a cursor beside its
    // number is somewhere else than one at either end of that.
    const isAway = kind === "footnote";
    const apart = (from, to) => from < to && this.hidden.push({ f: from, t: to, k: "s", at: from });
    let pos = f;
    parts.forEach((part, i) => {
      if (part.f < pos) return;
      if (i || isAway) apart(pos, part.f);
      else this.hide(pos, part.f, isBlock ? "p" : "m");
      if (this.text(part.f, part.t).trim()) {
        if (isBlock) this.markup(part, ctx);
        else this.inline(part.c, ctx);
      }
      pos = part.t;
    });
    if (isAway) apart(pos, t);
    else this.hide(pos, t, isBlock ? "q" : "m");
    return true;
  }

  /** A figure is no different from other calls here. */
  figure(block, ctx) {
    return this.contents(block, ctx, true);
  }
}
