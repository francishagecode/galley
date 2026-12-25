// Checking spelling as you write. Only prose is looked at: code, math, raw text,
// links and the like would be nothing but mistakes. Chromium knows the words (see
// electron/dictionaries.js), and only the lines on screen are looked up.

import { StateEffect } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";

const WORD = /\p{L}[\p{L}\p{M}]*(?:['’]\p{L}[\p{L}\p{M}]*)*/gu;
const PROSE = /^(?:heading|strong|emph)(?:_(?:strong|emph))*$/;

// Abbreviations and names like LaTeX aren't in any dictionary.
const isName = (word) => /\p{Lu}/u.test(word.slice(1));

/** Whether a letter or digit follows `text` at `at`, or comes before it, past any markup in a word. */
function goesOn(text, at, step) {
  const rest = step > 0 ? text.slice(at, at + 4) : text.slice(Math.max(0, at - 4), at);
  const next = step > 0 ? /^(?:[*_]|-\?)*[\p{L}\p{N}]/u : /[\p{L}\p{N}](?:[*_]|-\?)*$/u;
  return next.test(rest);
}

/** The parts of the text between `from` and `to` that are prose, each `[from, to]`. */
export function proseParts(state, from, to, tree = syntaxTree(state)) {
  const end = Math.min(to, tree.length); // what's after isn't parsed yet
  const parts = [];
  const add = (start, stop) => void (stop > start && parts.push([start, stop]));
  let at = from;
  tree.iterate({
    from,
    to: end,
    enter(node) {
      if (node.type.isTop || PROSE.test(node.name)) return;
      add(at, Math.min(node.from, end));
      at = Math.max(at, node.to);
    },
  });
  add(at, end);
  return parts;
}

/** The words to look up between `from` and `to`, each `{ word, from, to }`. */
export function proseWords(state, from, to, tree = syntaxTree(state)) {
  const words = [];
  for (const [start, stop] of proseParts(state, from, to, tree)) {
    const text = state.sliceDoc(start, stop);
    for (const match of text.matchAll(WORD)) {
      const at = start + match.index;
      const word = match[0];
      if (word.length < 2 || isName(word)) continue;
      const around = state.sliceDoc(Math.max(0, at - 4), at + word.length + 4);
      const before = Math.min(4, at);
      // Part of a longer one, that markup or a number splits up.
      if (goesOn(around, before, -1) || goesOn(around, before + word.length, 1)) continue;
      words.push({ word: word.replaceAll("’", "'"), from: at, to: at + word.length });
    }
  }
  return words;
}

const recheck = StateEffect.define();

// When to look again after a change of dictionary, in ms: Chromium says it's there a
// moment before the page has it, and until then the words are checked with the last.
const SETTLING = [100, 500, 2000];

const wrong = Decoration.mark({ class: "cm-misspelled" });

/**
 * Checks spelling with `misspelled(words)`, which gives back the wrong ones.
 * `onMenu(event, view, { word, from, to })` is called for a right click on one.
 */
export function createSpelling({ misspelled, onMenu }) {
  let on = false;
  let own = new Set(); // the user's words, in lower case
  const known = new Map(); // word -> whether it's wrong
  let settling = []; // timers

  /** Those of `words` (from proseWords) that are misspelled. */
  function check(words) {
    const unknown = [...new Set(words.map((it) => it.word).filter((word) => !known.has(word)))];
    if (unknown.length) {
      const bad = new Set(misspelled(unknown));
      for (const word of unknown) known.set(word, bad.has(word));
    }
    return words.filter(({ word }) => known.get(word) && !own.has(word.toLowerCase()));
  }

  const marks = ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.writing = null; // where, while the word there isn't finished
        this.mark(view);
      }

      update(update) {
        const { head } = update.state.selection.main;
        const finished = this.writing !== null && update.selectionSet && !update.docChanged;
        if (update.docChanged) this.writing = head;
        else if (finished) this.writing = null;
        if (
          finished ||
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.transactions.some((tr) => tr.effects.some((effect) => effect.is(recheck)))
        ) {
          this.mark(update.view);
        }
      }

      mark(view) {
        const found = !on
          ? []
          : check(view.visibleRanges.flatMap(({ from, to }) => proseWords(view.state, from, to)));
        this.wrong = found.filter(({ to }) => to !== this.writing);
        this.decorations = Decoration.set(this.wrong.map(({ from, to }) => wrong.range(from, to)));
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      eventHandlers: {
        contextmenu(event, view) {
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          const word = this.wrong.find(({ from, to }) => pos !== null && from <= pos && pos <= to);
          if (!word) return false;
          onMenu(event, view, word);
          return true;
        },
      },
    },
  );

  return {
    /** For an editor of Typst; others hold no prose. */
    extension: marks,

    /** Starts or stops checking, or does it over with another dictionary. */
    turn(view, next) {
      on = next;
      const look = () => {
        known.clear();
        view.dispatch({ effects: recheck.of(null) });
      };
      look();
      settling.forEach(clearTimeout);
      settling = on ? SETTLING.map((ms) => setTimeout(look, ms)) : [];
    },

    /** Takes these words as right, whatever the dictionary says. */
    setWords(view, words) {
      const next = new Set(words.map((word) => word.toLowerCase()));
      if (next.size === own.size && next.isSubsetOf(own)) return;
      own = next;
      view.dispatch({ effects: recheck.of(null) });
    },

    /** The first misspelled word that ends after `pos`, or null. */
    next(state, pos) {
      const tree = ensureSyntaxTree(state, state.doc.length, 1000) ?? syntaxTree(state);
      const start = state.doc.lineAt(pos).from;
      return (
        check(proseWords(state, start, state.doc.length, tree)).find(({ to }) => to > pos) ?? null
      );
    },
  };
}

/** The words in a list the user typed. */
export const wordList = (text) => text.match(/[^\s,;]+/g) ?? [];

/** What spelling looks like in the editor. */
export const spellingTheme = EditorView.baseTheme({
  ".cm-misspelled": {
    textDecoration: "underline dotted var(--accent) 2px",
    textUnderlineOffset: "4px",
    textDecorationSkipInk: "none",
  },
});
