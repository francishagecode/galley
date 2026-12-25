// What floats over the pages: completions for what is being typed, and a small
// editor for the source of what can't be typed into on the page, like a formula.
import {
  acceptCompletion,
  closeCompletion,
  currentCompletions,
  selectedCompletionIndex,
  setSelectedCompletion,
} from "@codemirror/autocomplete";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { planned } from "../visual/state.js";

const MOST = 40;

/** Puts `el` under `at` ({ left, top, bottom }), or above when there's no room. */
function put(el, at) {
  document.body.append(el);
  const { offsetWidth: w, offsetHeight: h } = el;
  const below = at.bottom + 8 + h < innerHeight;
  el.style.left = `${Math.max(8, Math.min(at.left, innerWidth - w - 8))}px`;
  el.style.top = `${below ? at.bottom + 8 : Math.max(8, at.top - h - 8)}px`;
}

/** The list of completions, which the editor's state has, beside the cursor. */
export function completions(view) {
  const el = document.createElement("div");
  el.className = "page-completions";
  el.setAttribute("role", "listbox");
  let shown = null;
  let anchor = null;

  el.addEventListener("pointerdown", (e) => {
    e.preventDefault(); // the page keeps the keyboard
    const item = e.target.closest("[data-index]");
    if (!item) return;
    view.dispatch({ effects: setSelectedCompletion(+item.dataset.index) });
    acceptCompletion(view);
  });

  return {
    /** Shows what there is, with `rect` where the cursor is now. */
    update(rect = anchor) {
      anchor = rect;
      const list = currentCompletions(view.state);
      if (!list.length || !rect) {
        el.remove();
        shown = null;
        return;
      }
      const chosen = selectedCompletionIndex(view.state) ?? 0;
      const first = Math.max(0, Math.min(chosen - MOST / 2, list.length - MOST));
      const some = list.slice(first, first + MOST);
      if (shown !== list || el.dataset.first !== String(first)) {
        el.dataset.first = first;
        el.replaceChildren(
          ...some.map(({ label, displayLabel, detail }, i) => {
            const item = document.createElement("div");
            item.dataset.index = first + i;
            item.setAttribute("role", "option");
            item.textContent = displayLabel ?? label;
            if (detail) {
              const more = item.appendChild(document.createElement("span"));
              more.textContent = detail;
            }
            return item;
          }),
        );
        shown = list;
      }
      for (const item of el.children)
        item.classList.toggle("is-chosen", +item.dataset.index === chosen);
      put(el, rect);
      el.querySelector(".is-chosen")?.scrollIntoView({ block: "nearest" });
    },
    close() {
      if (!shown) return;
      closeCompletion(view);
      el.remove();
      shown = null;
    },
  };
}

/** Edits the source of one thing on the page, which follows along. */
export function sourcePopup({ view, extensions, done }) {
  const el = document.createElement("div");
  el.className = "page-source";
  let editor = null;
  let from = 0;
  let to = 0;

  const outside = (e) => {
    if (!el.contains(e.target) && !e.target.closest?.(".cm-tooltip")) close(false);
  };

  function close(back = true) {
    if (!editor) return;
    editor.destroy();
    editor = null;
    el.remove();
    window.removeEventListener("pointerdown", outside, true);
    if (!back) return;
    view.dispatch({ selection: { anchor: Math.min(to, view.state.doc.length) } });
    done();
  }

  const leave = () => {
    close();
    return true;
  };

  function edited(update) {
    if (!update.docChanged) return;
    const text = update.state.doc.toString();
    const changes = [];
    update.changes.iterChanges((f, t, _f, _t, insert) => {
      changes.push({ from: from + f, to: from + t, insert });
    });
    to = from + text.length;
    view.dispatch({
      changes,
      selection: { anchor: from, head: to },
      annotations: planned.of(true),
      userEvent: "input",
    });
  }

  return {
    open(unit, anchor) {
      close(false);
      from = unit.f;
      to = unit.t;
      const text = view.state.sliceDoc(from, to);
      const isLine = !text.includes("\n");
      const math = unit.kind === "math" ? /^\$\s*([^]*?)\s*\$$/.exec(text) : null;
      const at = math ? text.lastIndexOf("$") - /\s*\$$/.exec(text)[0].length + 1 : text.length;
      editor = new EditorView({
        parent: el,
        state: EditorState.create({
          doc: text,
          selection: { anchor: at },
          extensions: [
            Prec.highest(
              keymap.of([
                { key: "Escape", run: leave },
                { key: "Mod-Enter", run: leave },
                ...(isLine ? [{ key: "Enter", run: leave }] : []),
              ]),
            ),
            extensions,
            EditorView.lineWrapping,
            EditorView.updateListener.of(edited),
          ],
        }),
      });
      put(el, anchor);
      editor.focus();
      window.addEventListener("pointerdown", outside, true);
    },
    close: () => close(false),
    get isOpen() {
      return Boolean(editor);
    },
  };
}
