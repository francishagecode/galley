/** Scrolls the preview along when the text is scrolled by hand. */

// Scrolling goes on for a moment after the wheel or the scroll bar was let go of.
const REST = 250;

/**
 * `wanted()` says whether to do it now, and `placesAround(offset)` asks the engine for the
 * nearest text on the pages (see engine/src/place.rs). `show(places, at)` scrolls the
 * preview so that a point between two places is at a height: `at` has how far it is
 * from the first to the second (`between`) and the height, both from 0 to 1. At the top
 * of the text, `atStart()` can do it instead, and returns whether it did.
 */
export function createScrollAlong({ view, wanted, placesAround, atStart, show }) {
  const { scrollDOM } = view;
  let handAt = -Infinity; // when it was last scrolled by hand
  let holding = false; // the scroll bar
  let asking = false;
  let again = false;

  const touched = () => (handAt = performance.now());
  scrollDOM.addEventListener("wheel", touched, { passive: true });
  scrollDOM.addEventListener("touchmove", touched, { passive: true });
  scrollDOM.addEventListener("pointerdown", (e) => {
    holding = e.target === scrollDOM;
    if (!holding) handAt = -Infinity; // the cursor goes there, which has the preview follow
  });
  window.addEventListener("pointerup", () => {
    if (holding) touched();
    holding = false;
  });
  scrollDOM.addEventListener("scroll", () => {
    if (!holding && performance.now() - handAt > REST) return;
    touched();
    if (wanted()) follow();
  });

  /** How far down in the text, in pixels, the place at `offset` is. */
  function heightOf(offset) {
    const block = view.lineBlockAt(offset);
    const line = view.coordsAtPos(offset);
    return line ? line.top - view.documentTop : block.top;
  }

  async function follow() {
    if (asking) {
      again = true;
      return;
    }
    if (!scrollDOM.scrollTop && atStart()) return;
    asking = true;
    try {
      // At the top of the file it's about what's at the top of the pane, at the end about
      // what's at the bottom, and in between about what's in between. In a short file that
      // mustn't go too fast.
      const pane = scrollDOM.clientHeight;
      const range = view.lineBlockAt(view.state.doc.length).bottom - pane;
      const at = Math.min(1, Math.max(0, scrollDOM.scrollTop / Math.max(range, pane / 2)));
      const y = scrollDOM.getBoundingClientRect().top + at * pane;
      const x = view.contentDOM.getBoundingClientRect().left + 1;
      const down = y - view.documentTop; // in the text
      const { doc } = view.state;
      const places = await placesAround(view.posAtCoords({ x, y }, false));
      if (doc !== view.state.doc || !places.length) return;
      const [from, to] = [places[0], places.at(-1)];
      const [top, bottom] = [heightOf(from.offset_utf16), heightOf(to.offset_utf16)];
      const between = bottom > top ? Math.min(1, Math.max(0, (down - top) / (bottom - top))) : 0;
      show([from, to], { between, height: at });
    } finally {
      asking = false;
      if (again) {
        again = false;
        requestAnimationFrame(follow);
      }
    }
  }
}
