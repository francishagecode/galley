// The engine's knowledge of the text, in the editor: what could be written at
// the cursor, what the thing under the pointer is, and where it's defined.
//
// All of it needs the engine to have the text as it is now, so requests wait
// for the compile that's under way. In a long document that can take a moment;
// completions fall back on a built-in list rather than keep anyone waiting.

import { hoverTooltip, repositionTooltips } from "@codemirror/view";
import { completionPlace, engineCompletions, knownCompletions } from "./typst-complete.js";
import { h } from "./dom.js";
import { signatureHints } from "./signature.js";

/** How long to wait for the engine when there's a built-in list to offer. */
const PATIENCE = 250;

/** The image that's named where the pointer is. */
function pictureTip({ from, to, url, name }) {
  const create = (view) => {
    const reposition = () => repositionTooltips(view);
    const image = h("img", { src: url, alt: "", on: { load: reposition, error: reposition } });
    return { dom: h("div", { class: "cm-info is-picture" }, image, name) };
  };
  return { pos: from, end: to, above: true, create };
}

/**
 * `invoke` calls the engine; `caughtUp(ms)` resolves to whether it has the
 * editor's text, waiting up to that long; `path()` is the file in the editor
 * (null for the untitled document), and `hovers()` whether to say what's
 * under the pointer, and `hints()` what a function takes while it's written.
 * `picture(state, pos)` is what the text there shows, if that's an image: `{ from, to,
 * url, name }`.
 */
export function createLanguage({ invoke, caughtUp, path, hovers, hints, picture }) {
  /** The engine's answer about `offset`; undefined if it doesn't have the text in time. */
  async function ask(command, offset, args = {}, patience = 5000) {
    const file = path();
    if (!(await caughtUp(patience)) || file !== path()) return undefined;
    try {
      return await invoke(command, { path: file, offsetUtf16: offset, ...args });
    } catch {
      return null; // nothing is known about it, which is no reason for a fuss
    }
  }

  /** A CodeMirror completion source. */
  async function complete(context) {
    const { state, pos, explicit } = context;
    const place = completionPlace(state, pos, explicit);
    if (!place) return null;
    // Text in quotes is mostly just text; only paths and names are completed.
    if (place.kind === "string" && !explicit && /\s/.test(state.sliceDoc(place.from, pos))) {
      return null;
    }
    const known = knownCompletions(place);
    const asked = ask("complete", pos, { explicit }).then(
      (found) =>
        found && engineCompletions(found, { ...place, typed: state.sliceDoc(place.from, pos) }),
    );
    const late = known && !explicit && new Promise((r) => setTimeout(r, PATIENCE, known));
    const found = await (late ? Promise.race([asked, late]) : asked);
    return context.aborted ? null : (found ?? known);
  }

  const hover = hoverTooltip(
    async (view, pos) => {
      if (!hovers()) return null;
      const shown = picture(view.state, pos);
      if (shown) return pictureTip(shown);
      const found = await ask("hover", pos, {}, 1000);
      if (!found || found.to > view.state.doc.length) return null;
      return {
        pos: found.from,
        end: found.to,
        above: true,
        create: () => ({
          dom: h("div", { class: `cm-info${found.code ? " is-code" : ""}` }, found.text),
        }),
      };
    },
    { hoverTime: 450 },
  );

  const signature = signatureHints({
    ask: (offset) => ask("signature", offset, {}, 1500),
    wanted: hints,
  });

  return {
    complete,
    hover,
    signature,
    /** Where the thing at `pos` is defined (see `definition` in engine/src/ide.rs). */
    definition: (pos) => ask("find_definition", pos),
    /** Everywhere the name or label at `pos` is used (see engine/src/names.rs). */
    uses: (pos) => ask("find_uses", pos),
    /** The edits that give it the name `to`; throws if it can't have that. */
    async rename(pos, to) {
      const file = path();
      if (!(await caughtUp(5000)) || file !== path()) throw new Error("Try again in a moment.");
      return invoke("rename_uses", { path: file, offsetUtf16: pos, to });
    },
  };
}
