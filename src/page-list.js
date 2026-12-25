// Small pictures of the document's pages, in the sidebar: to see where things are in
// slides or a long document, and to go there. Only those in view are drawn, and only
// while the list shows.

import { h } from "./dom.js";

const LOADS = 2; // at a time: the preview's own pages matter more
const PAUSE = 500; // after the document changes, so that typing isn't held up

/**
 * The list in `panel`. `image(hash, width)` is the address of a page's picture, `go(n)`
 * shows page `n` (from 1), and `menu(e, n)` what can be done with it.
 */
export function createPageList({ panel, image, go, menu }) {
  const grid = h("div", { class: "page-list", role: "listbox", "aria-label": "Pages" });
  const empty = h("div", { class: "sidebar-empty" }, "No pages yet.");
  panel.append(grid, empty);

  let pages = [];
  let current = 0; // a page's number
  let loads = 0;
  let timer = null;
  const near = new Set();

  const isShown = () => !panel.hidden && panel.offsetParent !== null;
  const tileOf = (number) => grid.children[number - 1];
  const numberOf = (tile) => [...grid.children].indexOf(tile) + 1;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) near.add(target);
        else {
          near.delete(target);
          release(target);
        }
      }
      load();
    },
    { root: grid, rootMargin: "60% 0px" },
  );

  function release(tile) {
    tile.querySelector("img")?.remove();
    delete tile.dataset.shown;
    delete tile.dataset.loading;
  }

  const wanted = (tile) =>
    image(tile.dataset.hash, Math.round(tile.clientWidth * window.devicePixelRatio));

  function load() {
    if (!isShown()) return;
    for (const tile of near) {
      if (loads >= LOADS) return;
      const url = wanted(tile);
      const { shown, loading, failed } = tile.dataset;
      if (loading || shown === url || failed === url) continue;
      tile.dataset.loading = url;
      loads++;
      const img = h("img", { alt: "", draggable: false, src: url });
      img
        .decode()
        .then(
          () => {
            if (tile.dataset.loading !== url) return; // let go of meanwhile
            tile.querySelector("img")?.remove();
            tile.firstChild.append(img);
            tile.dataset.shown = url;
          },
          () => (tile.dataset.failed = url), // there's a newer one, or will be
        )
        .finally(() => {
          if (tile.dataset.loading === url) delete tile.dataset.loading;
          loads--;
          load();
        });
    }
  }

  function addTile() {
    const number = grid.children.length + 1;
    const tile = h(
      "button",
      {
        type: "button",
        class: "page-tile",
        role: "option",
        tabIndex: -1,
        "aria-label": `Page ${number}`,
        "aria-selected": "false",
      },
      h("span", { class: "page-tile-paper" }),
      h("span", { class: "page-tile-number" }, String(number)),
    );
    grid.append(tile);
    observer.observe(tile);
  }

  function render() {
    clearTimeout(timer);
    if (!isShown()) return;
    empty.hidden = pages.length > 0;
    grid.hidden = !pages.length;
    while (grid.children.length > pages.length) {
      observer.unobserve(grid.lastChild);
      near.delete(grid.lastChild);
      grid.lastChild.remove();
    }
    while (grid.children.length < pages.length) addTile();
    pages.forEach(({ hash, width_pt: width, height_pt: height }, i) => {
      const tile = grid.children[i];
      delete tile.dataset.failed;
      if (tile.dataset.hash === hash) return;
      tile.dataset.hash = hash;
      tile.firstChild.style.aspectRatio = `${width} / ${height}`;
    });
    mark(false);
    load();
  }

  /** Marks the page the preview is at; `follow` keeps it in view. */
  function mark(follow = true) {
    const [before] = grid.getElementsByClassName("is-active");
    const tile = tileOf(current) ?? null;
    if (before !== tile) {
      before?.classList.remove("is-active");
      before?.setAttribute("aria-selected", "false");
      tile?.classList.add("is-active");
      tile?.setAttribute("aria-selected", "true");
      if (before) before.tabIndex = -1;
    }
    if (!tile) return;
    tile.tabIndex = 0;
    // Not while someone is looking around in the list.
    if (follow && !grid.matches(":hover, :focus-within")) tile.scrollIntoView({ block: "nearest" });
  }

  grid.addEventListener("click", (e) => {
    const tile = e.target.closest(".page-tile");
    if (tile) go(numberOf(tile));
  });
  grid.addEventListener("contextmenu", (e) => {
    const tile = e.target.closest(".page-tile");
    if (tile) menu(e, numberOf(tile));
  });
  grid.addEventListener("keydown", (e) => {
    const tile = e.target.closest(".page-tile");
    if (!tile || e.ctrlKey || e.metaKey || e.altKey) return;
    const { offsetTop } = grid.firstChild;
    const across = [...grid.children].findIndex((it) => it.offsetTop !== offsetTop);
    const row = across === -1 ? grid.children.length : across;
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row };
    const last = pages.length;
    const at = numberOf(tile);
    const to = e.key === "Home" ? 1 : e.key === "End" ? last : at + (steps[e.key] ?? NaN);
    if (Number.isNaN(to)) return;
    e.preventDefault();
    if (!tileOf(to)) return;
    tileOf(to).focus();
    go(to);
  });

  // It came into view, or the sidebar's width changed.
  let wasShown = false;
  new ResizeObserver(() => {
    const shown = isShown();
    if (shown && !wasShown) {
      render();
      tileOf(current)?.scrollIntoView({ block: "nearest" });
    } else if (shown) {
      clearTimeout(timer);
      timer = setTimeout(render, PAUSE);
    }
    wasShown = shown;
  }).observe(panel);

  return {
    /** The document has these `pages` now, `{ hash, width_pt, height_pt }`. */
    show(now) {
      const isFirst = !pages.length;
      pages = now;
      clearTimeout(timer);
      if (isFirst || !now.length) render();
      else if (isShown()) timer = setTimeout(render, PAUSE);
    },
    /** The preview is at page `number`. */
    at(number) {
      if (number === current) return;
      current = number;
      if (isShown()) mark();
    },
  };
}
