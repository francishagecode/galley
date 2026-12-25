// What can be undone outlives the app. Android closes it in the background to make
// room for others, which is no reason to lose the paragraph that just went by mistake.
import { historyField } from "@codemirror/commands";

const KEY = "galley.undo.v1";
const FILES = 6; // the last ones written in
const LARGEST = 200_000; // characters of history for each

/** Tells texts apart. */
function sumOf(text) {
  let sum = 0;
  for (let i = 0; i < text.length; i++) sum = (Math.imul(sum, 31) + text.charCodeAt(i)) | 0;
  return `${text.length}:${sum}`;
}

/** The history in `state` for JSON, without what's too long ago; null if there's none. */
function historyIn(state) {
  const { history } = state.toJSON({ history: historyField });
  while (JSON.stringify(history).length > LARGEST) {
    if (!history.done.length) return null;
    history.done = history.done.slice(Math.ceil(history.done.length / 2));
  }
  return history.done.length || history.undone.length ? history : null;
}

export function createUndo() {
  let kept = []; // `{ path, of, history }`, the last first
  try {
    kept = JSON.parse(localStorage.getItem(KEY)) ?? [];
  } catch {}

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(kept));
    } catch {
      localStorage.removeItem(KEY); // there's no room
    }
  }

  return {
    /** Keeps the history of files: `[path, state]`, where the text is saved. */
    keep(states) {
      for (const [path, state] of states) {
        const history = historyIn(state);
        if (!history) continue; // there may be one from before, that wasn't used
        const entry = { path, of: sumOf(state.doc.toString()), history };
        kept = [entry, ...kept.filter((other) => other.path !== path)].slice(0, FILES);
      }
      save();
    },
    /** The history that goes with `text`, if it's still what the file has. */
    of(path, text) {
      const entry = kept.find((other) => other.path === path);
      return entry && entry.of === sumOf(text) ? entry.history : null;
    },
    /** A folder goes by another name now. */
    moved(from, to) {
      for (const entry of kept) {
        if (entry.path.startsWith(`${from}/`)) entry.path = to + entry.path.slice(from.length);
      }
      save();
    },
    forget(folder) {
      kept = kept.filter(({ path }) => !path.startsWith(`${folder}/`));
      save();
    },
  };
}
