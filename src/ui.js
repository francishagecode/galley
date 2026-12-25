// Small UI pieces shared by the editor and the projects screen: a context
// menu and a quick-pick palette. Both are plain DOM, styled in styles.css, and
// close on Escape or a click elsewhere.

let closeOpenMenu = null;

/** What shows menus instead, if anything does: `show(items)`. The phone has sheets. */
export const menus = { show: null };

/**
 * Shows a menu at the pointer. `items` are `{ label, action, disabled }` or
 * `"-"` for a separator.
 */
export function showContextMenu(event, items) {
  event.preventDefault();
  if (menus.show) return void menus.show(items);
  closeOpenMenu?.();
  // The preview can be in another window.
  const document = event.target?.ownerDocument ?? window.document;
  const view = document.defaultView;
  const focused = document.activeElement; // which gets the keyboard back after Escape
  const menu = document.createElement("div");
  menu.className = "context-menu";
  menu.setAttribute("role", "menu");
  for (const item of items) {
    if (item === "-") {
      menu.appendChild(Object.assign(document.createElement("div"), { className: "menu-sep" }));
      continue;
    }
    const button = document.createElement("button");
    button.className = "menu-item";
    button.setAttribute("role", "menuitem");
    button.textContent = item.label;
    button.disabled = Boolean(item.disabled);
    button.addEventListener("click", (e) => {
      e.stopPropagation(); // not a click beside what the action opens
      close();
      item.action();
    });
    menu.appendChild(button);
  }
  // A dialog is drawn over everything outside it.
  const dialogs = document.querySelectorAll("dialog[open]");
  (dialogs[dialogs.length - 1] ?? document.body).appendChild(menu);

  // Keep it on screen.
  const { innerWidth, innerHeight } = view;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(event.clientX, innerWidth - rect.width - 6)}px`;
  menu.style.top = `${Math.min(event.clientY, innerHeight - rect.height - 6)}px`;
  menu.querySelector(".menu-item:not(:disabled)")?.focus();

  function onKey(e) {
    const buttons = [...menu.querySelectorAll(".menu-item:not(:disabled)")];
    const i = buttons.indexOf(document.activeElement);
    if (e.key === "Escape") {
      close();
      focused?.focus();
    } else if (e.key === "ArrowDown") buttons[(i + 1) % buttons.length]?.focus();
    else if (e.key === "ArrowUp") buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
    else return;
    e.preventDefault();
  }
  function onPointer(e) {
    if (!menu.contains(e.target)) close();
  }
  function close() {
    menu.remove();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPointer, true);
    view.removeEventListener("blur", close);
    closeOpenMenu = null;
  }
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onPointer, true);
  view.addEventListener("blur", close);
  closeOpenMenu = close;
}

/**
 * Scores how well `query` matches `text` as a subsequence: higher is better,
 * -1 when it doesn't match. Rewards consecutive letters and letters at word
 * starts, so "ch2" finds "chapters/02-…" and "intro" finds "introduction".
 */
export function fuzzyScore(query, text) {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let score = 0;
  let ti = 0;
  let run = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    const wordStart = found === 0 || /[\s/\\._-]/.test(t[found - 1]);
    run = Math.max(found === ti ? run + 1 : 0, Number(wordStart));
    // What goes on where the last one was counts a little more than a new word.
    const goesOn = found === ti ? 1 : 0;
    score += 1 + run * 2 + goesOn + (wordStart ? 3 : 0) - Math.min(found - ti, 5) * 0.1;
    ti = found + 1;
  }
  return score - t.length * 0.01;
}

let closeOpenPick = null;
let heldPick = false; // whether the open one goes on with Tab

/** Whether a keydown is for the open palette, not a shortcut. */
export const isForPick = (e) => heldPick && e.key === "Tab";

/**
 * A palette: a search box over `items` (`{ label, detail, keys, value }`, `keys`
 * being a shortcut to show), filtered as you type. Resolves to the chosen
 * item's value, or undefined if dismissed. `match` names the text to match
 * against (defaults to label + detail), or `score(query, item)` says how well it
 * does, like `fuzzyScore`. `selected` is the value to start on, and
 * `onSelect` gets each value as it's selected, to show what choosing it does.
 * With `held`, it was opened with Tab and a modifier key: more of Tab goes on in
 * the list, and letting go of the modifier (`e.key`, as in `held`) chooses.
 */
export function quickPick({
  placeholder,
  items,
  empty = "No matches",
  match = (item) => `${item.label} ${item.detail ?? ""}`,
  score = (query, item) => fuzzyScore(query, match(item)),
  selected: start,
  onSelect,
  held = null,
}) {
  closeOpenPick?.();
  return new Promise((resolve) => {
    const scrim = document.createElement("div");
    scrim.className = "quickpick-scrim";
    const box = document.createElement("div");
    box.className = "quickpick";
    box.setAttribute("role", "dialog");
    const input = document.createElement("input");
    input.className = "quickpick-input";
    input.placeholder = placeholder;
    input.spellcheck = false;
    input.setAttribute("aria-label", placeholder);
    const list = document.createElement("div");
    list.className = "quickpick-list";
    list.setAttribute("role", "listbox");
    box.append(input, list);
    scrim.appendChild(box);
    document.body.appendChild(scrim);
    heldPick = Boolean(held);
    const previousFocus = document.activeElement;
    input.focus();

    let shown = [];
    let selected = Math.max(
      0,
      items.findIndex((item) => start !== undefined && item.value === start),
    );

    function render() {
      const query = input.value.trim();
      shown = items
        .map((item, i) => ({ item, score: score(query, item), i }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => (query ? b.score - a.score : 0) || a.i - b.i)
        .slice(0, 200)
        .map((x) => x.item);
      selected = Math.min(selected, Math.max(0, shown.length - 1));
      list.replaceChildren();
      if (shown.length === 0) {
        list.appendChild(
          Object.assign(document.createElement("div"), {
            className: "quickpick-empty",
            textContent: empty,
          }),
        );
        return;
      }
      shown.forEach((item, i) => {
        const row = document.createElement("div");
        row.className = "quickpick-item";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(i === selected));
        const label = document.createElement("span");
        label.className = "quickpick-label";
        label.textContent = item.label;
        row.appendChild(label);
        if (item.detail) {
          const detail = document.createElement("span");
          detail.className = "quickpick-detail";
          detail.textContent = item.detail;
          row.appendChild(detail);
        }
        if (item.keys) {
          const keys = document.createElement("kbd");
          keys.textContent = item.keys;
          row.appendChild(keys);
        }
        row.addEventListener("pointermove", () => {
          if (selected !== i) {
            selected = i;
            markSelected();
          }
        });
        row.addEventListener("click", () => finish(item.value));
        list.appendChild(row);
      });
    }

    function markSelected() {
      [...list.children].forEach((row, i) =>
        row.setAttribute("aria-selected", String(i === selected)),
      );
      list.children[selected]?.scrollIntoView({ block: "nearest" });
      onSelect?.(shown[selected]?.value);
    }

    function finish(value) {
      scrim.remove();
      closeOpenPick = null;
      heldPick = false;
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
      resolve(value);
    }

    input.addEventListener("input", () => {
      selected = 0;
      render();
      if (shown.length) onSelect?.(shown[0].value);
    });
    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return; // an input method's own Enter and arrows
      const by =
        { ArrowDown: 1, ArrowUp: -1 }[e.key] ?? (held && e.key === "Tab" && (e.shiftKey ? -1 : 1));
      if (by) {
        e.preventDefault();
        if (!shown.length) return;
        selected = (selected + by + shown.length) % shown.length;
        markSelected();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (shown[selected]) finish(shown[selected].value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(undefined);
      }
    });
    input.addEventListener("keyup", (e) => {
      if (e.key === held && !input.value && shown[selected]) finish(shown[selected].value);
    });
    scrim.addEventListener("pointerdown", (e) => {
      if (e.target === scrim) finish(undefined);
    });
    closeOpenPick = () => finish(undefined);
    render();
    list.children[selected]?.scrollIntoView({ block: "center" });
  });
}

/** "just now", "5 min ago", "yesterday", "3 days ago", or a date. */
export function timeAgo(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const days = Math.floor(s / 86400);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
