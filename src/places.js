// Places in the text jumped away from, to go back to: like a browser's history,
// for the editor. A place is `{ path, offset }`.

const LIMIT = 50;

// Nearer than this to where the cursor is already isn't worth going back to.
const NEAR = 200;

const near = (a, b) => a.path === b.path && Math.abs(a.offset - b.offset) < NEAR;

/** `here()` gives the place the cursor is (or null), and `go(place)` goes to one. */
export function createPlaces({ here, go }) {
  let behind = [];
  let ahead = [];

  function push(list, place) {
    const last = list.at(-1);
    if (last && near(last, place)) list.pop();
    list.push(place);
    if (list.length > LIMIT) list.shift();
  }

  /** Takes the next place from `from` that isn't here, leaving here in `to`. */
  function step(from, to) {
    const now = here();
    let place = from.pop();
    while (place && now && near(place, now)) place = from.pop();
    if (!place) return undefined;
    if (now) push(to, now);
    return go(place);
  }

  return {
    /** Call before jumping somewhere else, to be able to come back. */
    leave() {
      const now = here();
      if (!now) return;
      push(behind, now);
      ahead = [];
    },
    back: () => step(behind, ahead),
    forward: () => step(ahead, behind),
    canGoBack: () => behind.length > 0,
    canGoForward: () => ahead.length > 0,
    clear() {
      behind = [];
      ahead = [];
    },
  };
}
