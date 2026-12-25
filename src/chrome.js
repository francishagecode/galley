// Window chrome that doesn't belong to the editor itself: the native title-bar
// buttons' colours, and the shortcuts shown on buttons.

import { formatKeys } from "./keys.js";

export const isMac = /Mac|iPhone|iPad/.test(
  navigator.userAgentData?.platform || navigator.platform,
);

/** A command's shortcut as it's shown ("Ctrl+S", or "⌘S" on a Mac), or "". */
export const shortcutLabel = (commands, id) => formatKeys(commands.keysFor(id)[0], { mac: isMac });

/**
 * Shows each command's shortcut where it's named: at the end of the tooltip of
 * a button that runs it (`data-command`, or `data-shortcut` for a button that
 * does so on its own), and in `<kbd data-shortcut>`.
 */
export function showShortcuts(commands) {
  for (const el of document.querySelectorAll("[data-command], [data-shortcut]")) {
    const keys = shortcutLabel(commands, el.dataset.command ?? el.dataset.shortcut);
    if (el.matches("kbd, .kbd")) el.textContent = keys;
    else if (el.dataset.tip) {
      el.dataset.tipText ??= el.dataset.tip;
      el.dataset.tip = keys ? `${el.dataset.tipText}  ${keys}` : el.dataset.tipText;
    }
  }
}

// Electron draws the window buttons over the title bar (titleBarOverlay); keep
// their background and glyphs in step with the theme.
function syncTitleBar() {
  const style = getComputedStyle(document.body);
  const color = style.getPropertyValue("--bg").trim();
  const symbolColor = style.getPropertyValue("--fg-dim").trim();
  if (color) window.galley?.setTitleBarColors?.({ color, symbolColor });
}

syncTitleBar();
new MutationObserver(syncTitleBar).observe(document.body, {
  attributes: true,
  attributeFilter: ["class", "style"], // the style has colors of the user's own
});

// How much room those buttons take, left or right. That's the same whatever size the
// window has, but not when zoomed or full screen. While it's being resized the numbers
// don't belong together yet, so this waits until that's over.
const overlay = navigator.windowControlsOverlay;

function makeRoomForButtons() {
  const { x, width } = overlay.getTitlebarAreaRect();
  const root = document.documentElement;
  const room = overlay.visible ? { left: x, right: innerWidth - x - width } : { left: 0, right: 0 };
  for (const [side, size] of Object.entries(room)) {
    const value = `${Math.max(0, Math.round(size))}px`;
    const name = `--wco-${side}`;
    if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  }
}

if (overlay) {
  let timer = null;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(makeRoomForButtons, 80);
  };
  makeRoomForButtons();
  overlay.addEventListener("geometrychange", later);
  addEventListener("resize", later);
}
