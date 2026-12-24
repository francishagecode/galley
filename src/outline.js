// The outline in the sidebar: the headings of the open file, or of the whole
// document as the engine sees it, with the one the cursor is under marked.

import { h } from "./dom.js";

/** A heading's text as it reads, without the markup and the label after it. */
export function plainHeading(text) {
  return text
    .replace(/\s*<[\w.:-]+>\s*$/, "")
    .replace(/\\(.)/g, "$1")
    .replace(/#[\w.-]+(\([^()]*\))?\[([^\]]*)\]/g, "$2")
    .replace(/(^|[^\w\\])[*_]([^*_]+)[*_](?!\w)/g, "$1$2")
    .trim();
}

/** The headings and page breaks written in a file, from its lines. */
export function fileOutline(lines) {
  const items = [];
  let offset = 0;
  let fence = 0; // how many backticks opened the code block we're in
  for (const line of lines) {
    const ticks = /^\s*(`{3,})/.exec(line)?.[1].length ?? 0;
    if (fence) {
      if (ticks >= fence) fence = 0;
    } else if (ticks && !line.slice(line.indexOf("`") + ticks).includes("`".repeat(ticks))) {
      fence = ticks;
    } else {
      const heading = /^\s*(={1,6})\s+(\S.*)$/.exec(line);
      if (heading) {
        const text = plainHeading(heading[2]);
        items.push({ type: "heading", level: heading[1].length, text, offset });
      }
      for (const at of line.matchAll(/#pagebreak\b/g)) {
        items.push({ type: "pagebreak", offset: offset + at.index });
      }
    }
    offset += line.length + 1;
  }
  return items;
}

/** The last heading of the file at `path` that begins at or before `offset`; -1 for none. */
export function headingAt(items, path, offset) {
  let found = -1;
  items.forEach((item, i) => {
    if (item.type !== "heading" || (item.path ?? null) !== path) return;
    if (item.offset <= offset) found = i;
  });
  return found;
}

/** `go(item)` goes to a heading or page break. */
export function createOutline(listEl, emptyEl, { go }) {
  let items = [];
  let drawn = null;
  let current = -1;

  function element(item) {
    if (item.type === "pagebreak") {
      return h("div", {
        class: "outline-pagebreak",
        role: "button",
        "aria-label": "Page break",
        title: "Page break",
        tabIndex: 0,
      });
    }
    const page = item.page == null ? "" : ` (page ${item.page + 1})`;
    return h(
      "a",
      {
        class: `outline-item level-${Math.min(item.level, 6)}`,
        href: "#",
        tabIndex: 0,
        title: `${item.text}${page}`,
      },
      item.number && h("span", { class: "outline-number" }, item.number),
      item.text,
    );
  }

  const itemOf = (target) => {
    const el = target.closest(".outline-item, .outline-pagebreak");
    return el && items[[...listEl.children].indexOf(el)];
  };
  listEl.addEventListener("click", (e) => {
    const item = itemOf(e.target);
    if (!item) return;
    e.preventDefault();
    go(item);
  });
  listEl.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      const at = [...listEl.children].indexOf(document.activeElement);
      listEl.children[at + step]?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      const item = itemOf(e.target);
      if (item) go(item);
    } else return;
    e.preventDefault();
  });

  function mark(index) {
    if (index === current) return;
    listEl.children[current]?.removeAttribute("aria-current");
    current = index;
    const el = listEl.children[index];
    el?.setAttribute("aria-current", "true");
    // Not while it's being walked through with the keyboard or the wheel.
    if (el && !listEl.matches(":hover, :focus-within")) el.scrollIntoView({ block: "nearest" });
  }

  return {
    /** Shows `next`; only what's drawn differently makes it draw again. */
    show(next) {
      items = next;
      const now = JSON.stringify(
        next.map((i) => [i.type, i.level, i.number, i.text, i.page ?? null]),
      );
      if (now === drawn) return;
      drawn = now;
      const at = [...listEl.children].indexOf(document.activeElement);
      listEl.replaceChildren(...next.map(element));
      emptyEl.hidden = next.length > 0;
      current = -1;
      if (at >= 0) listEl.children[Math.min(at, next.length - 1)]?.focus();
    },
    /** Marks the heading the cursor is under. */
    follow: (path, offset) => mark(headingAt(items, path, offset)),
    get items() {
      return items;
    },
  };
}
