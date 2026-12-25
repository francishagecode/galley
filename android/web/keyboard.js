// Android's keyboard doesn't always come when it's asked for. As a window opens, the
// system puts away the keyboard of the one before; when that takes a while, it drops
// what the app asked in the meantime.
const WRITABLE = "input, textarea, [contenteditable=true]";
const WAIT = 1200;
const TRIES = 3; // with a real keyboard attached, this one may never come

/** `keyboard(show)`: brings it up, asking again if it doesn't come, or puts it away. */
export function createKeyboard({ call, listen }) {
  let open = false;
  let later = null;
  listen("keyboard", (event) => {
    open = event.open;
    clearTimeout(later); // put away now is by whoever writes, so it stays away
  });

  function ask(tries) {
    call("app.keyboard", { show: true });
    if (open || tries === 1) return;
    later = setTimeout(() => {
      // Not for nothing: the cursor may be gone by now.
      if (document.activeElement?.matches(WRITABLE)) ask(tries - 1);
    }, WAIT);
  }

  return (show) => {
    clearTimeout(later);
    if (show) ask(TRIES);
    else call("app.keyboard", { show: false });
  };
}
