const HOLD = 380; // ms, a little quicker than the system's

/** Calls `fn` when `button` is held rather than tapped or used to scroll. */
export function onHold(button, fn) {
  let timer = null;
  let from = null;
  const stop = () => clearTimeout(timer);
  button.addEventListener("pointerdown", (e) => {
    from = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => fn(e), HOLD);
  });
  button.addEventListener("pointermove", (e) => {
    if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) stop();
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
    button.addEventListener(type, stop);
  }
}
