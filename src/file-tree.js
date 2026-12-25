// The project's files in the sidebar: a tree to click or walk with the arrow
// keys. It draws what `show` is given, and only when that's different.

import { h } from "./dom.js";

const GIT_MARKS = {
  new: ["N", "New, not committed yet"],
  conflict: ["!", "Changed on both sides"],
};
const GIT_CHANGED = ["E", "Changed since the last commit"];

/**
 * The rows for `files` (as the engine lists them: folders before what's in them)
 * that `visible(name)` lets through. Folders with nothing to show are left out,
 * and so is what's in the ones whose path is in `collapsed`.
 */
export function treeRows(files, { visible, collapsed }) {
  const shown = new Set(); // folders with a visible file somewhere in them
  for (const file of files) {
    if (file.is_dir || !visible(file.name)) continue;
    const parts = file.rel_path.split("/");
    for (let i = parts.length - 1; i > 0; i--) shown.add(parts.slice(0, i).join("/"));
  }
  const rows = [];
  const hidden = (rel) => {
    const parts = rel.split("/");
    return parts.some((_, i) => i > 0 && collapsed.has(parts.slice(0, i).join("/")));
  };
  for (const file of files) {
    const rel = file.rel_path;
    if (!rel || (file.is_dir ? !shown.has(rel) : !visible(file.name)) || hidden(rel)) continue;
    rows.push({
      path: file.path,
      rel,
      name: file.name,
      folder: file.is_dir,
      depth: rel.split("/").length - 1,
      open: file.is_dir && !collapsed.has(rel),
    });
  }
  return rows;
}

function rowElement(row) {
  const label = h("span", { class: "tree-name" }, row.name);
  const props = { role: "treeitem", tabIndex: -1, "aria-level": String(row.depth + 1) };
  let el;
  if (row.folder) {
    el = h(
      "div",
      {
        class: `tree-row tree-folder${row.open ? "" : " is-collapsed"}`,
        "aria-expanded": String(row.open),
        ...props,
      },
      h("span", { class: "tree-chev" }),
      label,
    );
  } else {
    const [mark, about] = row.git ? (GIT_MARKS[row.git] ?? GIT_CHANGED) : [];
    el = h(
      "div",
      {
        class: `tree-row tree-file${row.active ? " is-active" : ""}${row.dirty ? " is-dirty" : ""}`,
        ...props,
      },
      label,
      row.main &&
        h(
          "span",
          { class: "tree-badge", title: "The main file: the preview shows the document it makes" },
          "main",
        ),
      row.dirty && h("span", { class: "tree-dot", title: "Unsaved changes" }),
      mark && h("span", { class: `git-kind is-${row.git}`, title: about }, mark),
    );
    el.setAttribute("aria-selected", String(Boolean(row.active)));
  }
  el.style.setProperty("--indent", row.depth);
  el.dataset.path = row.path;
  return el;
}

/**
 * `open(row)` opens a file, `toggle(row)` a folder, `menu(event, row)` shows what
 * can be done with one, `rename(row)` and `remove(row)` do those.
 */
export function createFileTree(el, { open, toggle, menu, rename, remove }) {
  let rows = [];
  const drawn = new Map(); // path -> { key, element }, what a row was drawn from and as
  el.setAttribute("role", "tree");

  const rowOf = (target) => {
    const row = target.closest?.(".tree-row");
    return row ? rows[[...el.children].indexOf(row)] : undefined;
  };

  function focusRow(index) {
    const target = el.children[Math.max(0, Math.min(rows.length - 1, index))];
    for (const child of el.children) child.tabIndex = child === target ? 0 : -1;
    target?.focus();
  }

  el.addEventListener("click", (e) => {
    const row = rowOf(e.target);
    if (row) (row.folder ? toggle : open)(row);
  });
  el.addEventListener("contextmenu", (e) => {
    const row = rowOf(e.target);
    if (row) menu(e, row);
  });
  el.addEventListener("keydown", (e) => {
    const row = rowOf(e.target);
    if (!row || e.ctrlKey || e.metaKey || e.altKey) return;
    const at = rows.indexOf(row);
    if (e.key === "ArrowDown") focusRow(at + 1);
    else if (e.key === "ArrowUp") focusRow(at - 1);
    else if (e.key === "Home") focusRow(0);
    else if (e.key === "End") focusRow(rows.length - 1);
    else if (e.key === "ArrowRight" && row.folder && !row.open) toggle(row);
    else if (e.key === "ArrowRight" && row.folder) focusRow(at + 1);
    else if (e.key === "ArrowLeft" && row.folder && row.open) toggle(row);
    else if (e.key === "ArrowLeft") {
      const parent = rows.findLastIndex((r, i) => i < at && r.depth < row.depth);
      if (parent >= 0) focusRow(parent);
    } else if (e.key === "Enter" || e.key === " ") (row.folder ? toggle : open)(row);
    else if (e.key === "F2") rename(row);
    else if (e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) remove(row);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  return {
    /** Shows `next`: rows of `treeRows`, with `active`, `dirty`, `main` and `git` added. */
    show(next) {
      const keys = new Map(next.map((row) => [row.path, JSON.stringify(row)]));
      const focused = el.contains(document.activeElement) ? document.activeElement : null;
      const path = focused?.dataset.path;
      rows = next;
      // Opening a file changes two rows, and there may be thousands.
      for (const [path, { key, element }] of drawn) {
        if (keys.get(path) === key) continue;
        element.remove();
        drawn.delete(path);
      }
      let place = el.firstElementChild;
      for (const row of rows) {
        let element = drawn.get(row.path)?.element;
        if (!element) {
          element = rowElement(row);
          drawn.set(row.path, { key: keys.get(row.path), element });
        }
        if (element === place) place = place.nextElementSibling;
        else el.insertBefore(element, place);
      }
      if (focused?.isConnected) return;
      const again = path ? rows.findIndex((row) => row.path === path) : -1;
      if (again >= 0) return focusRow(again);
      const active = rows.findIndex((row) => row.active);
      const first = el.children[Math.max(0, active)];
      for (const child of el.children) if (child.tabIndex === 0) child.tabIndex = -1;
      if (first) first.tabIndex = 0;
    },
    /** Gives the keyboard to the open file's row. */
    focus: () => focusRow(rows.findIndex((row) => row.active)),
  };
}
