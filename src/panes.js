// The text and the preview: beside each other or one below the other, and the line
// between them that's dragged.

export const SIDES = ["right", "left", "below"]; // where the preview can be

/**
 * `split` holds the `editor`'s pane, the `line` and the preview's. `side()` is where the
 * preview is wanted (see SIDES). `changed()` is called once a size was picked.
 */
export function createPanes({ split, editor, line, side, changed }) {
  // How much of the room the text has, beside the preview and above it: "45%", null for
  // half of it, or in pixels, which older versions kept.
  let sizes = { width: null, height: null };
  const which = () => (side() === "below" ? "height" : "width");

  function apply() {
    for (const it of SIDES) split.classList.toggle(`preview-${it}`, it === side());
    line.setAttribute("aria-orientation", which() === "height" ? "horizontal" : "vertical");
    // On the pane alone: what everything in here inherits is work for all of it.
    const size = sizes[which()];
    if (size) editor.style.setProperty("--editor-size", size);
    else editor.style.removeProperty("--editor-size");
  }

  line.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const at = which();
    const position = (event) => (at === "height" ? event.clientY : event.clientX);
    const towards = side() === "left" ? -1 : 1; // the way that gives the text more
    const start = editor.getBoundingClientRect()[at];
    const all = split.getBoundingClientRect()[at];
    const from = position(e);
    const drag = new AbortController();
    const { signal } = drag;
    line.setPointerCapture(e.pointerId);
    line.classList.add("dragging");
    let moved = false;
    line.addEventListener(
      "pointermove",
      (event) => {
        moved = true;
        const share = (start + (position(event) - from) * towards) / all;
        sizes[at] = `${(Math.min(0.95, Math.max(0.05, share)) * 100).toFixed(2)}%`;
        apply();
      },
      { signal },
    );
    const end = () => {
      drag.abort();
      line.classList.remove("dragging");
      if (moved) changed();
    };
    line.addEventListener("lostpointercapture", end, { signal });
  });

  line.addEventListener("dblclick", () => {
    sizes[which()] = null;
    apply();
    changed();
  });

  return {
    apply,
    get sizes() {
      return sizes;
    },
    /** Goes back to `sizes` from before; the same as they come, without. */
    restore({ width, height } = {}) {
      const usable = (size) => (/^\d+(\.\d+)?(%|px)$/.test(size) ? size : null);
      sizes = { width: usable(width), height: usable(height) };
      apply();
    },
  };
}
