// Android's keyboard doesn't always come when it's asked for. As a window opens, the
// system puts away the keyboard of the one before; when that takes a while, it drops
// what the app asked in the meantime.
const WRITABLE = "input, textarea, [contenteditable=true]";
const WAIT = 1200;
const TRIES = 3; // with a real keyboard attached, this one may never come

/**
 * `keyboard(show)` brings it up, asking again if it doesn't come, or puts it away.
 * `isComing()` is whether it was asked for and may still come: news of one that
 * closed is of the one before, then, and not of someone putting it away.
 */
export function createKeyboard({ call, listen }) {
  let open = false;
  let later = null; // while it's coming
  const settle = () => (later = clearTimeout(later) ?? null);
  listen("keyboard", (event) => {
    open = event.open;
    if (open) settle();
  });

  function ask(tries) {
    call("app.keyboard", { show: true });
    later = setTimeout(() => {
      settle();
      // Not for nothing: the cursor may be gone by now.
      const writing = document.activeElement?.matches(WRITABLE);
      if (!open && writing && tries > 1) ask(tries - 1);
    }, WAIT);
  }

  return {
    isComing: () => later !== null,
    keyboard(show) {
      settle();
      if (show) ask(TRIES);
      else call("app.keyboard", { show: false });
    },
  };
}
