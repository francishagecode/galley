/** Tabs for the files that are open, above the editor. */

import { h, iconButton } from "./dom.js";

const TAB_TYPE = "application/x-galley-tab";

/** `tabs` with one for `path`, which comes after the one for `current` if it's new. */
export function withTab(tabs, path, current = null) {
  if (tabs.includes(path)) return tabs;
  return tabs.toSpliced(tabs.indexOf(current) + 1 || tabs.length, 0, path);
}

/** `tabs` with the one for `path` moved to where the one for `target` is. */
export function movedTab(tabs, path, target) {
  const to = tabs.indexOf(target);
  if (to < 0 || !tabs.includes(path)) return tabs;
  return tabs.filter((it) => it !== path).toSpliced(to, 0, path);
}

/** The one to go to when the tab for `path` is closed: the next, or else the one before. */
export const neighbor = (tabs, path) => tabs[tabs.indexOf(path) + 1] ?? tabs.at(-2);

/**
 * What the tabs say: the file's name, with as many of its folders as it takes to tell it
 * from others with the same name (`{ name, folder }`). `paths` are in the project's folder.
 */
export function tabNames(paths) {
  const parts = paths.map((path) => path.split("/"));
  return parts.map((own, i) => {
    const alike = parts.filter((other, j) => j !== i && other.at(-1) === own.at(-1));
    let depth = alike.length ? 2 : 1;
    const tail = (it) => it.slice(-depth).join("/");
    while (depth < own.length && alike.some((other) => tail(other) === tail(own))) depth++;
    return { name: own.at(-1), folder: own.slice(-depth, -1).join("/") };
  });
}

/**
 * Tabs in `el`. `open(path)` shows a file, `close(path)` closes its tab (with `true`
 * after the path if it's by the mouse), `move(path, target)` puts it where another one is, and `menu(event, path)` shows what else there is.
 */
export function createFileTabs(el, { open, close, move, menu }) {
  const drawn = new Map(); // path -> { key, tab }: what a tab was drawn from, and as
  let dragged = null;
  el.setAttribute("role", "tablist");
  el.setAttribute("aria-label", "Open files");

  const pathOf = (target) => target.closest?.(".file-tab")?.dataset.path;

  el.addEventListener("click", (e) => {
    const path = pathOf(e.target);
    if (path) (e.target.closest(".file-tab-close") ? close : open)(path, true);
  });
  // The middle button closes, as in a browser, rather than start to scroll.
  el.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault());
  el.addEventListener("auxclick", (e) => {
    if (e.button === 1 && pathOf(e.target)) close(pathOf(e.target), true);
  });
  el.addEventListener("contextmenu", (e) => pathOf(e.target) && menu(e, pathOf(e.target)));
  el.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !e.target.matches(".file-tab")) return;
    const step = { ArrowLeft: "previousElementSibling", ArrowRight: "nextElementSibling" }[e.key];
    if (step) e.target[step]?.focus();
    else if (e.key === "Enter" || e.key === " ") open(pathOf(e.target));
    else if (e.key === "Delete") close(pathOf(e.target));
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener(
    "wheel",
    (e) => {
      if (!e.deltaX) el.scrollLeft += e.deltaY;
    },
    { passive: true },
  );

  el.addEventListener("dragstart", (e) => {
    dragged = pathOf(e.target);
    if (!dragged) return;
    e.dataTransfer.setData(TAB_TYPE, "");
    e.dataTransfer.effectAllowed = "move";
  });
  el.addEventListener("dragover", (e) => {
    if (!dragged || !e.dataTransfer.types.includes(TAB_TYPE)) return;
    e.preventDefault();
    const over = pathOf(e.target);
    if (!over || over === dragged) return;
    // Only once the pointer is where the tab would then be, or they'd go back and forth.
    const [a, b] = [dragged, over].map((path) => drawn.get(path).tab.getBoundingClientRect());
    const passed = a.left < b.left ? e.clientX > b.right - a.width : e.clientX < b.left + a.width;
    if (passed) move(dragged, over);
  });
  el.addEventListener("drop", (e) => dragged && e.preventDefault());
  el.addEventListener("dragend", () => (dragged = null));

  function tabElement({ path, name, folder, title, active, dirty }) {
    const tab = h(
      "div",
      {
        class: `file-tab${active ? " is-active" : ""}${dirty ? " is-dirty" : ""}`,
        role: "tab",
        tabIndex: active ? 0 : -1,
        draggable: true,
        title,
        "aria-selected": String(active),
      },
      h("span", { class: "file-tab-name" }, name),
      folder && h("span", { class: "file-tab-folder" }, folder),
      dirty && h("span", { class: "file-tab-dot", title: "Unsaved changes" }),
      iconButton("close", `Close ${name}`, null, {
        class: "icon-btn sm file-tab-close",
        tabIndex: -1, // Delete does it
        "data-tip": null,
      }),
    );
    tab.dataset.path = path;
    return tab;
  }

  return {
    /** Shows `tabs`: `{ path, name, folder, title, active, dirty }` each. */
    show(tabs) {
      const hadFocus = el.contains(document.activeElement);
      const paths = new Set(tabs.map(({ path }) => path));
      for (const [path, { tab }] of drawn) {
        if (paths.has(path)) continue;
        tab.remove();
        drawn.delete(path);
      }
      let revealed = null;
      tabs.forEach((it, i) => {
        const key = JSON.stringify(it);
        const was = drawn.get(it.path);
        if (was?.key !== key) {
          const tab = tabElement(it);
          if (it.active && !was?.tab.matches(".is-active")) revealed = tab;
          was?.tab.replaceWith(tab);
          drawn.set(it.path, { key, tab });
        }
        const { tab } = drawn.get(it.path);
        if (el.children[i] !== tab) el.insertBefore(tab, el.children[i] ?? null);
      });
      el.classList.toggle("is-single", tabs.length === 1);
      revealed?.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (hadFocus) el.querySelector(".is-active")?.focus();
    },
  };
}
