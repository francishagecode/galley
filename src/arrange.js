// Hands-on editing in the preview: click an image to select it, drag its
// corners to resize it, drag it to move it, switch how it's laid out from the
// bar above the pages, and drop images from the resources panel (or the file
// manager) between paragraphs or anywhere on a page.
//
// Every change is an edit of the Typst source, worked out by the engine (see
// engine/src/visual.rs) and applied in the editor like typing, so the source
// stays the only record of the layout and undo works as usual. Typst lays text
// out as a flow, so images in the text move between paragraphs (a line shows
// where), while freely placed ones (`place(dx:, dy:)`) move anywhere.

import { ASSET_MIME, draggedAsset } from "./resources.js";

const STYLES = [
  ["inline", "Inline", "In the text, where it is"],
  ["figure", "Figure", "With a caption, numbered"],
  ["float", "Float", "At the top or bottom of the page, text flowing past"],
  ["free", "Free", "Anywhere on the page, over the text"],
  ["page", "Full page", "A page of its own, edge to edge"],
];

/** Widths (percent of the column) that a resize snaps to. */
const SNAPS = [25, 100 / 3, 50, 200 / 3, 75, 100];

const PT_PER_CM = 72 / 2.54;

/**
 * Sets up editing in the preview. `previewEl` holds the page slots and
 * `paneEl` the whole preview pane. The rest are callbacks into the app:
 *
 * - `invoke(command, args)`: an engine command.
 * - `ready()`: waits until the engine has compiled what the editor shows, so
 *   positions from it are current; resolves to whether it has.
 * - `inSync()`: whether it has, right now.
 * - `editImage(target, edit)`: makes an `edit_image` edit; resolves to where
 *   the image is afterwards, null when it's gone, undefined when it failed.
 * - `insertBlock(anchor, text, selectAt)`: inserts markup at a block anchor;
 *   resolves like `editImage`.
 * - `importFiles(files)`: adds dropped files to the project; resolves to their paths.
 * - `blockFor(paths, style, options)`: the Typst to insert for images, `{ text, selectAt }`.
 * - `jumpTo(target)`: shows an image's call in the editor.
 * - `undo()`, `redo()`: in the editor; each resolves to where the cursor is
 *   afterwards (`{ path, from }`), on the image's call if it was the last edit.
 * - `status(message)`: a passing message.
 */
