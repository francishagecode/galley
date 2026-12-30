// The page editor: the typeset pages, to type on. What's on screen is what is
// exported, letter for letter, drawn by the engine.
//
// The source stays where it was, in the editor's state (CodeMirror's), with the
// visual editor's rules for changing it; only its view isn't shown. This puts
// the pages on canvases, the cursor and the selection on the pages, and what is
// typed, clicked and dragged into that state.
//
//   wire.js    the line to the engine
//   layer.js   where each letter is
//   echo.js    what is typed, until it has been laid out
//   plan.js    where in the source a cursor can be
//   popup.js   completions, and the source of a formula and the like
//
// What makes it fast: an edit goes to the engine in the event that made it, and
// comes back once, with everything there is to know. Typst starts from what it
// knew before. Only what changed on a page is drawn, sent and put on its canvas.
// The cursor and selection are worked out here. And letters are on screen in
// the frame after they're typed, whatever Typst has to do for them.
import { ChangeSet, EditorSelection } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { completionStatus } from "@codemirror/autocomplete";
import { diagnosticCount, forEachDiagnostic } from "@codemirror/lint";
import { getSearchQuery, searchPanelOpen } from "@codemirror/search";
import { isApart } from "../visual/guard.js";
import { copied, pasteInto } from "../visual/paste.js";
import { planned, visualField } from "../visual/state.js";
import { pathAt } from "../visual/tree.js";
import { Letters, draft, nearest, paper, strip } from "./echo.js";
import { readLayer } from "./layer.js";
import { completions, sourcePopup } from "./popup.js";
import { openWire, pixels } from "./wire.js";

/** The widest a page is drawn, in device pixels. */
const MAX_WIDTH = 6000;

/**
 * Sets up the page editor. `options` has
 *   view            the editor whose text the pages are of
 *   previewEl       holds the page slots, in `scrollEl`
 *   connect()       asks for the line to the engine
 *   letters(font, chars)   the engine's `letters`
 *   width()         how wide pages are, in device pixels
 *   compile()       has the document compiled, soon
 *   loaded()        a page has arrived, and the next can be asked for
 *   isImage(event)  whether that is the image tool's
 *   onPaste(event)  takes pasted files, or returns false
 *   popupExtensions what an editor of a piece of source has
 *   panels          holds the find panel
 *   menu(selected)  opens the menu to cut, copy and paste with
 *   covered()       how much of the bottom of the pages is under something
 *   scrolled()      someone moved to another place on the page
 */
