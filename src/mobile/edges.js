// The system's bars, above and below the page, have the colour of what's next to
// them: the theme's, a sheet's, or what's dimmed behind one.

/** `rgb(…)` or `color(srgb …)` as `[r, g, b, alpha]`, the first three up to 255. */
function parse(color) {
  const numbers = (color.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
  const [r = 0, g = 0, b = 0, alpha = 1] = numbers;
  const scale = color.startsWith("color(") ? 255 : 1;
  return [r * scale, g * scale, b * scale, numbers.length ? alpha : 0];
}

/** `layers`, the topmost first, as the one colour they make. */
function blend(layers) {
  const mixed = [0, 0, 0];
  for (const [r, g, b, alpha] of layers.toReversed()) {
    [r, g, b].forEach((value, i) => (mixed[i] += (value - mixed[i]) * alpha));
  }
  return `#${mixed.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

const backgroundOf = (el, pseudo) => parse(getComputedStyle(el, pseudo).backgroundColor);

function colorAt(y) {
  const layers = [];
  const add = (layer) => {
    if (layer[3]) layers.push(layer);
    return layer[3] >= 1;
  };
  const dialog = [...document.querySelectorAll("dialog:modal")].at(-1);
  for (const el of document.elementsFromPoint(innerWidth / 2, y)) {
    if (add(backgroundOf(el))) return blend(layers);
    if (el === dialog) break;
  }
  // What's behind a dialog can't be asked for, but the theme's colour is there.
  if (dialog) add(backgroundOf(dialog, "::backdrop"));
  add(backgroundOf(document.body));
  return blend(layers);
}

/** Calls `paint({ top, bottom })` when either colour is another. */
export function followEdges(paint) {
  let last = "";
  let queued = false;
  function look() {
    queued = false;
    if (document.body.classList.contains("booting")) return; // nothing to go with yet
    const colors = { top: colorAt(1), bottom: colorAt(innerHeight - 2) };
    const next = colors.top + colors.bottom;
    if (next === last) return;
    last = next;
    paint(colors);
  }
  function soon() {
    if (queued) return;
    queued = true;
    // The frame after the next, when what's changed is where it's going to be.
    requestAnimationFrame(() => requestAnimationFrame(look));
  }
  // Dialogs come and go in the body, whose classes say what else is to be seen.
  new MutationObserver(soon).observe(document.body, {
    childList: true,
    attributes: true,
    attributeFilter: ["class"],
  });
  addEventListener("resize", soon);
  addEventListener("animationend", soon); // a sheet is all the way up
  // The settings are always there, just not always open.
  addEventListener("focusin", soon);
  addEventListener("close", soon, true);
  soon();
}
