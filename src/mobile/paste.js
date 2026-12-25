// What's pasted made to fit: Markdown becomes Typst, and an address pasted over a
// few words makes them a link.
import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { Prec } from "@codemirror/state";
import { fromMarkdown, looksLikeMarkdown } from "../markdown.js";
import { contextAt } from "./context.js";
import { toast } from "./sheet.js";

const URL = /^https?:\/\/\S+$/;

/** What to put in for `text`: `{ insert, note }`, or null to leave it as it is. */
export function pasted(state, text) {
  if (contextAt(state).mode !== "prose") return null;
  const { from, to, empty } = state.selection.main;
  const url = text.trim();
  if (!empty && URL.test(url)) {
    const label = state.sliceDoc(from, to);
    if (label.includes("\n") || URL.test(label)) return null;
    return { insert: `#link("${url.replace(/["\\]/g, "\\$&")}")[${label}]` };
  }
  if (!looksLikeMarkdown(text)) return null;
  return { insert: fromMarkdown(text), note: "Pasted as Typst" };
}

export function pasteExtension() {
  function put(view, text) {
    const better = pasted(view.state, text);
    if (!better) return false;
    const { from, to } = view.state.selection.main;
    const replace = (insert, start, end) =>
      view.dispatch({
        changes: { from: start, to: end, insert },
        selection: { anchor: start + insert.length },
        scrollIntoView: true,
        annotations: isolateHistory.of("full"),
        userEvent: "input.paste",
      });
    replace(better.insert, from, to);
    if (better.note) {
      const after = from + better.insert.length;
      toast(better.note, {
        label: "Keep it as it was",
        run() {
          // Only while it's still there.
          if (view.state.sliceDoc(from, after) === better.insert) replace(text, from, after);
        },
      });
    }
    return true;
  }
  return Prec.high([
    EditorView.domEventHandlers({
      paste(e, view) {
        const text = e.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
        if (!text || !put(view, text)) return false;
        e.preventDefault();
        return true;
      },
    }),
    // The keyboard's own clipboard doesn't paste: it types it all at once.
    EditorView.inputHandler.of((view, _from, _to, text) => text.length > 6 && put(view, text)),
  ]);
}
