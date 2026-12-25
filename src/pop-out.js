/**
 * The preview in a window of its own, for a second screen. Its pane moves there
 * and back as it is, with its elements and their listeners, so there's just the
 * one preview, and nothing else has to know where it is. (The main process makes
 * the window; see `openPreviewWindow` in electron/main.js.)
 *
 * `moving()` is called before the pane goes to either window and gives back what
 * to do once it's there, `(isOut)`; `onKey` and `onClick` get what's pressed and
 * clicked in the window, as they do for the main one.
 */
export function createPopOut({ pane, moving, onKey, onClick }) {
  const home = pane.parentElement;
  let win = null;

  // The theme and the fonts are classes and variables of these two.
  const styled = [document.documentElement, document.body];
  const copyLook = () => {
    const [root, body] = styled;
    win.document.documentElement.style.cssText = root.style.cssText;
    win.document.body.className = `${body.className} is-preview-window`;
    win.document.body.style.cssText = body.style.cssText;
  };
  const look = new MutationObserver(copyLook);

  /** Has the app's styles in the window. */
  function copyStyles() {
    const sheets = document.querySelectorAll('link[rel="stylesheet"], style');
    return Promise.all(
      [...sheets].map((sheet) => {
        const copy = win.document.importNode(sheet, true);
        const loaded =
          copy.localName === "link" &&
          new Promise((done) => (copy.onload = copy.onerror = () => done()));
        if (copy.localName === "link") copy.href = sheet.href; // from wherever this page is
        win.document.head.append(copy);
        return loaded;
      }),
    );
  }

  function move(to, isOut) {
    const moved = moving();
    to.append(pane);
    moved(isOut);
  }

  function back() {
    if (!win) return;
    look.disconnect();
    const inWindow = home.ownerDocument !== pane.ownerDocument;
    win = null;
    if (inWindow) move(home, false);
  }

  /** Moves the preview to its window, which is opened; false if that didn't work. */
  async function open() {
    if (win) return true;
    win = window.open("about:blank", "galley-preview");
    if (!win) return false;
    const opened = win;
    opened.document.documentElement.lang = document.documentElement.lang;
    copyLook();
    for (const el of styled) look.observe(el, { attributeFilter: ["class", "style"] });
    // It's put back before the window and all that's in it goes.
    opened.addEventListener("pagehide", back);
    opened.addEventListener("keydown", onKey, true);
    opened.document.addEventListener("click", onClick);
    await copyStyles();
    if (win !== opened) return false; // closed already
    move(opened.document.body, true);
    return true;
  }

  return {
    open,
    close() {
      const opened = win;
      back();
      opened?.close();
    },
    /** Whether the preview is in its own window, or about to be. */
    get isOut() {
      return win !== null;
    },
    setTitle(title) {
      if (win) win.document.title = title;
    },
  };
}
