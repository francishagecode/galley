// Keeps copies of what isn't saved yet while it's written (see
// electron/unsaved.js), so that it's still there after a crash.

const PAUSE = 3000;

/**
 * `unsaved()` gives the files with changes, `{ path, text }`, with text as
 * CodeMirror has it, and `store` is where copies go.
 */
export function createKeeper({ unsaved, store }) {
  let kept = new Map(); // path → the text there's a copy of
  let timer = null;

  function look() {
    clearTimeout(timer);
    timer = null;
    const now = new Map(unsaved().map(({ path, text }) => [path, text]));
    const done = [...kept.keys()].filter((path) => !now.has(path));
    for (const path of done) kept.delete(path);
    if (done.length) store.drop(done).catch(warn);
    for (const [path, text] of now) {
      if (kept.get(path) === text) continue;
      kept.set(path, text);
      store.keep(path, text.toString()).catch((e) => {
        kept.delete(path);
        warn(e);
      });
    }
  }
  const warn = (e) => console.warn("keeping unsaved text:", e);

  return {
    /** Something was written or saved: see to the copies in a moment. */
    touch() {
      timer ??= setTimeout(look, PAUSE);
    },
    /** There are copies of `paths` from before. */
    adopt(paths) {
      for (const path of paths) kept.set(path, null);
      this.touch();
    },
    /** The changes were saved, or aren't wanted: no copy stays. */
    async forget() {
      clearTimeout(timer);
      timer = null;
      const paths = [...kept.keys()];
      kept = new Map();
      if (paths.length) await store.drop(paths).catch(warn);
    },
    /** Another project comes; copies there still are stay for the next time. */
    reset() {
      clearTimeout(timer);
      timer = null;
      kept = new Map();
    },
  };
}
