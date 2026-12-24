// What the visual editor shows in place of source text.
import { WidgetType } from "@codemirror/view";

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

const ICONS = {
  setup: "M3 4.5h6M12 4.5h1M3 8h1M7 8h6M3 11.5h5M11 11.5h2M9 3v3M4 6.5v3M8 10v3",
  comment: "M3 3.5h10v7H7.5L5 12.5v-2H3z",
  include: "M4 2.5h5l3 3v8H4zM9 2.5v3h3",
  function: "M10.5 3.5c-1.6-.6-2.6.2-2.9 1.8l-1.1 6c-.3 1.3-1 1.7-2 1.3M5.5 7h4.5",
  label: "M3 3.5h4.6L13 9l-4 4-6-5.4zM5.6 6h.01",
  space: "M4 3h8M4 13h8M8 5v6M6.5 6.5 8 5l1.5 1.5M6.5 9.5 8 11l1.5-1.5",
};

/** An icon as an SVG element, from the 16 px grid the app's icons use. */
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

class Widget extends WidgetType {
  constructor(props) {
    super();
    Object.assign(this, props);
    this.key = JSON.stringify(props);
  }
  eq(other) {
    return other.key === this.key;
  }
  ignoreEvent() {
    return false;
  }
}

/** Text that isn't in the source, or stands for something else there. */
export class TextWidget extends Widget {
  constructor(text, cls = "") {
    super({ text, cls });
  }
  toDOM() {
    return el("span", `cm-v-text-widget ${this.cls}`, this.text);
  }
}

export class NumberWidget extends Widget {
  constructor(text) {
    super({ text });
  }
  toDOM() {
    return el("span", "cm-v-number", this.text);
  }
}

export class FigureLabelWidget extends Widget {
  constructor(text) {
    super({ text });
  }
  toDOM() {
    return el("span", "cm-v-figure-label", this.text);
  }
}

export class GapWidget extends Widget {
  constructor() {
    super({});
  }
  toDOM() {
    return el("span", "cm-v-gap");
  }
}

export class LineBreakWidget extends Widget {
  constructor() {
    super({});
  }
  get lineBreaks() {
    return 1;
  }
  toDOM() {
    const span = el("span", "cm-v-br");
    span.append(el("br"));
    return span;
  }
}

export class BulletWidget extends Widget {
  constructor(text, kind) {
    super({ text, kind });
  }
  toDOM() {
    return el("span", `cm-v-bullet cm-v-bullet-${this.kind}`, this.text);
  }
}

const CHIP_TITLES = {
  setup: "Document setup",
  comment: "Comment, not in the document",
  include: "Included file",
  label: "Label, to refer to this",
  space: "Space",
};

/** A small tag for something that isn't text: setup code, a comment, a label. */
export class ChipWidget extends Widget {
  constructor(kind, text, selected) {
    super({ kind, text, selected });
  }
  toDOM() {
    const { kind, text, selected } = this;
    const chip = el("span", `cm-v-chip cm-v-chip-${kind}${selected ? " is-selected" : ""}`);
    chip.dataset.unit = kind;
    if (CHIP_TITLES[kind]) chip.title = CHIP_TITLES[kind];
    if (ICONS[kind]) chip.append(icon(kind));
    if (kind === "setup") chip.append(el("b", "", "Setup"));
    if (kind === "break") chip.append(el("i"));
    if (text) chip.append(el("span", "", text));
    if (kind === "break") chip.append(el("i"));
    if (kind === "include") {
      const open = el("button", "cm-v-chip-open", "Open");
      open.type = "button";
      open.dataset.open = text;
      chip.append(open);
    }
    return chip;
  }
}

/** The language of a code block, which can be changed. */
export class LangWidget extends Widget {
  constructor(lang) {
    super({ lang });
  }
  toDOM() {
    const button = el("button", "cm-v-lang", this.lang || "plain text");
    button.type = "button";
    button.title = "Change the language";
    button.dataset.lang = this.lang;
    return button;
  }
}