export function createPageEditor(options) {
  const { view, previewEl, scrollEl } = options;
  let active = false;
  let ask = null;
  const pages = new Map(); // by slot
  const letters = new Letters(options.letters, () => draw());

  // What has the keyboard. It's no part of the pages: the browser goes through
  // all that's in an element with an EditContext, for every key and frame.
  const inputEl = document.createElement("div");
  inputEl.className = "page-input";
  inputEl.tabIndex = -1;
  inputEl.setAttribute("role", "textbox");
  inputEl.setAttribute("aria-multiline", "true");
  inputEl.setAttribute("aria-label", "Text of the page");
  scrollEl.before(inputEl);

  // The text that the pages are of, and what has been done to it since.
  let base = null; // { doc, version, pending, quiet }
  let flight = null; // the same for what the engine is working on
  let near = null; // { page, x, y }: where the cursor was last
  let side = 1; // of the end of a line, -1, and the start of the next
  let goal = null; // where on the line up and down go to
  let ghost = null; // see `ghostAt`
  let failed = false;

  const slots = () => [...previewEl.children];
  const indexOf = (slot) => Array.prototype.indexOf.call(previewEl.children, slot);
  const state = () => view.state;
  const visual = () => view.state.field(visualField);

  // -------------------------------------------------------------------------
  // Pages.

  class PageCanvas {
    constructor(slot) {
      this.slot = slot;
      this.canvas = document.createElement("canvas");
      this.marks = document.createElement("div");
      this.marks.className = "page-marks";
      this.hash = null;
      this.width = 0;
      this.layer = null;
      this.old = null; // from the layer's text to the base's
      this.echoed = null;
      this.draft = null;
    }

    get scale() {
      return this.width / Number(this.slot.dataset.vbWidth);
    }

    /** Puts what the engine sent on the canvas. */
    apply({ hash, width, height, patches, layer }, bytes) {
      this.restore();
      if (width !== this.width || height !== this.shadow?.height) {
        this.width = width;
        this.canvas.width = width;
        this.canvas.height = height;
        this.context = this.canvas.getContext("2d");
        this.shadow = new ImageData(width, height);
      }
      for (const patch of patches) {
        const [x, y, w, h] = patch;
        const image = pixels(bytes, patch);
        this.context.putImageData(image, x, y);
        const { data } = this.shadow;
        if (w === width) data.set(image.data, y * width * 4);
        else {
          for (let row = 0; row < h; row++) {
            const line = image.data.subarray(row * w * 4, (row + 1) * w * 4);
            data.set(line, ((y + row) * width + x) * 4);
          }
        }
      }
      if (layer) {
        this.layer = readLayer(layer, bytes);
        this.old = null;
      }
      this.hash = hash;
      if (!this.canvas.isConnected) {
        this.slot.querySelector("img")?.remove();
        this.slot.prepend(this.canvas, this.marks);
      }
    }

    /** Takes what isn't from Typst off the canvas. */
    restore() {
      if (!this.echoed) return;
      const [x, y, w, h] = this.echoed;
      this.context.putImageData(this.shadow, 0, 0, x, y, w, h);
      this.echoed = null;
    }

    /** Draws a line with the edits in it that haven't been laid out. */
    echo(made) {
      const { layer, scale, context, shadow, width } = this;
      const { line, parts, letters: added } = made;
      const px = (pt) => Math.round(pt * scale);
      const { y0, y1 } = strip(layer, line);
      const top = Math.max(0, px(y0));
      const height = Math.min(shadow.height, px(y1)) - top;
      const from = Math.max(0, px(parts[0].x0) - (parts[0].by < 0 ? px(-parts[0].by) + 1 : 0));
      const end = line.x1 + Math.max(0, made.width);
      const to = Math.min(width, px(end + line.size * 0.4));
      const color = paper(shadow, px(line.x0), top, px(line.x1), top + height);
      if (!color || to <= from || height <= 0) return;
      this.echoed = [from, top, to - from, height];
      const [r, g, b, a] = color.split(",");
      context.clearRect(from, top, to - from, height);
      context.fillStyle = `rgba(${r}, ${g}, ${b}, ${a})`;
      context.fillRect(from, top, to - from, height);
      // Letters lean over the edge of their place: what's kept has its rim.
      const rim = Math.round(line.size * 0.06 * scale);
      const first = parts[0];
      if (px(first.x0) > from && first.by >= 0) {
        context.putImageData(shadow, 0, 0, from, top, px(first.x0) - from, height);
      }
      for (const { x0, x1, by } of parts) {
        const a0 = px(x0);
        const a1 = x1 === line.x1 ? px(x1 + line.size * 0.3) : px(x1);
        if (a1 > a0) context.putImageData(shadow, px(by), 0, a0, top, a1 - a0 + rim, height);
      }
      for (const { char, x, run } of added) {
        const letter = letters.get(run.font, char);
        if (!letter) continue;
        const size = run.size * scale;
        context.setTransform(size, 0, 0, size, x * scale, run.baseline * scale);
        context.fillStyle = run.color;
        context.fill(letter.path);
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
    }

    remove() {
      this.canvas.remove();
      this.marks.remove();
      pages.delete(this.slot);
    }
  }

  function pageOf(slot) {
    let page = pages.get(slot);
    if (!page) pages.set(slot, (page = new PageCanvas(slot)));
    return page;
  }

  const width = () => Math.min(options.width(), MAX_WIDTH);

  function onScreen() {
    const { top, bottom } = scrollEl.getBoundingClientRect();
    const { children } = previewEl;
    // The first that ends below the top, of pages that are in order.
    let lo = 0;
    let hi = children.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (children[mid].getBoundingClientRect().bottom > top) hi = mid;
      else lo = mid + 1;
    }
    const found = [];
    for (let i = Math.max(0, lo - 1); i < children.length; i++) {
      const r = children[i].getBoundingClientRect();
      if (r.top >= bottom) break;
      if (r.bottom > top) found.push(children[i]);
    }
    return found;
  }

  // -------------------------------------------------------------------------
  // The engine.

  /**
   * Compiles, with `args` as for `compile_typst`, and brings the pages on screen
   * up to date. Resolves to what that command does.
   */
  async function compile(args, path) {
    ask ??= openWire(options.connect);
    const { doc } = state();
    ghost = active && hasFocus() ? ghostAt(state()) : null;
    const shown = onScreen().map((slot) => {
      const page = pages.get(slot);
      const stale = !page?.layer || page.path !== path;
      return {
        index: indexOf(slot),
        width: width(),
        hash: page?.width === width() ? page.hash : null,
        layer: stale,
      };
    });
    // The first compile: there are no pages yet, and one is a good guess.
    if (!shown.length) shown.push({ index: 0, width: width(), hash: null });
    const mine = {
      doc,
      path,
      before: base?.pending ?? ChangeSet.empty(doc.length),
      pending: ChangeSet.empty(doc.length),
      quiet: false,
    };
    flight = mine;
    try {
      const answer = await ask("live", { ...args, path, ghost, shown });
      answer.request = mine;
      return answer;
    } catch (e) {
      if (flight === mine) flight = null;
      throw e;
    }
  }

  /** Shows what a compile came to. The slots have been made for its pages. */
  function show(answer) {
    const { request: mine, version, views, bytes } = answer;
    if (!mine || flight !== mine) return;
    flight = null;
    failed = !answer.success;
    if (failed) {
      draw();
      return;
    }
    for (const page of pages.values()) {
      page.restore();
      const { before } = mine;
      if (page.path !== mine.path || before.length !== (page.old?.newLength ?? before.length)) {
        page.layer = null;
      } else {
        page.old = page.old ? page.old.composeDesc(before.desc) : before.desc;
      }
    }
    base = { doc: mine.doc, path: mine.path, version, pending: mine.pending, quiet: mine.quiet };
    for (const made of views) {
      const slot = previewEl.children[made.index];
      if (!slot) continue;
      const page = pageOf(slot);
      page.apply(made, bytes);
      if (made.layer) page.path = mine.path;
    }
    draw();
  }

  let loading = 0;

  /** Gets the pages near what's on screen that have changed, or have none yet. */
  function load(near) {
    if (!ask || !base) return;
    const waiting = near.filter((slot) => {
      const page = pages.get(slot);
      const { hash } = slot.dataset;
      if (!hash || page?.asked === `${hash} ${base.version}`) return false;
      return !page?.layer || page.hash !== hash || page.width !== width();
    });
    for (const slot of waiting.slice(0, 4 - loading)) loadPage(slot);
  }

  async function loadPage(slot) {
    const { hash } = slot.dataset;
    const page = pageOf(slot);
    page.asked = `${hash} ${base.version}`;
    loading++;
    const index = indexOf(slot);
    try {
      const answer = await ask("page", { hash, index, width: width(), layer: true });
      // Only when it's of the text the other pages are of.
      if (slot.dataset.hash === hash && base?.version === answer.version && pages.has(slot)) {
        page.apply(answer.views[0], answer.bytes);
        page.path = base.path;
        draw();
      }
    } catch {
      // Compiled again meanwhile. It's asked for again after that.
    } finally {
      if (page.asked === `${hash} ${base?.version}`) page.asked = null;
      loading--;
      options.loaded();
    }
  }

  // -------------------------------------------------------------------------
  // Places: in the text now, and in what a page's layer is of.

  let backwards = { pending: null, desc: null };
  /** From the text now to the base's. */
  function back(pos, assoc = -1) {
    if (backwards.pending !== base.pending) {
      backwards = { pending: base.pending, desc: base.pending.invertedDesc };
    }
    return backwards.desc.mapPos(pos, assoc);
  }

  const inLayer = (page, pos, assoc = -1) => {
    if (!page.old) return pos;
    if (page.olds?.old !== page.old) page.olds = { old: page.old, desc: page.old.invertedDesc };
    return page.olds.desc.mapPos(pos, assoc);
  };

  const fromLayer = (page, pos, assoc) =>
    base.pending.mapPos(page.old ? page.old.mapPos(pos, assoc) : pos, assoc);

  /** Pages with a layer, in order: `[index, page]`. */
  const layered = () =>
    [...pages.values()]
      .filter((page) => page.layer)
      .map((page) => [indexOf(page.slot), page])
      .sort((a, b) => a[0] - b[0]);

  /** Where a cursor at `pos` goes: `{ page, index, x, line, run }`, or null. */
  function place(pos, which = side) {
    if (!base) return null;
    const fresh = typed(pos);
    if (fresh) return fresh;
    let best = null;
    let least = Infinity;
    for (const [index, page] of layered()) {
      const at = inLayer(page, back(pos));
      const like = near?.index === index ? near : null;
      const caret = nearest(page.layer.carets(at, which), like);
      if (!caret) continue;
      const away =
        caret.gap * 1000 +
        (near ? Math.abs(index - near.index) * 800 : index) +
        (like ? Math.abs(caret.line.baseline - like.y) : 0);
      if (away < least) {
        least = away;
        best = { ...caret, page, index, at };
      }
    }
    if (!best) return null;
    // Far from any letter of this page: it's on a page that isn't here.
    if (best.gap > 3000) return null;
    return drafted(best, pos) ?? spaced(best, pos);
  }

  /** The same, in a line with edits that aren't laid out yet. */
  function drafted(caret, pos) {
    const made = caret.page.draft;
    if (!made || made.line !== caret.line || pos < made.edits[0].edit.now.from) return null;
    const part = made.parts.findLast(({ x0 }) => x0 <= caret.x + 0.01);
    return part ? { ...caret, x: caret.x + part.by } : null;
  }

  /** A cursor among letters that aren't laid out yet. */
  function typed(pos) {
    const index = near?.index;
    const page = pages.get(previewEl.children[index]);
    for (const { edit, run, at, spot } of page?.draft?.edits ?? []) {
      const { from, to } = edit.now;
      if (pos < from || pos > to) continue;
      return { ...spot, page, index, run, x: at[pos - from], line: page.draft.line };
    }
    return null;
  }

  /** The same, after a space at the end of a line or an empty new one. */
  function spaced(caret, pos) {
    const { page, cluster, right, run } = caret;
    if (!right || caret.in) return caret;
    const end = fromLayer(page, cluster.t, -1);
    if (end >= pos) return caret;
    const text = state().doc.sliceString(end, Math.min(pos, end + 200));
    if (/\n/.test(text)) {
      if (!base.pending.empty || failed) {
        // A line that isn't there yet.
        const { line } = caret;
        return { ...caret, x: line.x0, drop: line.size * 1.9 };
      }
      return caret;
    }
    const spaces = /[ \t]+$/.exec(text);
    if (!spaces) return caret;
    return { ...caret, x: caret.x + (letters.advance(run.font, " ") ?? 0.25) * run.size };
  }

  // -------------------------------------------------------------------------
  // Drawing.

  const caretEl = document.createElement("div");
  caretEl.className = "page-caret";
  const blink = caretEl.animate(
    [{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0, offset: 0.55 }, { opacity: 0 }],
    { duration: 1100, iterations: Infinity },
  );
  blink.cancel();
  let shownCaret = null;

  /** Edits that aren't laid out, with the source before them, for a page. */
  function editsFor(page) {
    const edits = [];
    base.pending.iterChanges((f, t, from, to, inserted) => {
      const start = inLayer(page, f, -1);
      const end = Math.max(start, inLayer(page, t, 1));
      const caret = nearest(page.layer.carets(start, -1), near);
      const before = caret && caret.right ? start - caret.gap : start;
      edits.push({
        f: start,
        t: end,
        insert: inserted.toString(),
        gap: base.doc.sliceString(f - (start - before), f),
        now: { from, to },
      });
    });
    return edits;
  }

  /** Brings everything that isn't the page itself up to date. */
  function draw() {
    if (!active) return;
    for (const page of pages.values()) {
      page.restore();
      page.draft = null;
    }
    // An edit made by a command, such as one that makes words bold, is only
    // shown when it's done.
    const page = near && pages.get(previewEl.children[near.index]);
    if (page?.layer && base && !base.pending.empty && (!base.quiet || failed)) {
      page.draft = draft(page.layer, editsFor(page), near, letters.advance);
      if (page.draft) page.echo(page.draft);
    }
    drawSelection();
  }

  let found = null;

  /** What the find panel looks for: `{ from, to }`, in order. */
  function matches() {
    if (!searchPanelOpen(state())) return (found = null);
    const { doc } = state();
    const query = getSearchQuery(state());
    if (found?.doc === doc && found.query.eq(query)) return found.list;
    const list = [];
    if (query.valid) {
      const cursor = query.getCursor(state());
      for (let m = cursor.next(); !m.done && list.length < 5000; m = cursor.next()) {
        if (m.value.from < m.value.to) list.push(m.value);
      }
    }
    found = { doc, query, list };
    return list;
  }

  let errors = 0; // how many are shown

  /** A line under what Typst can't make sense of, laid out or just typed. */
  function errorMarks(page) {
    const marks = [];
    forEachDiagnostic(state(), ({ severity }, from, to) => {
      const under = (line, x0, x1) => {
        const y = (line.run?.baseline ?? line.baseline) + line.size * 0.14;
        const cls = `page-error is-${severity}`;
        if (x1 > x0) marks.push({ x0, x1, y0: y, y1: y + line.size * 0.12, cls });
      };
      for (const { edit, at } of page.draft?.edits ?? []) {
        const { from: f, to: t } = edit.now;
        const within = (pos) => at[Math.min(Math.max(pos, f), t) - f];
        if (from < t && to > f) under(page.draft.line, within(from), within(to));
      }
      const f = inLayer(page, back(from, 1), 1);
      const t = inLayer(page, back(to, -1), -1);
      for (const { x0, x1, line } of page.layer.bars(f, t)) under(line, x0, x1);
    });
    return marks;
  }

  function drawSelection() {
    const { main } = state().selection;
    const unit = chosenUnit();
    const all = matches();
    errors = diagnosticCount(state());
    for (const [, page] of layered()) {
      const marks = errors ? errorMarks(page) : [];
      if (all?.length) {
        const own = all.map(({ from, to }) => ({
          from: inLayer(page, back(from, 1), 1),
          to: inLayer(page, back(to, -1), -1),
        }));
        for (const { x0, x1, line } of page.layer.barsOf(own)) {
          marks.push({ x0, x1, y0: line.top, y1: line.bottom, cls: "page-match" });
        }
      }
      if (!main.empty) {
        const f = inLayer(page, back(main.from, 1), 1);
        const t = inLayer(page, back(main.to, -1), -1);
        const around = unit && page.layer.bounds(f, t);
        if (around) marks.push({ ...around, cls: "page-unit" });
        else {
          for (const { x0, x1, line } of page.layer.bars(f, t)) {
            marks.push({ x0, x1, y0: line.top, y1: line.bottom, cls: "page-bar" });
          }
        }
      }
      paint(page, marks);
    }
    const caret = place(main.head);
    shownCaret = caret;
    if (!caret || unit) {
      caretEl.remove();
      placeInput(caret);
      return;
    }
    near = { index: caret.index, x: caret.x, y: caret.line.baseline };
    const { run, page, drop = 0 } = caret;
    letters.font(run.font); // for what is typed next
    const s = page.slot;
    const w = Number(s.dataset.vbWidth);
    const h = Number(s.dataset.vbHeight);
    const top = run.baseline + drop - Math.min(run.ascent, run.size * 0.92);
    const tall = Math.min(run.ascent, run.size * 0.92) + Math.min(run.descent, run.size * 0.26);
    caretEl.style.left = `${(caret.x / w) * 100}%`;
    caretEl.style.top = `${(top / h) * 100}%`;
    caretEl.style.height = `${(tall / h) * 100}%`;
    if (caretEl.parentElement !== s) s.append(caretEl);
    // It doesn't blink while it's moving.
    if (blink.playState !== "idle") blink.currentTime = 0;
    caretEl.hidden = !main.empty;
    placeInput(caret);
  }

  function paint(page, marks) {
    const { marks: el, slot } = page;
    const w = Number(slot.dataset.vbWidth);
    const h = Number(slot.dataset.vbHeight);
    while (el.children.length > marks.length) el.lastChild.remove();
    marks.forEach(({ x0, y0, x1, y1, cls }, i) => {
      const bar = el.children[i] ?? el.appendChild(document.createElement("div"));
      const pad = cls === "page-unit" ? 2 : 0;
      bar.className = cls;
      bar.style.left = `${((x0 - pad) / w) * 100}%`;
      bar.style.top = `${((y0 - pad) / h) * 100}%`;
      bar.style.width = `${((x1 - x0 + pad * 2) / w) * 100}%`;
      bar.style.height = `${((y1 - y0 + pad * 2) / h) * 100}%`;
    });
  }

  /** Where a caret is on screen, for popups and input methods. */
  function rectOf(caret) {
    if (!caret) return null;
    const { page, line, run, drop = 0 } = caret;
    const r = page.slot.getBoundingClientRect();
    const s = r.width / Number(page.slot.dataset.vbWidth);
    const top = r.top + (run.baseline + drop - run.ascent) * s;
    const bottom = r.top + (run.baseline + drop + run.descent) * s;
    return { left: r.left + caret.x * s, top, bottom, size: line.size * s };
  }

  /** Scrolls to the cursor when it's out of sight. */
  function reveal() {
    const rect = rectOf(shownCaret);
    if (!rect) return false;
    const box = scrollEl.getBoundingClientRect();
    const margin = Math.min(60, box.height / 6);
    const bottom = box.bottom - Math.max(margin, options.covered());
    if (rect.top < box.top + margin) scrollEl.scrollTop -= box.top + margin - rect.top;
    else if (rect.bottom > bottom) scrollEl.scrollTop += rect.bottom - bottom;
    // A page can be wider than the window.
    const aside = Math.min(40, box.width / 6);
    if (rect.left < box.left + aside) scrollEl.scrollLeft -= box.left + aside - rect.left;
    else if (rect.left > box.right - aside) scrollEl.scrollLeft += rect.left - box.right + aside;
    return true;
  }

  // -------------------------------------------------------------------------
  // The text.

  /** The thing that is selected as one, if one is. */
  function chosenUnit() {
    const { from, to, empty } = state().selection.main;
    if (empty) return null;
    return visual().layout.units.find((u) => u.f === from && u.t === to && !u.open) ?? null;
  }

  /** Whether `pos` is in text that's in settings, such as a page's header. */
  function inSettings(pos) {
    return visual().layout.units.some((u) => u.unseen && u.f < pos && pos < u.t);
  }

  /**
   * Where an empty paragraph, list item or cell needs a letter for Typst to
   * make a line of it, for the cursor to be on. The engine puts one there, only
   * for the pages on screen.
   */
  function ghostAt({ doc, selection }) {
    const { main } = selection;
    if (!main.empty) return null;
    const { head } = main;
    const { layout, ready } = visual();
    if (!ready || layout.code.some(([f, t]) => f <= head && head <= t)) return null;
    if (inSettings(head) || layout.units.some((u) => u.kind === "raw" && u.f < head && head < u.t))
      return null;
    if (doc.sliceString(head - 1, head) === "[" && doc.sliceString(head, head + 1) === "]")
      return head;
    const line = doc.lineAt(head);
    const before = line.text.slice(0, head - line.from);
    if (line.text.slice(before.length).trim()) return null;
    if (/^\s*([-+/]|=+|\d+\.)\s+$/.test(before)) return head;
    if (before.trim()) return null;
    const isBlank = (n) => n < 1 || n > doc.lines || !doc.line(n).text.trim();
    const opens = (n) => n >= 1 && /\[\s*$/.test(doc.line(n).text);
    const closes = (n) => n <= doc.lines && /^\s*\]/.test(doc.line(n).text);
    const { number } = line;
    if (!isBlank(number - 1) && !opens(number - 1)) return null;
    if (!isBlank(number + 1) && !closes(number + 1)) return null;
    return head;
  }

  /** From a comment that someone was writing in the source, say, to after it. */
  function leaveUnseen() {
    const { head } = state().selection.main;
    const unit = visual().layout.units.find(
      ({ kind, f, t }) => (kind === "setup" || kind === "comment") && f <= head && head < t,
    );
    if (unit) select(unit.t, unit.t);
  }

  /** The text changed. */
  function edited(update) {
    if (!active) return;
    const quiet = !update.transactions.every(
      (tr) => !tr.docChanged || tr.isUserEvent("input.type") || tr.isUserEvent("delete"),
    );
    for (const now of [base, flight]) {
      if (!now) continue;
      if (now.pending.newLength !== update.changes.length) {
        // The text of another file.
        base = flight = null;
        break;
      }
      now.pending = now.pending.compose(update.changes);
      now.quiet = !now.pending.empty && (now.quiet || quiet);
    }
    side = 1;
    goal = null;
  }

  /** The text or the selection changed: the page shows it at once. */
  function changed() {
    if (!active) return;
    draw();
    const isFinding = options.panels.contains(document.activeElement);
    if (isFinding) reveal();
    if (hasFocus()) {
      // What is clicked is in sight. Moving it would put a second click elsewhere.
      if (!pointing) reveal();
      if (!flight && ghostAt(state()) !== ghost) options.compile();
    }
    syncContext();
    popup.update(rectOf(shownCaret));
  }

  function select(anchor, head, { exact = false } = {}) {
    view.dispatch({
      selection: EditorSelection.single(anchor, head),
      userEvent: "select",
      ...(exact && { annotations: planned.of(true) }),
    });
  }

  // -------------------------------------------------------------------------
  // The mouse.

  const distance = (slot, x, y) => {
    const r = slot.getBoundingClientRect();
    const dx = Math.max(r.left - x, x - r.right, 0);
    return Math.max(r.top - y, y - r.bottom, 0) + dx;
  };

  /** What's at a point of the window: `{ page, index, x, y }` in points. */
  function pointAt({ clientX, clientY }, slot = null) {
    const all = slots();
    if (!all.length) return null;
    slot ??= all.reduce((a, b) =>
      distance(b, clientX, clientY) < distance(a, clientX, clientY) ? b : a,
    );
    const page = pages.get(slot);
    if (!page?.layer) return null;
    const r = slot.getBoundingClientRect();
    const s = r.width / Number(slot.dataset.vbWidth);
    return { page, index: indexOf(slot), x: (clientX - r.left) / s, y: (clientY - r.top) / s };
  }

  /** The place in the text at a point, with what's there. */
  function textAt(event, slot = null) {
    const point = base && pointAt(event, slot);
    if (!point) return null;
    const { page } = point;
    let { x } = point;
    const hit = page.layer.hit(x, point.y);
    if (!hit) return null;
    // On letters that have moved over for new ones.
    if (page.draft?.line === hit.line) {
      const part = page.draft.parts.findLast((p) => p.x0 + p.by <= x);
      if (part) x -= part.by;
    }
    const at = page.draft?.line === hit.line ? page.layer.hitLine(hit.line, x, point.y) : hit;
    const unit = around(at.cluster, page);
    const pos = posOf(at, page, unit, x);
    return { ...at, unit, pos, page, index: point.index, x: point.x, y: point.y };
  }

  /** What a letter is part of that is one thing here, like a formula. */
  function around(cluster, page) {
    const f = fromLayer(page, cluster.f, 1);
    const t = fromLayer(page, cluster.t, -1);
    const { units } = visual().layout;
    // The innermost: something in a box is chosen before the box is. A footnote
    // is one thing where its number is, and text at the foot of the page.
    const of = (u) => !u.open && u.f <= f && t <= u.t;
    return units.findLast((u) => of(u) && !(u.kind === "footnote" && !cluster.whole)) ?? null;
  }

  /** The place in the text for a hit. Beside a formula, that's outside it. */
  function posOf(hit, page, unit, x) {
    const { cluster, pos, side: end } = hit;
    if (unit && !unit.unseen) return x > cluster.x + cluster.w / 2 ? unit.t : unit.f;
    return fromLayer(page, pos, end < 0 || pos === cluster.t ? -1 : 1);
  }

  let drag = null;
  let pointing = false;
  let handled = false;
  let clicks = { n: 0, at: 0, x: 0, y: 0 };

  function onPointerDown(e) {
    handled = false;
    if (!active || e.button !== 0) return;
    const slot = e.target.closest(".page");
    // Beside the pages: the keyboard stays where it is.
    if (!slot && hasFocus()) e.preventDefault();
    if (!slot || e.target.closest(".image-frame, .image-bar") || options.isImage(e)) return;
    // To another place, or a page on the web.
    if (e.ctrlKey || e.metaKey) return;
    const hit = textAt(e, slot);
    if (!hit) return;
    // Text of another file: the click opens that.
    if (!hit.inside && foreign(slot, hit)) return;
    handled = true;
    e.preventDefault();
    focus();
    popup.close();
    options.scrolled();
    const again =
      e.timeStamp - clicks.at < 400 && Math.hypot(e.clientX - clicks.x, e.clientY - clicks.y) < 6;
    clicks = { n: again ? (clicks.n % 3) + 1 : 1, at: e.timeStamp, x: e.clientX, y: e.clientY };
    near = { index: hit.index, x: hit.x, y: hit.y };
    goal = null;

    const unit = hit.inside && (hit.cluster.whole || !hit.unit?.unseen) ? hit.unit : null;
    if (unit) {
      if (e.shiftKey) return;
      if (unit.unseen) {
        // Made by the document's settings, like a page number.
        if (clicks.n > 1) openSource(unit, e);
        return;
      }
      const chosen = chosenUnit()?.f === unit.f;
      side = 1;
      select(unit.f, unit.t, { exact: true });
      if (unit.enter || chosen || clicks.n > 1) openSource(unit);
      return;
    }
    if (belowAll(hit)) return;
    side = hit.side;
    const exact = inSettings(hit.pos);
    const { main } = state().selection;
    if (e.shiftKey) {
      select(main.anchor, hit.pos, { exact });
      side = hit.side;
      drag = { anchor: main.anchor, by: "letter" };
    } else if (clicks.n > 1) {
      const range = clicks.n === 2 ? wordAt(hit.pos) : paragraphAt(hit.pos);
      select(range.from, range.to, { exact });
      drag = { range, by: clicks.n === 2 ? "word" : "paragraph" };
    } else {
      select(hit.pos, hit.pos, { exact });
      side = hit.side;
      drag = { anchor: state().selection.main.head, by: "letter" };
    }
    drawSelection();
    previewEl.setPointerCapture(e.pointerId);
  }

  /** Whether there are letters at the point that aren't from this file. */
  function foreign(slot, { x, y }) {
    const { layer } = pages.get(slot);
    return layer.clusters.some(
      (c) =>
        c.f === 0xffffffff &&
        x >= c.x &&
        x <= c.x + c.w &&
        y >= c.run.baseline - c.run.ascent &&
        y <= c.run.baseline + c.run.descent,
    );
  }

  /** Below the last text of the document is where the next paragraph goes. */
  function belowAll({ index, page, y, line }) {
    if (index !== previewEl.children.length - 1 || y < line.bottom + line.size) return false;
    const { doc } = state();
    const text = doc.sliceString(Math.max(0, doc.length - 400));
    const last = page.layer.order.at(-1);
    const end = last && fromLayer(page, last.t, -1);
    // Only when something that isn't text is last, or a click goes to its end.
    const { units } = visual().layout;
    const unit = units.findLast((u) => u.block && !doc.sliceString(u.t).trim());
    if (!unit || !isApart(unit, visual().layout) || end > unit.t) return false;
    const gap = /\n\s*\n$/.test(text) ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    view.dispatch({
      changes: { from: doc.length, insert: gap },
      selection: { anchor: doc.length + gap.length },
      annotations: planned.of(true),
      userEvent: "input",
    });
    return true;
  }

  function wordAt(pos) {
    return state().wordAt(pos) ?? { from: pos, to: pos };
  }

  function paragraphAt(pos) {
    const { doc } = state();
    let first = doc.lineAt(pos);
    let last = first;
    const isText = (n) =>
      n >= 1 && n <= doc.lines && doc.line(n).text.trim() && !/^\s*[-+/=]/.test(doc.line(n).text);
    while (isText(first.number - 1) && isText(first.number)) first = doc.line(first.number - 1);
    while (isText(last.number + 1)) last = doc.line(last.number + 1);
    const marker = /^\s*(?:(?:[-+/]|=+|\d+\.)\s+)?/.exec(first.text)[0].length;
    return { from: first.from + marker, to: last.to };
  }

  let scrolling = null;

  function onPointerMove(e) {
    if (!drag) return;
    drag.event = e;
    extend(e);
    const box = scrollEl.getBoundingClientRect();
    const by = e.clientY < box.top + 24 ? -1 : e.clientY > box.bottom - 24 ? 1 : 0;
    if (by && !scrolling) {
      const step = () => {
        if (!drag || !scrolling) return;
        const past = Math.max(
          box.top + 24 - drag.event.clientY,
          drag.event.clientY - box.bottom + 24,
        );
        if (past <= 0) return (scrolling = null);
        scrollEl.scrollTop += Math.sign(drag.event.clientY - box.top - 24) * Math.min(24, past / 2);
        extend(drag.event);
        scrolling = requestAnimationFrame(step);
      };
      scrolling = requestAnimationFrame(step);
    }
  }

  function extend(e) {
    const hit = textAt(e);
    if (!hit) return;
    let { pos } = hit;
    let { anchor } = drag;
    if (drag.by !== "letter") {
      const range = drag.by === "word" ? wordAt(pos) : paragraphAt(pos);
      const isBefore = range.from < drag.range.from;
      anchor = isBefore ? drag.range.to : drag.range.from;
      pos = isBefore ? range.from : range.to;
    }
    const { main } = state().selection;
    if (main.anchor === anchor && main.head === pos) return;
    near = { index: hit.index, x: hit.x, y: hit.y };
    side = hit.side;
    select(anchor, pos, { exact: inSettings(pos) });
  }

  /** The menu is for what's selected, or for the place that was clicked. */
  function onContextMenu(e) {
    if (!active || e.defaultPrevented || !e.target.closest(".page") || options.isImage(e)) return;
    const hit = textAt(e, e.target.closest(".page"));
    if (!hit) return;
    e.preventDefault();
    focus();
    popup.close();
    const { main } = state().selection;
    if (main.empty || hit.pos < main.from || hit.pos > main.to) {
      near = { index: hit.index, x: hit.x, y: hit.y };
      const { unit } = hit;
      if (hit.inside && unit && !unit.unseen) select(unit.f, unit.t, { exact: true });
      else select(hit.pos, hit.pos, { exact: inSettings(hit.pos) });
      side = hit.side;
      drawSelection();
    }
    options.menu(!state().selection.main.empty);
  }

  function onPointerUp() {
    drag = null;
    if (scrolling) cancelAnimationFrame(scrolling);
    scrolling = null;
  }

  // -------------------------------------------------------------------------
  // Keys.

  /** Puts the cursor at what a line has at `x`, or selects up to there. */
  function goTo(index, line, x, extending) {
    const page = pages.get(previewEl.children[index]);
    const hit = page.layer.hitLine(line, x);
    if (!hit) return false;
    near = { index, x: hit.cluster.x, y: line.baseline };
    const { main } = state().selection;
    const own = around(hit.cluster, page);
    const unit = !extending && !own?.unseen ? own : null;
    const pos = posOf(hit, page, own, x);
    const kept = goal;
    if (unit?.block) select(unit.f, unit.t, { exact: true });
    else select(extending ? main.anchor : pos, pos, { exact: inSettings(pos) });
    goal = kept;
    side = hit.side;
    drawSelection();
    reveal();
    return true;
  }

  function vertically(down, extending) {
    const { main } = state().selection;
    const caret = shownCaret ?? place(main.head);
    if (!caret) return false;
    let { index, line } = caret;
    let { page } = caret;
    goal ??= caret.x;
    const x = goal;
    const unit = chosenUnit();
    if (unit) {
      // Past all of it.
      const f = inLayer(page, back(unit.f, 1), 1);
      const t = inLayer(page, back(unit.t, -1), -1);
      const r = page.layer.bounds(f, t);
      if (r) line = { ...line, baseline: down ? r.y1 : r.y0 + line.size, x0: r.x0, x1: r.x1 };
    }
    let next = page.layer.beside(line, x, down);
    while (!next) {
      index += down ? 1 : -1;
      const slot = previewEl.children[index];
      if (!slot) break;
      page = pages.get(slot);
      if (!page?.layer) break;
      next = page.layer.edge(x, !down);
    }
    if (next) return goTo(index, next, x, extending);
    // Nothing further: to the very start or end.
    const all = [...caret.page.layer.order];
    const last = down ? all.at(-1) : all[0];
    if (!last) return true;
    const kept = goal;
    const pos = down ? caret.line.x1 : caret.line.x0;
    const done = goTo(caret.index, caret.line, pos, extending);
    goal = kept;
    return done;
  }

  function toEdge(end, extending) {
    const caret = shownCaret ?? place(state().selection.main.head);
    if (!caret) return false;
    goal = null;
    const { page, line } = caret;
    // A line that has just grown ends where the new text does.
    if (end && page.draft?.line === line) {
      const last = page.draft.edits.at(-1);
      if (last.at.length > 1 && page.draft.parts.at(-1).x1 <= page.draft.parts.at(-1).x0) {
        const { main } = state().selection;
        const { to } = last.edit.now;
        select(extending ? main.anchor : to, to);
        return true;
      }
    }
    const done = goTo(caret.index, line, end ? Infinity : -Infinity, extending);
    goal = null;
    return done;
  }

  function byScreen(down, extending) {
    const rect = rectOf(shownCaret);
    if (!rect) return false;
    const by = scrollEl.clientHeight * 0.9 * (down ? 1 : -1);
    const before = scrollEl.scrollTop;
    scrollEl.scrollTop += by;
    const moved = scrollEl.scrollTop - before;
    const event = { clientX: rect.left, clientY: (rect.top + rect.bottom) / 2 + by - moved };
    const hit = textAt(event);
    if (!hit) return true;
    const { main } = state().selection;
    near = { index: hit.index, x: hit.x, y: hit.y };
    select(extending ? main.anchor : hit.pos, hit.pos, { exact: inSettings(hit.pos) });
    return true;
  }

  /** Text that's in settings has none of the rules that other text has. */
  function editSettings(e) {
    const { main } = state().selection;
    if (!inSettings(main.head) || chosenUnit()) return false;
    const { doc } = state();
    const step = { ArrowLeft: -1, ArrowRight: 1, Backspace: -1, Delete: 1 }[e.key];
    if (!step) return e.key === "Enter" || e.key === "Tab";
    const at = main.head + step;
    const from = Math.min(main.head, at);
    const isWord = (c) => c && !/[[\]"\n]/.test(c);
    const deletes = e.key === "Backspace" || e.key === "Delete";
    if (deletes && !main.empty) {
      view.dispatch({
        changes: { from: main.from, to: main.to },
        annotations: planned.of(true),
        userEvent: "delete",
      });
    } else if (!isWord(doc.sliceString(from, from + 1))) {
      return true;
    } else if (deletes) {
      view.dispatch({
        changes: { from, to: from + 1 },
        annotations: planned.of(true),
        userEvent: "delete.backward",
      });
    } else {
      select(e.shiftKey ? main.anchor : at, at, { exact: true });
    }
    return true;
  }

  /** Tab goes from cell to cell, and at the end of one Backspace stays in it. */
  function inCell(e) {
    const { main } = state().selection;
    const table = pathAt(visual().nodes, main.head)
      .map((node) => tableIn(node, main.head))
      .findLast(Boolean);
    if (!table) return false;
    const cells = cellsOf(table);
    const at = cells.findIndex((c) => c.f <= main.from && main.to <= c.t);
    if (e.key === "Tab") {
      const next = cells[at + (e.shiftKey ? -1 : 1)];
      if (next) select(next.f, next.t);
      return true;
    }
    if (!main.empty || at < 0) return false;
    return (
      (e.key === "Backspace" && main.head === cells[at].f) ||
      (e.key === "Delete" && main.head === cells[at].t)
    );
  }

  /** The table or grid that `pos` is in a cell of, if `node` is or has one. */
  function tableIn(node, pos) {
    if (node?.k !== "call" || node.f >= pos || pos >= node.t) return null;
    if (node.s === "table" || node.s === "grid") return node;
    for (const { c } of node.a ?? []) {
      const found = tableIn(c, pos);
      if (found) return found;
    }
    return null;
  }

  const cellsOf = (node) =>
    (node.a ?? []).flatMap(({ k, c }) =>
      k === "content" ? [{ f: c.b[0], t: c.b[1] }] : c?.k === "call" ? cellsOf(c) : [],
    );

  function onKeyDown(e) {
    if (!active || e.isComposing) return;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const isMoving = completionStatus(state()) !== "active";
    let done = false;
    if (plain && isMoving) {
      const { key, shiftKey } = e;
      if (key === "ArrowUp" || key === "ArrowDown")
        done = vertically(key === "ArrowDown", shiftKey);
      else if (key === "Home" || key === "End") done = toEdge(key === "End", shiftKey);
      else if (key === "PageUp" || key === "PageDown")
        done = byScreen(key === "PageDown", shiftKey);
      else if (key === "Enter" && chosenUnit()) done = openSource(chosenUnit());
      else done = editSettings(e) || inCell(e);
    } else if (isMoving && e.metaKey && /^Arrow(Left|Right)$/.test(e.key)) {
      done = toEdge(e.key === "ArrowRight", e.shiftKey);
    }
    done ||= runScopeHandlers(view, e, "editor");
    if (done) {
      e.preventDefault();
      // What the app does with a key, it does when nobody else has.
      e.stopPropagation();
    }
  }

  /** Opens the source of something, below it or at the pointer. */
  function openSource(unit, event = null) {
    const spot = place(unit.f, 1);
    let anchor = rectOf(spot);
    if (event) {
      anchor = { left: event.clientX, top: event.clientY - 12, bottom: event.clientY + 12 };
    } else if (spot) {
      const f = inLayer(spot.page, back(unit.f, 1), 1);
      const t = inLayer(spot.page, back(unit.t, -1), -1);
      const r = spot.page.layer.bounds(f, t);
      const slot = spot.page.slot.getBoundingClientRect();
      const s = slot.width / Number(spot.page.slot.dataset.vbWidth);
      if (r) {
        anchor = {
          left: slot.left + r.x0 * s,
          top: slot.top + r.y0 * s,
          bottom: slot.top + r.y1 * s,
        };
      }
    }
    if (!anchor) return false;
    source.open(unit, anchor);
    return true;
  }

  // -------------------------------------------------------------------------
  // Typing. The browser gives what is typed to an EditContext, input methods
  // and all, without a text field having to be laid out for it.

  // A phone's web view may be too old to have one. There's no typing on the page there.
  const context = globalThis.EditContext ? new EditContext() : new EventTarget();
  let line = { from: 0, text: "" };

  /** Tells the browser what's around the cursor. */
  function syncContext() {
    const { doc, selection } = state();
    const { main } = selection;
    const at = doc.lineAt(main.head);
    const text = at.length > 5000 ? "" : at.text;
    line = { from: at.length > 5000 ? main.head : at.from, text };
    if (context.text !== text) context.updateText(0, context.text.length, text);
    const clamp = (pos) => Math.min(Math.max(pos - line.from, 0), text.length);
    const [anchor, head] = [clamp(main.anchor), clamp(main.head)];
    if (context.selectionStart !== anchor || context.selectionEnd !== head)
      context.updateSelection(Math.min(anchor, head), Math.max(anchor, head));
  }

  function placeInput(caret) {
    const rect = rectOf(caret);
    if (!rect) return;
    const box = new DOMRect(rect.left, rect.top, 1, rect.bottom - rect.top);
    context.updateControlBounds(box);
    context.updateSelectionBounds(box);
  }

  context.addEventListener("characterboundsupdate", (e) => {
    const rect = rectOf(shownCaret);
    if (!rect) return;
    const box = new DOMRect(rect.left, rect.top, 1, rect.bottom - rect.top);
    context.updateCharacterBounds(
      e.rangeStart,
      Array.from({ length: e.rangeEnd - e.rangeStart }, () => box),
    );
  });

  context.addEventListener("textupdate", (e) => {
    const { main } = state().selection;
    const own = main.from >= line.from && main.to <= line.from + line.text.length;
    // What's selected may be more than the line the browser knows.
    let from = line.from + e.updateRangeStart;
    let to = line.from + e.updateRangeEnd;
    if (!own || (!main.empty && !isComposing)) [from, to] = [main.from, main.to];
    type(from, to, e.text);
  });

  let isComposing = false;
  context.addEventListener("compositionstart", () => (isComposing = true));
  context.addEventListener("compositionend", () => (isComposing = false));

  /** Puts text in as if it had been typed in the editor. */
  function type(from, to, text) {
    const { doc, selection } = state();
    if (inSettings(from) && !chosenUnit()) {
      view.dispatch({
        changes: { from, to, insert: text.replace(/[[\]#*_$\\"]/g, "\\$&") },
        selection: { anchor: from + text.length },
        annotations: planned.of(true),
        userEvent: "input.type",
      });
      return;
    }
    const apply = () => {
      const spec =
        from === selection.main.from && to === selection.main.to
          ? state().replaceSelection(text)
          : { changes: { from, to, insert: text }, selection: { anchor: from + text.length } };
      view.dispatch(state().update(spec, { userEvent: "input.type", scrollIntoView: false }));
    };
    if (from === to && !text) return;
    if (to > doc.length) return;
    const taken = state()
      .facet(EditorView.inputHandler)
      .some((handle) => handle(view, from, to, text, () => apply()));
    if (!taken) apply();
  }

  // -------------------------------------------------------------------------
  // The clipboard.

  // These events are sent to wherever the browser's own selection is, if anywhere.
  function onCopy(e) {
    if (!hasFocus() || e.defaultPrevented) return;
    const { main } = state().selection;
    if (main.empty) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", copied(state(), main.from, main.to));
    if (e.type === "cut") {
      view.dispatch({ ...state().replaceSelection(""), userEvent: "delete.cut" });
    }
  }

  function onPaste(e) {
    if (!hasFocus() || e.defaultPrevented) return;
    if (options.onPaste(e) || pasteInto(e, view)) return;
    const text = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    e.preventDefault();
    if (text) view.dispatch(state().replaceSelection(text), { userEvent: "input.paste" });
  }

  // -------------------------------------------------------------------------
  // On and off.

  const popup = completions(view);
  const source = sourcePopup({
    view,
    extensions: options.popupExtensions,
    done: () => focus(),
  });

  const hasFocus = () => active && document.activeElement === inputEl;

  function focus() {
    inputEl.focus({ preventScroll: true });
  }

  const pointed = (handle) => (e) => {
    pointing = true;
    try {
      handle(e);
    } finally {
      pointing = false;
    }
  };
  previewEl.addEventListener("pointerdown", pointed(onPointerDown));
  previewEl.addEventListener("pointermove", pointed(onPointerMove));
  previewEl.addEventListener("contextmenu", pointed(onContextMenu));
  previewEl.addEventListener("pointerup", onPointerUp);
  previewEl.addEventListener("pointercancel", onPointerUp);
  inputEl.addEventListener("keydown", onKeyDown);
  document.addEventListener("copy", onCopy);
  document.addEventListener("cut", onCopy);
  document.addEventListener("paste", onPaste);
  for (const type of ["focus", "blur"]) {
    inputEl.addEventListener(type, () => {
      if (!active) return;
      previewEl.classList.toggle("has-focus", hasFocus());
      if (hasFocus()) {
        blink.play();
        syncContext();
      } else blink.cancel();
      if (type === "blur") popup.close();
      if (ghostAt(state()) !== ghost || (!hasFocus() && ghost !== null)) options.compile();
    });
  }
  scrollEl.addEventListener("scroll", () => popup.close(), { passive: true });

  return {
    get active() {
      return active;
    },
    /** Whether the last click was for the text on the page. */
    get handled() {
      return handled;
    },
    /** Whether the engine has a letter that isn't in the text. */
    get hasGhost() {
      return ghost !== null;
    },
    hasFocus,
    focus,
    compile,
    show,
    load,
    edited,
    changed,
    start() {
      if (active) return;
      active = true;
      previewEl.classList.add("is-editable");
      inputEl.tabIndex = 0;
      inputEl.editContext = context;
      leaveUnseen();
      syncContext();
      options.compile();
    },
    stop() {
      if (!active) return;
      active = false;
      source.close();
      popup.close();
      caretEl.remove();
      for (const page of [...pages.values()]) page.remove();
      base = flight = near = null;
      previewEl.classList.remove("is-editable", "has-focus");
      blink.cancel();
      inputEl.tabIndex = -1;
      inputEl.editContext = null;
      if (ghost !== null) {
        ghost = null;
        options.compile();
      }
    },
    /** Completions have come or gone. */
    noted() {
      if (!active) return;
      const now = searchPanelOpen(state()) ? getSearchQuery(state()) : null;
      const isNew = now ? !found?.query.eq(now) : Boolean(found);
      if (base && (isNew || errors || diagnosticCount(state()))) drawSelection();
      popup.update(rectOf(shownCaret) ?? undefined);
    },
    /** Something may be over the cursor now. */
    uncover: () => hasFocus() && reveal(),
    /** Another file's text is in the editor. */
    reset() {
      base = flight = null;
      near = null;
      source.close();
      popup.close();
      caretEl.remove();
      for (const page of pages.values()) {
        page.restore();
        page.layer = null;
        page.draft = null;
        page.marks.replaceChildren();
      }
      if (active) syncContext();
    },
    /** A page's canvas can go: it's far from what's on screen. */
    release(slot) {
      if (caretEl.parentElement === slot) caretEl.remove();
      pages.get(slot)?.remove();
    },
    /** Whether the cursor is on a page that's here. */
    showsCursor: () => active && Boolean(place(state().selection.main.head)),
  };
}
