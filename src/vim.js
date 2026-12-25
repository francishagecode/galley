/**
 * Vim keys in the editor, for those who turn them on. They come from
 * @replit/codemirror-vim, which is only loaded then.
 */

import { ViewPlugin } from "@codemirror/view";

let loaded = null; // the package

/** Whether they can be used right away. */
export const vimLoaded = () => loaded !== null;

/**
 * Loads them. `commands` are what `:` can run besides Vim's own, as
 * `{ write: { short: "w", run } }`.
 */
export async function loadVim(commands) {
  if (loaded) return;
  const vim = await import("@replit/codemirror-vim");
  for (const [name, { short, run }] of Object.entries(commands)) {
    vim.Vim.defineEx(name, short, run);
  }
  loaded = vim;
}

// Vim has one list of places it jumped from, whichever file they're in, and
// takes them for places in the file that shows. So they go when a file does.
const forgetJumps = ViewPlugin.define((view) => {
  const { marks } = loaded.getCM(view);
  return {
    destroy() {
      for (const mark of Object.values(marks)) mark.offset = null;
    },
  };
});

/** The editor extension. It has to come before other keys. */
export const vimKeys = () => (loaded ? [loaded.vim({ status: true }), forgetJumps] : []);

// What Vim does with Ctrl held down. Outside insert mode these are its own
// even if a command has the same shortcut: Ctrl+D scrolls half a page there.
const NORMAL = new Set("abdefiortuvxy[");
const INSERT = new Set("[");

const stateOf = (view) => loaded?.getCM(view)?.state.vim;

/** Whether the editor has Vim's keys. */
export const hasVim = (view) => Boolean(stateOf(view));

/** Whether it has them, and isn't in insert mode, where typing writes. */
export const isCommanding = (view) => hasVim(view) && !stateOf(view).insertMode;

/** Has it write what's typed, where that's what comes next. */
export function startInserting(view) {
  if (isCommanding(view)) loaded.Vim.handleKey(loaded.getCM(view), "i", "mapping");
}

/** Whether a keydown event in the editor is for Vim rather than a command. */
export function isForVim(event, view) {
  const state = stateOf(view);
  if (!state || !view.hasFocus) return false;
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
  return (state.insertMode ? INSERT : NORMAL).has(event.key.toLowerCase());
}