export function createArrange(options) {
  const { previewEl, paneEl, invoke, editImage, insertBlock, importFiles, blockFor } = options;
  const scrollEl = previewEl.parentElement;
  /** The window the preview is in now. */
  const view = () => scrollEl.ownerDocument.defaultView;

  // --- Page layouts -----------------------------------------------------------

  // What's on each page, from the engine, until the next compile.
  let generation = 0;
  const layouts = new Map();

  function layout(page) {
    const hit = layouts.get(page);
    if (hit && hit.generation === generation) return hit.promise;
    const entry = { generation, value: undefined, promise: null };
    entry.promise = invoke("page_layout", { pageIndex: page })
      .catch(() => null)
      .then((value) => {
        entry.value = value;
        return value;
      });
    layouts.set(page, entry);
    return entry.promise;
  }

  /** The page's layout if it's here already; undefined while it's loading. */
  function knownLayout(page) {
    const hit = layouts.get(page);
    if (hit && hit.generation === generation) return hit.value;
    layout(page);
    return undefined;
  }

  const pageIndex = (slot) => Array.prototype.indexOf.call(previewEl.children, slot);
  const slotAt = (e) => {
    const slot = e.target.closest?.(".page");
    return slot?.parentElement === previewEl ? slot : null;
  };

  /** The point under the pointer on `slot`, in points, and the page's scale. */
  function pointOn(slot, e) {
    const r = slot.getBoundingClientRect();
    const scale = r.width / Number(slot.dataset.vbWidth);
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale, scale };
  }

  /** Puts `el` on `slot` over `[x, y, width, height]` (points). */
  function put(el, slot, [x, y, w, h]) {
    const pw = Number(slot.dataset.vbWidth);
    const ph = Number(slot.dataset.vbHeight);
    el.style.left = `${(x / pw) * 100}%`;
    el.style.top = `${(y / ph) * 100}%`;
    el.style.width = `${(w / pw) * 100}%`;
    el.style.height = `${(h / ph) * 100}%`;
    if (el.parentElement !== slot) slot.append(el);
  }

  function imageAt(lay, x, y) {
    let best = null;
    for (const image of lay?.images ?? []) {
      const [ix, iy, iw, ih] = image.rect;
      if (x < ix || x > ix + iw || y < iy || y > iy + ih) continue;
      if (!best || iw * ih < best.rect[2] * best.rect[3]) best = image;
    }
    return best;
  }

  // --- Where a drop goes --------------------------------------------------------

  /**
   * The place in the text nearest `(x, y)`: before or after one of the page's
   * blocks, in the column under the pointer. `{ path, offset, container,
   * line: { x0, x1, y } }`, or null on a page with no text of its own.
   *
   * `prev` and `next` are the layouts of the pages either side, when known: a
   * paragraph that starts on the page before can't take something before it
   * from this page (it would go on that page), nor can one that goes on to the
   * next page take something after it.
   *
   * `free` is for a freely placed image, whose call takes no room: before the
   * first block on a page (or in a column) it would stay at the end of the one
   * before, so it doesn't go there.
   */
  function anchorAt(lay, x, y, { prev, next, free = false } = {}) {
    const lines = [];
    for (const block of lay?.blocks ?? []) {
      for (const [x0, y0, x1, y1] of block.rects) lines.push({ block, x0, y0, x1, y1 });
    }
    if (!lines.length) return null;

    // Columns: left edges several lines share.
    const edges = [];
    for (const l of lines) {
      const edge = edges.find((e) => Math.abs(e.x0 - l.x0) < 8);
      if (edge) {
        edge.n++;
        edge.x1 = Math.max(edge.x1, l.x1);
      } else {
        edges.push({ x0: l.x0, x1: l.x1, n: 1 });
      }
    }
    let columns = edges.filter((e) => e.n >= 2).sort((a, b) => a.x0 - b.x0);
    if (columns.length <= 1) {
      columns = [
        { x0: Math.min(...lines.map((l) => l.x0)), x1: Math.max(...lines.map((l) => l.x1)) },
      ];
    }
    const columnOf = (cx) => {
      let best = 0;
      let bestDistance = Infinity;
      columns.forEach((c, i) => {
        const d = cx < c.x0 ? c.x0 - cx : cx > c.x1 ? cx - c.x1 : 0;
        if (d < bestDistance) {
          best = i;
          bestDistance = d;
        }
      });
      return best;
    };
    const column = columnOf(x);
    const mine = lines
      .filter((l) => columnOf((l.x0 + l.x1) / 2) === column)
      .sort((a, b) => a.y0 - b.y0);
    if (!mine.length) return null;

    // The places something can go: before and after each block, unless that
    // end of it is on another page.
    const key = (b) => `${b.path}\u0000${b.before}`;
    const fromBefore = new Set((prev?.blocks ?? []).map(key));
    const goesOn = new Set((next?.blocks ?? []).map(key));
    const blocks = [...new Set(mine.map((l) => l.block))];
    const atBreak = (block) => free && block === blocks[0] && (prev !== null || column > 0);
    const spots = [];
    for (const block of blocks) {
      const ls = mine.filter((l) => l.block === block);
      if (!fromBefore.has(key(block)) && !atBreak(block)) {
        spots.push({ block, where: "before", y: ls[0].y0 });
      }
      if (!goesOn.has(key(block))) spots.push({ block, where: "after", y: ls[ls.length - 1].y1 });
    }
    if (!spots.length) return null;
    spots.sort((a, b) => a.y - b.y);

    const i = spots.findIndex((spot) => spot.y > y);
    const above = i === -1 ? spots[spots.length - 1] : spots[i - 1];
    const below = i === -1 ? undefined : spots[i];
    const width = (block) => block.container[1] - block.container[0];
    // Between one block's end and the next one's start.
    const gap = above?.where === "after" && below?.where === "before";
    let spot;
    if (gap) {
      // The one in the outer markup, so a drop next to a box's contents goes
      // beside the box rather than into it.
      spot = width(below.block) > width(above.block) ? below : above;
    } else if (above && below) {
      // Within a paragraph: whichever of its ends is nearer.
      spot = y - above.y < below.y - y ? above : below;
    } else {
      spot = above ?? below;
    }
    const lineY = gap ? (above.y + below.y) / 2 : spot.where === "before" ? spot.y - 3 : spot.y + 3;
    const c = columns[column];
    return {
      path: spot.block.path,
      offset: spot.where === "before" ? spot.block.before : spot.block.after,
      container: spot.block.container,
      line: { x0: c.x0, x1: Math.max(c.x1, c.x0 + 40), y: lineY },
    };
  }

  /** What's known of the pages either side of `page`, for `anchorAt`. */
  function neighbours(page) {
    return {
      prev: page > 0 ? knownLayout(page - 1) : null,
      next: page + 1 < previewEl.children.length ? knownLayout(page + 1) : null,
    };
  }

  /** `anchorAt` on `page`, once the layouts of it and its neighbours are in. */
  async function anchorOn(page, x, y, { free = false } = {}) {
    const count = previewEl.children.length;
    const [lay, prev, next] = await Promise.all([
      layout(page),
      page > 0 ? layout(page - 1) : null,
      page + 1 < count ? layout(page + 1) : null,
    ]);
    return anchorAt(lay, x, y, { prev, next, free });
  }

  /**
   * The page under a point on screen, or the nearest one within 40px. Worked
   * out from where the pages are, since a dragged image is over them.
   */
  function slotUnder(clientX, clientY) {
    let best = null;
    let bestDistance = 40;
    for (const slot of previewEl.children) {
      const r = slot.getBoundingClientRect();
      if (r.top > clientY + bestDistance) break; // pages go down the preview in order
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const distance = Math.hypot(dx, dy);
      if (distance === 0) return slot;
      if (distance < bestDistance) [best, bestDistance] = [slot, distance];
    }
    return best;
  }

  const dropLine = element("arrange-drop-line");
  const ghost = element("arrange-ghost");

  function showLine(slot, anchor) {
    const { x0, x1, y } = anchor.line;
    put(dropLine, slot, [x0, y, x1 - x0, 0]);
    ghost.remove();
  }

  function hideDrop() {
    dropLine.remove();
    ghost.remove();
  }

  // --- Hover --------------------------------------------------------------------

  const hoverBox = element("arrange-hover");

  function hideHover() {
    hoverBox.remove();
    previewEl.classList.remove("is-over-image");
  }

  previewEl.addEventListener("pointermove", (e) => {
    if (gesture) return;
    const slot = slotAt(e);
    const lay = slot && knownLayout(pageIndex(slot));
    if (!lay) return hideHover();
    const { x, y } = pointOn(slot, e);
    const image = imageAt(lay, x, y);
    if (!image) return hideHover();
    previewEl.classList.add("is-over-image");
    if (sel && sameTarget(sel.target, image)) {
      hoverBox.remove();
      return;
    }
    hoverBox.classList.toggle("is-locked", !image.editable);
    put(hoverBox, slot, image.rect);
  });
  previewEl.addEventListener("pointerleave", hideHover);

  // --- Selection ------------------------------------------------------------------

  // The selected image: `target` ({ path, from }) is its call, `info` what the
  // engine said about it (null until the compile that made it is done).
  let sel = null;
  // A correction to make once the edit just made has compiled: placing freely
  // can only aim roughly, so it measures where the image landed and moves it
  // the rest of the way. `{ target, page, cx, cy }` (where its centre goes) or
  // `{ target, width }`.
  let pendingFix = null;
  // Whether to scroll to the selection once it has compiled: after an edit
  // made here, which may have moved it, but not after typing in the editor.
  let follow = false;

  const selBox = element("arrange-sel");
  selBox.tabIndex = -1;
  for (const corner of ["nw", "ne", "sw", "se"]) {
    const handle = element("arrange-handle");
    handle.dataset.corner = corner;
    selBox.append(handle);
  }
  const badge = element("arrange-badge");
  selBox.append(badge);

  const sameTarget = (a, b) => a && b && a.path === b.path && a.from === b.from;

  function select(info, page, { focus = true } = {}) {
    sel = { target: { path: info.path, from: info.from }, page, info };
    hoverBox.remove();
    render();
    if (focus) selBox.focus({ preventScroll: true });
  }

  function clear() {
    dropGesture();
    sel = null;
    pendingFix = null;
    follow = false;
    selBox.remove();
    bar.hidden = true;
  }

  function render() {
    if (gesture) return; // shown again when the drag ends
    const slot = sel && previewEl.children[sel.page];
    if (!sel?.info || !slot) {
      selBox.remove();
      bar.hidden = true;
      return;
    }
    selBox.style.translate = "";
    badge.textContent = "";
    put(selBox, slot, sel.info.rect);
    selBox.classList.toggle("is-locked", !sel.info.editable);
    selBox.classList.toggle("is-movable", sel.info.movable);
    selBox.title = sel.info.editable
      ? sel.info.movable
        ? sel.info.style === "free"
          ? "Drag to move, or use the arrow keys. Drag a corner to resize."
          : "Drag to move between paragraphs. Drag a corner to resize."
        : "Drag a corner to resize."
      : "Made by a function or template: edit it in the source.";
    renderBar();
  }

  // --- The bar ----------------------------------------------------------------------

  const bar = element("image-bar");
  bar.hidden = true;
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Image");
  paneEl.append(bar);
  // Clicks on the bar shouldn't take focus from the selection.
  bar.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) e.preventDefault();
  });

  function barButton(label, tip, action, { active = false, disabled = false, icon } = {}) {
    const button = document.createElement("button");
    button.type = "button";
    if (icon) {
      button.className = "icon-btn sm";
      button.innerHTML = `<svg viewBox="0 0 24 24">${icon}</svg>`;
      button.setAttribute("aria-label", label);
    } else {
      button.textContent = label;
    }
    if (tip) button.dataset.tip = tip;
    button.classList.toggle("is-active", active);
    button.disabled = disabled;
    button.addEventListener("click", action);
    return button;
  }

  // What the bar last showed: it's only rebuilt when that changes, so a
  // click on it isn't lost to a compile landing between press and release.
  let barShows = "";

  function renderBar() {
    const info = sel.info;
    bar.hidden = false;
    const shows = JSON.stringify([info.editable, info.restylable, info.style, info.width]);
    if (shows === barShows && bar.childElementCount) return;
    barShows = shows;
    bar.replaceChildren();
    const source = barButton(
      "Source",
      "Show its code in the editor",
      () => options.jumpTo(sel.target),
      {
        icon: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
      },
    );
    if (!info.editable) {
      const note = element("image-bar-note");
      note.textContent = "Made by a function or template";
      bar.append(note, source);
      return;
    }
    const styles = element("seg");
    for (const [style, label, tip] of STYLES) {
      styles.append(
        barButton(label, tip, () => restyle(style), {
          active: info.style === style,
          disabled: !info.restylable && info.style !== style,
        }),
      );
    }
    if (info.style === "background") {
      const note = element("image-bar-note");
      note.textContent = "Page background";
      bar.append(note);
    } else {
      bar.append(styles);
    }
    if (info.style !== "page") {
      const sizes = element("seg");
      for (const pct of [25, 50, 75, 100]) {
        sizes.append(
          barButton(`${pct}%`, `${pct}% of the column's width`, () => setWidth(pct), {
            active: info.width === `${pct}%`,
          }),
        );
      }
      bar.append(sizes);
    }
    bar.append(
      source,
      barButton(
        "Remove",
        "Remove it from the document  ⌫",
        () => act(() => run({ op: "remove" })),
        {
          icon: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>',
          disabled: !info.restylable && info.style !== "free",
        },
      ),
    );
  }

  // --- Edits ------------------------------------------------------------------------

  // Edits go one at a time. Each is worked out from where the image is once
  // the one before has compiled (and been corrected): an image dragged again
  // straight after a drop, while its picture still shows it where it was,
  // moves from where the first drop put it.
  let busy = 0; // edits under way, from asking the engine until they've compiled
  let wakers = [];
  let queue = Promise.resolve();

  /** Does `task` once the edits before it are done. */
  function act(task) {
    const next = queue
      .then(settled)
      .then(task)
      .catch((e) => console.warn("editing the image failed:", e));
    queue = next;
    return next;
  }

  function settled() {
    return busy ? new Promise((resolve) => wakers.push(resolve)) : Promise.resolve();
  }

  /** Counts `work` (a promise) as an edit under way until it's done. */
  async function track(work) {
    busy++;
    try {
      return await work;
    } finally {
      if (--busy === 0) {
        const woken = wakers;
        wakers = [];
        for (const wake of woken) wake();
      }
    }
  }

  // The last compile `compiled` has dealt with, and who's waiting for one.
  let seen = 0;
  let compileWaiters = [];

  /** Resolves once the engine has compiled the editor's text and the selection has been found in it. */
  async function untilCompiled() {
    if (!(await options.ready())) return;
    const wanted = generation;
    if (seen >= wanted) return;
    await new Promise((resolve) => {
      compileWaiters.push({ wanted, resolve });
      // Pages are only shown while the window is; don't wait forever.
      setTimeout(resolve, 5000);
    });
  }

  /** Makes `edit` to the selected image; `fix` is a correction to make once it compiles. */
  function run(edit, fix = null) {
    return track(
      (async () => {
        if (!sel) return;
        const select = await editImage(sel.target, edit);
        if (select === undefined) return;
        if (!select) {
          clear();
          return;
        }
        if (sel) sel.target = select;
        else sel = { target: select, page: 0, info: null };
        pendingFix = fix && { ...fix, target: select };
        follow = true;
        if (!gesture) selBox.focus({ preventScroll: true });
        await untilCompiled();
      })(),
    );
  }

  function restyle(style) {
    act(() => restyleNow(style));
  }

  function restyleNow(style) {
    if (!sel?.info || sel.info.style === style) return undefined;
    const [x, y, w] = sel.info.rect;
    const lay = layouts.get(sel.page)?.value;
    const body = lay?.body;
    if (style === "free") {
      // Where it is now, from the top left of the text; then exactly there.
      const dx = body ? x - body[0] : 0;
      const dy = body ? y - body[1] : 0;
      const [, , , h] = sel.info.rect;
      return run(
        { op: "restyle", style, dx, dy },
        { page: sel.page, cx: x + w / 2, cy: y + h / 2 },
      );
    } else if (style === "float") {
      const pageHeight = Number(previewEl.children[sel.page]?.dataset.vbHeight) || 800;
      return run({ op: "restyle", style, align: y > pageHeight / 2 ? "bottom" : "top" });
    } else {
      return run({ op: "restyle", style });
    }
  }

  function setWidth(pct) {
    act(() => setWidthNow(pct));
  }

  function setWidthNow(pct) {
    const info = sel?.info;
    if (!info) return;
    const [, , w, h] = info.rect;
    const current = percentOf(info.width);
    const body = layouts.get(sel.page)?.value?.body?.[2];
    let scale;
    if (current) scale = pct / current;
    else if (body) scale = (body * pct) / 100 / w;
    else return;
    return run(
      { op: "resize", scale, widthPt: w * scale, heightPt: h * scale, bodyWidthPt: body },
      current ? null : { width: w * scale },
    );
  }

  const percentOf = (width) => (/^\d+(\.\d+)?%$/.test(width ?? "") ? parseFloat(width) : null);

  // --- Dragging the selection ---------------------------------------------------------

  let gesture = null;
  let suppressClick = false;

  // Moving an image shows a copy of it under the pointer (cut from the page's
  // picture), which can leave its page for another; the selection stays
  // where it was until the move is made.
  const lifted = element("arrange-lifted");
  const liftedBadge = element("arrange-badge");
  lifted.append(liftedBadge);

  selBox.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !sel?.info?.editable) return;
    const handle = e.target.closest(".arrange-handle");
    if (!handle && !sel.info.movable) return;
    e.preventDefault();
    e.stopPropagation();
    selBox.focus({ preventScroll: true });
    selBox.setPointerCapture(e.pointerId);
    const slot = previewEl.children[sel.page];
    const { scale } = pointOn(slot, e);
    const [, , w] = sel.info.rect;
    let pct = percentOf(sel.info.width);
    let column = pct ? w / (pct / 100) : null;
    if (!pct && !sel.info.width) {
      // No width yet: the resize writes a percentage of the text's width.
      column = layouts.get(sel.page)?.value?.body?.[2] ?? null;
      pct = column ? (w / column) * 100 : null;
    }
    const box = selBox.getBoundingClientRect();
    gesture = {
      pointerId: e.pointerId,
      kind: handle ? "resize" : sel.info.style === "free" ? "move" : "relocate",
      corner: handle?.dataset.corner,
      x: e.clientX,
      y: e.clientY,
      // Where in the image it was picked up, in pixels.
      grab: [e.clientX - box.left, e.clientY - box.top],
      last: [e.clientX, e.clientY],
      rect: [...sel.info.rect],
      page: sel.page,
      scale,
      slot,
      pct,
      column,
      moved: false,
      result: null,
      scrolling: 0,
    };
    // Followed from the window: a compile can move the selection to another
    // page mid-drag, and the pointer goes with it no longer.
    view().addEventListener("pointermove", onGestureMove, true);
    view().addEventListener("pointerup", onGestureUp, true);
    view().addEventListener("pointercancel", onGestureCancel, true);
    view().addEventListener("blur", onGestureCancel);
  });

  function onGestureMove(e) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    // The button came up somewhere the release didn't reach.
    if (!(e.buttons & 1)) {
      endGesture(e, true);
      return;
    }
    gesture.last = [e.clientX, e.clientY];
    const dx = e.clientX - gesture.x;
    const dy = e.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    if (!gesture.moved) {
      gesture.moved = true;
      selBox.classList.add("is-dragging");
      if (gesture.kind !== "resize") lift();
    }
    if (gesture.kind === "resize") resizeTo(dx / gesture.scale, dy / gesture.scale);
    else dragTo(e.clientX, e.clientY);
  }

  function onGestureUp(e) {
    if (gesture && e.pointerId === gesture.pointerId) endGesture(e, false);
  }

  function onGestureCancel(e) {
    if (gesture && (e.type === "blur" || e.pointerId === gesture.pointerId)) endGesture(e, true);
  }

  /**
   * Starts showing the image under the pointer, and scrolling at the edges.
   * A freely placed image shows at its size, just where it would go; one in
   * the text goes where the line shows, so it's a small copy beside the
   * pointer, out of the line's way.
   */
  function lift() {
    const g = gesture;
    const { slot, rect } = g;
    const free = g.kind === "move";
    const scale = free
      ? g.scale
      : g.scale * Math.min(1, 140 / (Math.max(rect[2], rect[3]) * g.scale));
    if (!free) g.offset = [-16, -16];
    lifted.style.width = `${rect[2] * scale}px`;
    lifted.style.height = `${rect[3] * scale}px`;
    const img = slot.querySelector("img");
    if (img) {
      const page = slot.getBoundingClientRect();
      const k = scale / g.scale;
      lifted.style.backgroundImage = `url("${img.src}")`;
      lifted.style.backgroundSize = `${page.width * k}px ${page.height * k}px`;
      lifted.style.backgroundPosition = `${-rect[0] * scale}px ${-rect[1] * scale}px`;
    } else {
      lifted.style.backgroundImage = "none";
    }
    lifted.classList.toggle("is-small", !free);
    liftedBadge.textContent = "";
    scrollEl.ownerDocument.body.append(lifted);
    selBox.classList.add("is-lifted");
    bar.hidden = true;
    g.scrolling = view().requestAnimationFrame(scrollAtEdges);
  }

  /** Follows the pointer at `(cx, cy)` while moving the selected image. */
  function dragTo(cx, cy) {
    const g = gesture;
    const [ox, oy] = g.offset ?? g.grab;
    lifted.style.translate = `${cx - ox}px ${cy - oy}px`;
    const slot = slotUnder(cx, cy);
    if (!slot) {
      hideDrop();
      liftedBadge.textContent = "";
      g.result = null;
      return;
    }
    const page = pageIndex(slot);
    const p = pointOn(slot, { clientX: cx, clientY: cy });
    if (g.kind === "move") {
      // Where its top left goes on that page.
      const x = p.x - g.grab[0] / p.scale;
      const y = p.y - g.grab[1] / p.scale;
      const [, , w, h] = g.rect;
      g.result = { page, x, y, cx: x + w / 2, cy: y + h / 2 };
      liftedBadge.textContent =
        page === g.page
          ? `${fmt((x - g.rect[0]) / PT_PER_CM, 1)}, ${fmt((y - g.rect[1]) / PT_PER_CM, 1)} cm`
          : `Page ${page + 1}`;
    } else {
      const lay = knownLayout(page);
      const anchor = lay && anchorAt(lay, p.x, p.y, neighbours(page));
      if (anchor) showLine(slot, anchor);
      else hideDrop();
      g.result = anchor && { page, x: p.x, y: p.y };
      liftedBadge.textContent = anchor && page !== g.page ? `Page ${page + 1}` : "";
    }
  }

  /** While moving an image near the preview's edges, scrolls towards them. */
  function scrollAtEdges() {
    const g = gesture;
    if (!g) return;
    const view = scrollEl.getBoundingClientRect();
    const speed = (into) => Math.min(24, Math.ceil(into / 3));
    const edge = 48;
    const [x, y] = g.last;
    let dy = 0;
    let dx = 0;
    if (y < view.top + edge) dy = -speed(view.top + edge - y);
    else if (y > view.bottom - edge) dy = speed(y - (view.bottom - edge));
    if (x < view.left + edge) dx = -speed(view.left + edge - x);
    else if (x > view.right - edge) dx = speed(x - (view.right - edge));
    if (dx || dy) {
      const before = [scrollEl.scrollLeft, scrollEl.scrollTop];
      scrollEl.scrollTop += dy;
      scrollEl.scrollLeft += dx;
      if (scrollEl.scrollLeft !== before[0] || scrollEl.scrollTop !== before[1]) dragTo(x, y);
    }
    g.scrolling = view().requestAnimationFrame(scrollAtEdges);
  }

  function resizeTo(dxPt, dyPt) {
    const { corner, rect, slot, pct, column } = gesture;
    const [x, y, w, h] = rect;
    const east = corner.includes("e");
    const south = corner.includes("s");
    const sx = (w + (east ? dxPt : -dxPt)) / w;
    const sy = (h + (south ? dyPt : -dyPt)) / h;
    let scale = Math.max(0.05, Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy);
    let label;
    if (pct) {
      let want = pct * scale;
      const snap = SNAPS.find((p) => Math.abs(p - want) < 2);
      want = Math.min(100, Math.max(1, snap ?? Math.round(want)));
      scale = want / pct;
      label = `${fmt(want, 0)}%`;
    } else {
      label = `${fmt((w * scale) / PT_PER_CM, 1)} cm`;
    }
    const nw = w * scale;
    const nh = h * scale;
    put(selBox, slot, [east ? x : x + w - nw, south ? y : y + h - nh, nw, nh]);
    badge.textContent = label;
    gesture.result = { scale, width: nw, height: nh, fix: !column || !percentOf(sel.info.width) };
  }

  /** Stops a drag, leaving everything as it was; returns it. */
  function dropGesture(pointerId) {
    const g = gesture;
    if (!g) return null;
    gesture = null;
    view().removeEventListener("pointermove", onGestureMove, true);
    view().removeEventListener("pointerup", onGestureUp, true);
    view().removeEventListener("pointercancel", onGestureCancel, true);
    view().removeEventListener("blur", onGestureCancel);
    view().cancelAnimationFrame(g.scrolling);
    lifted.remove();
    selBox.classList.remove("is-dragging", "is-lifted");
    if (pointerId !== undefined && selBox.hasPointerCapture?.(pointerId)) {
      selBox.releasePointerCapture(pointerId);
    }
    hideDrop();
    return g;
  }

  function endGesture(e, cancel) {
    const g = dropGesture(e.pointerId);
    if (!g?.moved) return;
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    render();
    if (cancel || !g.result) return;
    act(() => commit(g));
  }

  /**
   * Makes the edit a drag ended with, measured against where the image is
   * now: an edit made just before may have moved it since the drag began.
   */
  function commit(g) {
    const result = g.result;
    const info = sel?.info;
    if (!info) return undefined;
    if (g.kind === "resize") {
      const scale = result.width / info.rect[2];
      if (Math.abs(scale - 1) < 0.004) return undefined;
      return run(
        {
          op: "resize",
          scale,
          widthPt: result.width,
          heightPt: result.height,
          bodyWidthPt: g.column ?? undefined,
        },
        result.fix ? { width: result.width } : null,
      );
    }
    if (g.kind === "move" && info.style === "free" && result.page === sel.page) {
      const dx = result.x - info.rect[0];
      const dy = result.y - info.rect[1];
      if (Math.hypot(dx, dy) < 0.5) return undefined;
      return run({ op: "move", dx, dy }, { page: result.page, cx: result.cx, cy: result.cy });
    }
    if (g.kind === "move") return moveToPage(result);
    return relocate(result);
  }

  /** Moves the selected image to the place in the text nearest `(x, y)` on `page`. */
  function relocate({ page, x, y }) {
    return track(
      (async () => {
        // Measured again once the engine has what the editor shows.
        if (!(await options.ready())) return;
        const anchor = await anchorOn(page, x, y);
        if (!anchor) return;
        await run({
          op: "relocate",
          path: anchor.path,
          offset: anchor.offset,
          container: anchor.container,
        });
      })(),
    );
  }

  /**
   * Moves a freely placed image to another page: its call goes to the text on
   * that page (so it's placed there), then it's moved to where it was dropped,
   * its centre at `(cx, cy)`. Only once: a correction that finds it on yet
   * another page leaves it there.
   */
  function moveToPage({ page, cx, cy }) {
    return track(
      (async () => {
        if (!(await options.ready())) return;
        const anchor = await anchorOn(page, cx, cy, { free: true });
        if (!anchor) {
          options.status(
            `Page ${page + 1} has no text of its own to put the image next to in the source.`,
          );
          return;
        }
        await run(
          { op: "relocate", path: anchor.path, offset: anchor.offset, container: anchor.container },
          { page, cx, cy, moved: true },
        );
      })(),
    );
  }

  // --- Keys ---------------------------------------------------------------------------

  const nudge = { dx: 0, dy: 0, timer: null };

  selBox.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && (key === "z" || key === "y")) {
      e.preventDefault();
      const target = key === "y" || e.shiftKey ? options.redo() : options.undo();
      // The image (if it's still there) is where the edit left the cursor.
      if (target && sel) {
        sel.target = target;
        pendingFix = null;
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      clear();
      return;
    }
    if (!sel?.info?.editable || mod) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      act(() => run({ op: "remove" }));
      return;
    }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key] && sel.info.style === "free") {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      nudge.dx += arrows[e.key][0] * step;
      nudge.dy += arrows[e.key][1] * step;
      const slot = previewEl.children[sel.page];
      const { scale } = pointOn(slot, { clientX: 0, clientY: 0 });
      selBox.style.translate = `${nudge.dx * scale}px ${nudge.dy * scale}px`;
      clearTimeout(nudge.timer);
      nudge.timer = setTimeout(() => {
        const { dx, dy } = nudge;
        nudge.dx = nudge.dy = 0;
        act(() => run({ op: "move", dx, dy }));
      }, 350);
    }
  });

  // --- Dropping images ----------------------------------------------------------------

  let dropState = null;
  const isImageDrag = (e) => {
    const types = [...(e.dataTransfer?.types ?? [])];
    return types.includes(ASSET_MIME) || types.includes("Files");
  };

  previewEl.addEventListener("dragover", (e) => {
    if (!isImageDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    hideHover();
    const slot = slotAt(e);
    const page = slot ? pageIndex(slot) : -1;
    const lay = slot && knownLayout(page);
    if (!lay) {
      hideDrop();
      dropState = null;
      return;
    }
    const { x, y } = pointOn(slot, e);
    const free = e.shiftKey || e.altKey;
    const anchor = anchorAt(lay, x, y, { ...neighbours(page), free });
    if (free) {
      const ratio = draggedAsset()?.ratio;
      const column = lay.body?.[2] ?? Number(slot.dataset.vbWidth) * 0.75;
      const w = (column * defaultWidth(ratio)) / 100;
      const h = w / (ratio ?? 4 / 3);
      dropLine.remove();
      put(ghost, slot, [x - w / 2, y - h / 2, w, h]);
    } else if (anchor) {
      showLine(slot, anchor);
    } else {
      hideDrop();
    }
    dropState = { slot, page, x, y, free, anchor };
  });

  previewEl.addEventListener("dragleave", (e) => {
    if (!previewEl.contains(e.relatedTarget)) {
      hideDrop();
      dropState = null;
    }
  });

  previewEl.addEventListener("drop", async (e) => {
    if (!isImageDrag(e)) return;
    e.preventDefault();
    const state = dropState;
    dropState = null;
    hideDrop();
    if (!state?.anchor) {
      options.status("Drop images next to the document's text.");
      return;
    }
    const ratio = draggedAsset()?.ratio ?? null;
    const dragged = e.dataTransfer.getData(ASSET_MIME);
    const paths = dragged ? [dragged] : await importFiles([...e.dataTransfer.files]);
    if (!paths?.length) return;
    act(() => track(placeDropped(state, paths, ratio)));
  });

  /** Puts images dropped from the panel or the desktop where `state` says. */
  async function placeDropped(state, paths, ratio) {
    // Where it goes, measured again once the engine has what the editor shows.
    if (!(await options.ready())) return;
    const lay = await layout(state.page);
    const anchor = await anchorOn(state.page, state.x, state.y, { free: state.free });
    if (!anchor) return;
    state.anchor = anchor;

    if (state.free) {
      // Centred where it's dropped. Its height is a guess until it has
      // compiled (a file from elsewhere has no thumbnail yet), and the text's
      // top left is only roughly known, so the correction afterwards places
      // it exactly.
      const body = lay?.body ?? [0, 0, Number(state.slot.dataset.vbWidth), 0];
      const pct = defaultWidth(ratio);
      const w = (body[2] * pct) / 100;
      const h = w / (ratio ?? 4 / 3);
      const { text, selectAt } = blockFor(paths.slice(0, 1), "free", {
        pct,
        dx: state.x - w / 2 - body[0],
        dy: state.y - h / 2 - body[1],
      });
      const select = await insertBlock(state.anchor, text, selectAt);
      if (select) {
        sel = { target: select, page: state.page, info: null };
        pendingFix = { target: select, page: state.page, cx: state.x, cy: state.y };
        follow = true;
        await untilCompiled();
      }
    } else {
      const { text, selectAt } = blockFor(paths, "inline", { pct: defaultWidth(ratio) });
      const select = await insertBlock(state.anchor, text, selectAt);
      if (select) {
        sel = { target: select, page: state.page, info: null };
        follow = true;
        await untilCompiled();
      }
    }
  }

  // --- Following compiles ------------------------------------------------------------

  /** After each compile, once its pages are shown: finds the selection again. */
  async function compiled() {
    // A compile of text from before the latest edits (it was under way when
    // they were made, as when they opened another file): the next one is
    // the one to look at.
    if (!options.inSync()) return;
    const compile = generation;
    try {
      await refind();
    } finally {
      seen = Math.max(seen, compile);
      compileWaiters = compileWaiters.filter(({ wanted, resolve }) => {
        if (wanted > seen) return true;
        resolve();
        return false;
      });
    }
  }

  async function refind() {
    hideHover();
    if (!sel) return;
    const target = sel.target;
    const found = await invoke("find_image", target).catch(() => null);
    if (sel?.target !== target) return; // moved on meanwhile
    if (!found) {
      clear();
      return;
    }
    const lay = await layout(found.page);
    if (sel?.target !== target) return;
    const info = lay?.images.find((i) => sameTarget(i, target));
    if (!info) {
      clear();
      return;
    }
    sel.page = found.page;
    sel.info = info;
    render();
    if (follow && !gesture) reveal(found.page, info.rect, { onlyIfHidden: true });
    follow = false;

    const fix = pendingFix;
    pendingFix = null;
    if (!fix || !sameTarget(fix.target, target)) return;
    if (fix.cx !== undefined && info.style === "free") {
      // On another page, as when an image that was pushed onto the next page
      // (for want of room) is made free: it goes with the text on its page.
      if (fix.page !== found.page) {
        if (!fix.moved) moveToPage(fix);
        return;
      }
      const [x, y, w, h] = info.rect;
      const dx = fix.cx - (x + w / 2);
      const dy = fix.cy - (y + h / 2);
      if (Math.abs(dx) > 0.75 || Math.abs(dy) > 0.75) run({ op: "move", dx, dy });
    } else if (fix.width !== undefined && Math.abs(info.rect[2] - fix.width) > 1) {
      const scale = fix.width / info.rect[2];
      run({
        op: "resize",
        scale,
        widthPt: fix.width,
        heightPt: info.rect[3] * scale,
      });
    }
  }

  /** Scrolls the preview to `rect` on `page`. */
  function reveal(page, rect, { onlyIfHidden = false } = {}) {
    const slot = previewEl.children[page];
    if (!slot) return;
    const r = slot.getBoundingClientRect();
    const view = scrollEl.getBoundingClientRect();
    const scale = r.width / Number(slot.dataset.vbWidth);
    const top = r.top + rect[1] * scale;
    const bottom = top + rect[3] * scale;
    if (onlyIfHidden && top >= view.top && bottom <= view.bottom) return;
    scrollEl.scrollTop += top - view.top - Math.max(24, (view.height - (bottom - top)) / 3);
  }

  /** Selects the image at `{ page, path, from }` and scrolls to it. */
  async function show(place) {
    const lay = await layout(place.page);
    const info = lay?.images.find((i) => sameTarget(i, place));
    if (!info) return;
    reveal(place.page, info.rect);
    select(info, place.page);
    selBox.classList.remove("is-flash");
    void selBox.offsetWidth;
    selBox.classList.add("is-flash");
  }

  return {
    /** Handles a click on the preview. "image" when it picked an image (the
     *  click should still show its source), "drag" when it ended a drag (nothing
     *  else to do), or null. */
    async pick(e) {
      if (suppressClick) return "drag";
      const slot = slotAt(e);
      if (!slot) return null;
      const page = pageIndex(slot);
      const lay = await layout(page);
      const { x, y } = pointOn(slot, e);
      const image = imageAt(lay, x, y);
      if (image && image.from != null) {
        select(image, page);
        return "image";
      }
      clear();
      return null;
    },
    /** Whether the pointer is on an image, as far as that's known by now. */
    isOver(e) {
      const slot = slotAt(e);
      if (!slot) return false;
      const { x, y } = pointOn(slot, e);
      return imageAt(knownLayout(pageIndex(slot)), x, y)?.from != null;
    },
    /** A compile finished: what the engine said about pages is out of date. */
    invalidate() {
      generation++;
    },
    compiled,
    show,
    clear,
    /** Keeps the selection on its image as the text before it changes. */
    mapChanges(path, changes) {
      for (const holder of [sel, pendingFix]) {
        const target = holder?.target;
        if (target && target.path === path) {
          holder.target = { path, from: changes.mapPos(target.from, 1) };
        }
      }
    },
    get selected() {
      return sel?.target ?? null;
    },
  };
}

/** A new image's width, as a percentage of the column: wide ones span it. */
export function defaultWidth(ratio) {
  if (!ratio) return 60;
  if (ratio >= 1.2) return 100;
  if (ratio >= 0.85) return 60;
  return 45;
}

function element(className) {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

function fmt(n, digits) {
  return n
    .toFixed(digits)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?)0+$/, "$1");
}
