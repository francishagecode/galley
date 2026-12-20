// Window chrome that doesn't belong to the editor itself: the native title-bar
// buttons' colours, platform-specific shortcut labels and the sidebar shortcut.

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform);

/** "⌘⇧O" on macOS, "Ctrl+Shift+O" elsewhere. */
export function shortcutLabel(text) {
  if (isMac) return text;
  return text.replace(/⌘/g, "Ctrl+").replace(/⇧/g, "Shift+").replace(/⌥/g, "Alt+");
}

function localizeShortcuts(root = document) {
  if (isMac) return;
  for (const el of root.querySelectorAll("[data-tip]")) {
    el.dataset.tip = shortcutLabel(el.dataset.tip);
  }
  for (const el of root.querySelectorAll(".kbd")) {
    el.textContent = shortcutLabel(el.textContent);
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

localizeShortcuts();
syncTitleBar();
new MutationObserver(syncTitleBar).observe(document.body, {
  attributes: true,
  attributeFilter: ["class"],
});

// The empty file tree's "Open folder" button does what the sidebar row does.
document.getElementById("empty-open-folder")?.addEventListener("click", () => {
  document.getElementById("btn-open-folder")?.click();
});

// Ctrl/⌘+\ toggles the sidebar.
window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === "\\") {
    e.preventDefault();
    document.getElementById("btn-sidebar")?.click();
  }
});
