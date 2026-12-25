// Keeps copies of what isn't saved yet while it's written (see
// electron/unsaved.js), so that it's still there after a crash.

const PAUSE = 3000;

/**
 * `unsaved()` gives the files with changes, `{ path, text, crlf }`, with text as
 * CodeMirror has it, and `store` is where copies go.
 */
export function createKeeper({ unsaved, store }) {
  let kept = new Map(); // path → the text there's a copy of
  let timer = null;

  const warn = (e) => console.warn("keeping unsaved text:", e);

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  /** Lets go of the copies of what's saved by now. */
  function settle(files = unsaved()) {
    const now = new Set(files.map(({ path }) => path));
    const done = [...kept.keys()].filter((path) => !now.has(path));
    for (const path of done) kept.delete(path);
    if (done.length) store.drop(done).catch(warn);
  }

  /** Sees to the copies; resolves to whether there's one of all that isn't saved. */
  async function look() {
    stop();
    const files = unsaved();
    settle(files);
    const writing = files
      .filter(({ path, text }) => kept.get(path) !== text)
      .map(async ({ path, text, crlf }) => {
        kept.set(path, text);
        try {
          await store.keep(path, text.toString(), crlf);
          return true;
        } catch (e) {
          if (kept.get(path) === text) kept.set(path, null); // an older one may be there
          warn(e);
          return false;
        }
      });
    return (await Promise.all(writing)).every(Boolean);
  }

  const keeper = {
    look,
    /** Something was written: see to its copy in a moment. */
    touch() {
      timer ??= setTimeout(look, PAUSE);
    },
    /** Something was saved. A crash now mustn't leave a copy that's older. */
    saved() {
      settle();
      keeper.touch(); // more may have been written meanwhile
    },
    /** The changes were saved, or aren't wanted: no copy stays. */
    async forget() {
      stop();
      const paths = [...kept.keys()];
      kept = new Map();
      if (paths.length) await store.drop(paths).catch(warn);
    },
    /** Another project comes; copies there still are stay for the next time. */
    reset() {
      stop();
      kept = new Map();
    },
  };
  return keeper;
}
