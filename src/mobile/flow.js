// Reading that fits: a page of paper on a phone makes for small text. The document
// can be laid out again for the screen instead. The engine does that (its fit.rs);
// here is when, how wide, and how the reader keeps their place.
import { invoke } from "../platform.js";

const MARGIN = 22; // px beside the text
const LINE = 36; // how wide the text gets at most, in its own size
export const SIZES = [12, 32]; // px

export function createFlow({ workspace, scroller, preview, canShow, onChange }) {
  const { settings } = workspace;
  let upright = false; // whether it's pages of text: not slides, nor a drawing
  let aside = false; // until another view is chosen
  let asked = null; // how wide the pages being made are to be, in px
  let width = null; // how wide those here are, or null when they're the paper's
  let place = null; // what was being read, to go back to in the new pages
  let last = null; // the place gone back to, and where that was
  let turning = null;

  const room = () =>
    Math.min(scroller.clientWidth, settings.readingSize * LINE + 2 * MARGIN) || null;
  const wanted = () => settings.readingFits && upright && !aside && canShow();

  /** The first text there is on screen: where it's from, and where it's at. */
  async function firstText() {
    const box = scroller.getBoundingClientRect();
    const slots = [...preview.children];
    const points = [];
    for (let down = 0.05; down < 0.9; down += 0.03) {
      const y = box.top + box.height * down;
      const index = slots.findIndex((slot) => slot.getBoundingClientRect().bottom > y);
      const page = slots[index]?.getBoundingClientRect();
      if (!page || page.top > y) continue;
      const { vbWidth, vbHeight } = slots[index].dataset;
      const atY = (y - page.top) / page.height;
      for (const across of [0.2, 0.35, 0.55]) {
        const atX = (box.left + box.width * across - page.left) / page.width;
        points.push({ index, x: atX * vbWidth, y: atY * vbHeight, top: y, at: (index + atY) / slots.length }); // prettier-ignore
      }
    }
    for (const { index, x, y, top, at } of points) {
      const found = await invoke("jump_from_click", { pageIndex: index, x, y }).catch(() => null);
      if (found?.offset_utf16 == null) continue;
      return { path: found.path, offset: found.offset_utf16, top: top - box.top, at };
    }
    return null;
  }

  async function backTo({ path, offset, top, at }) {
    const found = await invoke("jump_from_cursor", { path, offsetUtf16: offset }).catch(() => []);
    const slots = [...preview.children];
    // It may be in more than one place, as a heading is in the table of contents.
    const share = (p) => (p.page + p.y / slots[p.page].dataset.vbHeight) / slots.length;
    const near = found
      .filter((p) => slots[p.page])
      .sort((a, b) => Math.abs(share(a) - at) - Math.abs(share(b) - at))[0];
    if (!near) {
      scroller.scrollTop = at * scroller.scrollHeight;
      return;
    }
    const page = slots[near.page].getBoundingClientRect();
    const y =
      page.top + ((near.y - near.size / 2) / slots[near.page].dataset.vbHeight) * page.height;
    scroller.scrollTop += y - scroller.getBoundingClientRect().top - top;
  }

  /** What's on screen has its images. */
  async function drawn() {
    const box = scroller.getBoundingClientRect();
    const isDrawn = (slot) => {
      const page = slot.getBoundingClientRect();
      if (page.bottom < box.top || page.top > box.bottom) return true;
      return slot.dataset.shown?.includes(slot.dataset.hash);
    };
    for (const end = performance.now() + 900; performance.now() < end; ) {
      await new Promise(requestAnimationFrame);
      if ([...preview.children].every(isDrawn)) return;
    }
  }

  function show() {
    clearTimeout(turning);
    turning = null;
    scroller.classList.remove("is-turning");
  }

  /** Has the pages made again for what's wanted now. */
  async function turn() {
    // The same as before while nobody scrolled, so that it doesn't wander off.
    if (last && Math.abs(last.scrollTop - scroller.scrollTop) < 2) place = last.place;
    place ??= await firstText();
    scroller.classList.add("is-turning");
    clearTimeout(turning);
    turning = setTimeout(show, 4000); // should they not come
    return workspace.compileNow();
  }

  return {
    firstText,
    get width() {
      return width;
    },
    /** Whether there's a choice. */
    get offered() {
      return upright;
    },
    get wanted() {
      return wanted();
    },
    turn,

    /** What the engine is asked for. */
    request() {
      asked = wanted() ? room() : null;
      return asked && { width: asked, margin: MARGIN, text: settings.readingSize };
    },
    /** New pages are about to be shown. */
    coming({ pages, fitted }) {
      width = fitted ? asked : null;
      if (!fitted && pages.length) {
        const [{ width_pt, height_pt }] = pages;
        upright = height_pt > width_pt && width_pt > 300;
      }
      scroller.classList.toggle("flows", fitted);
      onChange();
    },
    /** They're there. */
    async came() {
      if (asked === null && wanted()) {
        // The first pages of a project are the paper's, which tell if it's one for this.
        workspace.compileNow();
        if (!place) workspace.syncPreviewToCursor();
        return;
      }
      if (place) {
        const back = place;
        place = null;
        await backTo(back);
        last = { place: back, scrollTop: scroller.scrollTop };
      }
      if (turning === null) return;
      await drawn();
      show();
    },
    /** The screen was turned, or the window is another size. */
    resized() {
      if (width && wanted() && room() && room() !== width) turn();
    },
    /** For what can only be shown on the paper's pages. */
    async setAside(on) {
      if (aside === on) return;
      aside = on;
      if (!on || !width) return;
      await turn();
      await new Promise(requestAnimationFrame);
    },
    /** Another project. */
    reset() {
      upright = aside = false;
      place = last = null;
    },
  };
}