/** What the engine made of a piece of source, or the source until it has. */
export class RenderedWidget extends WidgetType {
  constructor(props) {
    super();
    Object.assign(this, props);
  }
  eq(other) {
    return (
      other.frag?.hash === this.frag?.hash &&
      other.kind === this.kind &&
      other.block === this.block &&
      other.selected === this.selected &&
      other.label === this.label &&
      other.share === this.share &&
      (Boolean(this.frag) || other.source === this.source)
    );
  }
  ignoreEvent() {
    return false;
  }
  toDOM() {
    const { kind, block, selected, frag, label } = this;
    const box = el(
      "span",
      `cm-v-render cm-v-render-${kind} ${block ? "is-block" : "is-inline"}${selected ? " is-selected" : ""}`,
    );
    box.dataset.unit = kind;
    const text = this.asText && (this.share ?? frag?.text);
    if (text) {
      box.append(el("span", `cm-v-as-text is-${kind}`, text));
    } else if (frag?.svg) {
      box.append(picture(frag, block));
    } else {
      box.classList.add("is-source");
      const source = this.source.replace(/\s+/g, " ").slice(0, 120);
      box.append(el("code", "", source));
      if (this.missing) box.title = this.missing;
    }
    if (label) {
      const tag = el("span", "cm-v-tag", label);
      tag.title = CHIP_TITLES.label;
      box.append(tag);
    }
    return box;
  }
}

/** A fragment's picture, sized relative to the editor's text. */
export function picture(frag, block) {
  const em = (n) => `calc(var(--v-font) * ${(n / frag.base).toFixed(4)})`;
  const url = frag.url;
  let image;
  if (frag.plain) {
    // Only black: drawn in the colour of the text around it, whatever the theme.
    image = el("span", "cm-v-ink");
    image.style.maskImage = `url("${url}")`;
  } else {
    image = el("img", "cm-v-paper");
    image.src = url;
    image.alt = frag.text;
    image.draggable = false;
  }
  image.setAttribute("role", "img");
  image.setAttribute("aria-label", frag.text);
  image.style.width = em(frag.width);
  image.style.aspectRatio = `${Math.max(frag.width, 0.1)} / ${Math.max(frag.height, 0.1)}`;
  if (!block) {
    image.style.verticalAlign = `calc(var(--v-font) * ${((frag.baseline - frag.height) / frag.base).toFixed(4)})`;
  }
  return image;
}

/** Adds what `picture` needs to a fragment as the engine sends it. */
export function prepare(fragment, base) {
  const { svg } = fragment;
  const colors = svg?.match(/(?:fill|stroke|stop-color)="[^"]+"/g) ?? [];
  const plain = colors.every((c) => /"(none|#000000|#000|nonzero|evenodd)"$/.test(c));
  return {
    ...fragment,
    base,
    plain: plain && !svg?.includes("<image"),
    url: svg && `data:image/svg+xml,${encodeURIComponent(svg)}`,
  };
}

/** How tables are shown: set by table-editor.js, which needs all the rest. */
export const tables = { mount: null, update: null };

/** A table as a grid of cells to type in. */
export class TableWidget extends WidgetType {
  constructor(props) {
    super();
    Object.assign(this, props);
    const { table, label } = props;
    this.key = JSON.stringify([
      table.columns,
      table.rows.map((r) => [r.kind, r.cells.length]),
      table.align,
      label,
      props.at,
    ]);
  }
  // Text typed in a cell is there already; see `updateTable`.
  eq() {
    return false;
  }
  updateDOM(dom, view) {
    return tables.update(dom, this, view);
  }
  toDOM(view) {
    return tables.mount(this, view);
  }
  destroy(dom) {
    dom.unmount?.();
  }
  ignoreEvent() {
    return true;
  }
}
