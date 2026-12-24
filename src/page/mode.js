// The editor's side of the page editor: its text, with the visual editor's rules
// for changing it, and nothing of its own to look at.
import { panels } from "@codemirror/view";
import { EditorView } from "@codemirror/view";
import { visualEditing } from "../visual/index.js";
import { layoutMaker } from "../visual/state.js";
import { pageLayout } from "./plan.js";

/**
 * `host` is as for the visual editor, with
 *   edited(update)   the text is about to be compiled with a change in it
 *   noted()          something else about the state changed: completions
 *   panels           where the find panel goes
 */
export function pageMode(host) {
  return [
    layoutMaker.of(pageLayout),
    visualEditing(host),
    panels({ topContainer: host.panels }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) host.edited(update);
      else if (!update.selectionSet) host.noted();
    }),
  ];
}
