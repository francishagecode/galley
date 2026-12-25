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

// So that dropping a heading anywhere else does nothing.
const SECTION_TYPE = "application/x-galley-section";

/**
 * `go(item)` goes to a heading or page break, and `menu(event, item)` shows what
 * can be done with a heading. `grab(item)` resolves to where the section under it
 * can be dragged, `[{ index, drop }]`: before which item, or after the last one,
 * and what happens then (nothing where it is already). `step(item, by)` moves it
 * by one, with Alt and the arrows.
 */
export function createOutline(listEl, emptyEl, { go, menu, grab, step: moveBy }) {
  let items = [];
  let drawn = null;
  let current = -1;
  let moving = false; // with the keyboard, one step at a time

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
        draggable: item.offset != null,
        title: `${item.text}${page}`,
      },
      item.number && h("span", { class: "outline-number" }, item.number),
      item.text,
    );
  }

  /** The phone goes by where an item is in the text (see mobile/index.js). */
  function noteOffset(el, item) {
    if (item.offset == null) delete el.dataset.offset;
    else el.dataset.offset = item.offset;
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
  listEl.addEventListener("contextmenu", (e) => {
    const item = itemOf(e.target);
    if (item?.type === "heading" && item.offset != null) menu(e, item);
  });

  // --- Dragging a section somewhere else -------------------------------------

  let dragged = null; // the places it can go, once they're known
  const line = h("div", { class: "outline-drop" });

  const edgeOf = (index) => {
    const el = listEl.children[Math.min(index, items.length - 1)].getBoundingClientRect();
    return index < items.length ? el.top : el.bottom;
  };
  const nearest = (y) =>
    dragged?.reduce((best, place) => {
      const away = Math.abs(edgeOf(place.index) - y);
      return !best || away < best.away ? { ...place, away } : best;
    }, null);
  const endDrag = () => {
    dragged = null;
    line.remove();
    listEl.querySelector(".is-dragged")?.classList.remove("is-dragged");
  };

  listEl.addEventListener("dragstart", async (e) => {
    const item = itemOf(e.target);
    if (!item) return;
    e.dataTransfer.setData(SECTION_TYPE, "");
    e.dataTransfer.effectAllowed = "move";
    e.target.classList.add("is-dragged");
    const places = await grab(item);
    if (listEl.querySelector(".is-dragged")) dragged = places;
  });
  listEl.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes(SECTION_TYPE)) return;
    e.preventDefault();
    const place = nearest(e.clientY);
    if (!place?.drop) return line.remove();
    const { top } = listEl.parentElement.getBoundingClientRect();
    line.style.top = `${edgeOf(place.index) - top}px`;
    listEl.parentElement.append(line); // beside the list, whose children are the items
  });
  listEl.addEventListener("dragleave", (e) => {
    if (!listEl.contains(e.relatedTarget)) line.remove();
  });
  listEl.addEventListener("drop", (e) => {
    const place = nearest(e.clientY);
    endDrag();
    if (!place) return;
    e.preventDefault();
    place.drop?.();
  });
  listEl.addEventListener("dragend", endDrag);

  listEl.addEventListener("keydown", (e) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (e.altKey && by) {
      const item = itemOf(e.target);
      if (item?.type === "heading" && item.offset != null) step(item, by);
      return e.preventDefault();
    }
    if (by) {
      const at = [...listEl.children].indexOf(document.activeElement);
      listEl.children[at + by]?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      const item = itemOf(e.target);
      if (item) go(item);
    } else return;
    e.preventDefault();
  });

  async function step(item, by) {
    if (moving) return;
    moving = true;
    try {
      // It's known by where it is, also until the outline is made again.
      item.offset = (await moveBy(item, by)) ?? item.offset;
    } finally {
      moving = false;
    }
  }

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
      // What has the focus keeps it wherever it's now.
      const focused = [...listEl.children].indexOf(document.activeElement);
      const { offset, path } = items[focused] ?? {};
      const same = (item) => item.offset === offset && item.path === path;
      const at = offset == null || !next.some(same) ? focused : next.findIndex(same);
      const refocus = () => listEl.children[Math.min(at, next.length - 1)]?.focus();
      items = next;
      const now = next.map((i) =>
        JSON.stringify([i.type, i.level, i.number, i.text, i.page, i.offset != null]),
      );
      const was = drawn ?? [];
      const most = Math.min(now.length, was.length);
      let start = 0; // how many are the same there
      while (start < most && now[start] === was[start]) start++;
      let end = 0;
      while (end < most - start && now.at(-1 - end) === was.at(-1 - end)) end++;
      if (drawn && start === now.length && start === was.length) {
        next.forEach((item, i) => noteOffset(listEl.children[i], item));
        return at !== focused && refocus();
      }
      mark(-1);
      const after = listEl.children[was.length - end] ?? null;
      for (const el of [...listEl.children].slice(start, was.length - end)) el.remove();
      const added = document.createDocumentFragment();
      added.append(...next.slice(start, next.length - end).map(element));
      listEl.insertBefore(added, after);
      next.forEach((item, i) => noteOffset(listEl.children[i], item));
      drawn = now;
      emptyEl.hidden = next.length > 0;
      if (at >= 0) refocus();
    },
    /** Marks the heading the cursor is under; that's what it gives back, if there's one. */
    follow(path, offset) {
      const index = headingAt(items, path, offset);
      mark(index);
      return items[index];
    },
    get items() {
      return items;
    },
  };
}
