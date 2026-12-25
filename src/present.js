// Presenting: the document's pages one at a time, over the whole screen.

import { h } from "./dom.js";

const HIDE_AFTER = 2000; // ms without the mouse moving, until the pointer goes

/** How large a page of `width` × `height` shows on a screen, in CSS pixels. */
export function fitPage(page, screen) {
  const scale = Math.min(screen.width / page.width, screen.height / page.height);
  return { width: page.width * scale, height: page.height * scale };
}

/**
 * `pages()` lists the pages (`{ hash, width, height }`), and `imageUrl(hash,
 * width)` is the address of one's image at a width in device pixels. `where()` is
 * the document of the window to present in.
 */
export function createPresenter({ pages, imageUrl, where = () => document }) {
  let showing = null; // { dialog, stage, counter, index, close }

  function urlOf(index) {
    const page = pages()[index];
    if (!page) return null;
    const screen = { width: showing.stage.clientWidth, height: showing.stage.clientHeight };
    const size = fitPage(page, screen);
    return {
      ...size,
      url: imageUrl(page.hash, Math.round(size.width * showing.doc.defaultView.devicePixelRatio)),
    };
  }

  async function show(index) {
    const count = pages().length;
    if (!count) return close();
    const next = Math.max(0, Math.min(count - 1, index));
    showing.index = next;
    showing.counter.textContent = `${next + 1} / ${count}`;
    const { url, width, height } = urlOf(next);
    const { stage } = showing;
    const now = stage.querySelector("img");
    if (now?.src === url) return;
    const img = showing.doc.createElement("img");
    Object.assign(img, { alt: `Page ${next + 1}`, draggable: false, src: url });
    img.style.width = `${width}px`;
    img.style.height = `${height}px`;
    // Only swapped once it's decoded, so there's no blank in between.
    await img.decode().catch(() => {});
    if (showing?.stage !== stage || showing.index !== next) return;
    stage.querySelector("img")?.remove();
    stage.prepend(img);
    // The pages next to it, to have them ready.
    for (const near of [next + 1, next - 1]) {
      const other = urlOf(near);
      if (other) new Image().src = other.url;
    }
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const { index } = showing;
    const to = {
      ArrowRight: index + 1,
      ArrowDown: index + 1,
      PageDown: index + 1,
      Enter: index + 1,
      " ": e.shiftKey ? index - 1 : index + 1,
      ArrowLeft: index - 1,
      ArrowUp: index - 1,
      PageUp: index - 1,
      Backspace: index - 1,
      Home: 0,
      End: Infinity,
    }[e.key];
    if (to !== undefined) {
      showing.stage.classList.remove("is-black");
      show(to);
    } else if (e.key === "b" || e.key === ".") showing.stage.classList.toggle("is-black");
    else if (e.key === "Escape" || e.key === "F5") close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function close() {
    if (!showing) return;
    const { doc, dialog, index, done, observer, timer } = showing;
    showing = null;
    clearTimeout(timer);
    observer.disconnect();
    if (doc.fullscreenElement) doc.exitFullscreen().catch(() => {});
    dialog.close();
    dialog.remove();
    done(index);
  }

  /** Presents from page `index`; resolves to the last one shown when it's over. */
  function start(index = 0) {
    if (showing) return Promise.resolve(index);
    const doc = where();
    const counter = h("div", { class: "presenter-count" });
    const stage = h("div", { class: "presenter", tabIndex: -1 }, counter);
    const dialog = h("dialog", { class: "presenter-dialog", "aria-label": "Presentation" }, stage);
    const awake = () => {
      clearTimeout(showing?.timer);
      stage.classList.remove("is-idle");
      if (showing) showing.timer = setTimeout(() => stage.classList.add("is-idle"), HIDE_AFTER);
    };
    return new Promise((done) => {
      const observer = new doc.defaultView.ResizeObserver(() => showing && show(showing.index));
      showing = { doc, dialog, stage, counter, index, done, observer, timer: null };
      dialog.addEventListener("keydown", onKey);
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        close();
      });
      stage.addEventListener("click", () => show(showing.index + 1));
      stage.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        show(showing.index - 1);
      });
      stage.addEventListener("pointermove", awake);
      // Escape leaves the full screen before it gets here.
      stage.addEventListener("fullscreenchange", () => {
        if (!doc.fullscreenElement) close();
      });
      doc.body.append(dialog);
      dialog.showModal();
      stage.focus();
      observer.observe(stage); // which shows the first page, and again once it's larger
      awake();
      stage.requestFullscreen().catch((e) => console.warn("no full screen:", e.message));
    });
  }

  return {
    start,
    /** Stops it, as its window is about to go. */
    end: close,
    /** The document was compiled again. */
    refresh: () => showing && show(showing.index),
  };
}
