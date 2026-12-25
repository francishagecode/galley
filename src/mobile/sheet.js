// Sheets: what the phone has in place of menus, popovers and dialogs. One comes
// up from the bottom, where the thumb is, and goes when it's pulled down, when
// what's above it is tapped, or with the back gesture.
import { h } from "../dom.js";
import { icon } from "./icons.js";

const isCalm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The editor or field with the keyboard, to give it back after a sheet. */
let focusedBefore = null;
const WRITABLE = "input, textarea, [contenteditable=true]";

/**
 * Shows a sheet with `body` (nodes). Resolves (`.closed`) to what `close` was
 * given. `keepFocus` brings the keyboard back when it goes, if it was up.
 */
export function openSheet({ title, body = [], className = "", label = title, actions } = {}) {
  const before = document.activeElement;
  const hadKeyboard = document.body.classList.contains("keyboard-open");
  if (!document.querySelector("dialog.sheet[open]")) {
    focusedBefore = hadKeyboard && before?.matches(WRITABLE) ? before : null;
  }

  const grip = h("div", { class: "sheet-grip", "aria-hidden": "true" });
  const head = h(
    "header",
    { class: "sheet-head" },
    grip,
    title && h("h2", {}, title),
    actions && h("div", { class: "sheet-head-actions" }, ...actions),
  );
  const content = h("div", { class: "sheet-body" }, ...body);
  const panel = h("div", { class: "sheet-panel" }, head, content);
  // Focused itself, so opening one doesn't bring up the keyboard for a field in it.
  const dialog = h("dialog", { class: `sheet ${className}`, "aria-label": label }, panel);
  panel.tabIndex = -1;
  panel.setAttribute("autofocus", "");

  let resolve;
  const closed = new Promise((r) => (resolve = r));
  let open = true;

  function close(value) {
    if (!open) return;
    open = false;
    panel.style.transform = "";
    // Closed at once, so that what's next can have the focus; what's still seen of
    // it sliding away is only for show.
    dialog.classList.add("is-closing");
    dialog.close();
    if (isCalm()) dialog.remove();
    else setTimeout(() => dialog.remove(), 160);
    const again = focusedBefore;
    const focused = document.activeElement;
    resolve(value);
    // Unless what was chosen opened something else, or has the focus now.
    queueMicrotask(() => {
      if (document.querySelector("dialog.sheet[open]")) return;
      const moved = document.activeElement !== focused;
      if (again?.isConnected && !moved && value !== KEEP_CLOSED) focusAgain(again);
      focusedBefore = null;
    });
  }

  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener("click", (e) => e.target === dialog && close());
  pullToClose(panel, content, close);
  document.body.append(dialog);
  dialog.showModal();
  return { el: dialog, panel, content, close, closed };
}

/** `close(KEEP_CLOSED)`: the keyboard stays away, whatever it was before. */
export const KEEP_CLOSED = Symbol("keyboard stays closed");

function focusAgain(el) {
  el.focus({ preventScroll: true });
  window.galley.phone?.keyboard?.(true);
}

/** Follows a finger pulling the sheet down, and closes it when it means it. */
function pullToClose(panel, content, close) {
  let start = null;
  let offset = 0;
  let speed = 0;
  let last = 0;
  let scroller = null;

  panel.addEventListener("pointerdown", (e) => {
    if (e.target.closest("input, textarea, select, [data-drag]")) return;
    // Inside what scrolls, only from its top.
    scroller = e.target.closest(".scrolls") ?? content;
    if (!scroller.contains(e.target)) scroller = null;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId, pulling: false };
    offset = speed = 0;
    last = e.timeStamp;
  });
  panel.addEventListener("pointermove", (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dy = e.clientY - start.y;
    if (!start.pulling) {
      if (Math.abs(dy) < 8) return;
      const sideways = Math.abs(e.clientX - start.x) > Math.abs(dy);
      if (dy < 0 || sideways || (scroller && scroller.scrollTop > 0)) return void (start = null);
      start.pulling = true;
      start.y = e.clientY;
      panel.setPointerCapture(e.pointerId);
      panel.classList.add("is-pulled");
      return;
    }
    const next = Math.max(0, dy);
    speed = (next - offset) / Math.max(1, e.timeStamp - last);
    last = e.timeStamp;
    offset = next;
    panel.style.transform = `translateY(${offset}px)`;
  });
  const end = (e) => {
    if (!start || e.pointerId !== start.id) return;
    const pulled = start.pulling;
    start = null;
    if (!pulled) return;
    panel.classList.remove("is-pulled");
    if (e.type === "pointerup" && (offset > panel.offsetHeight * 0.3 || speed > 0.5)) close();
    else panel.style.transform = "";
  };
  panel.addEventListener("pointerup", end);
  panel.addEventListener("pointercancel", end);
  // The browser's own scrolling would take the finger over. Only while pulling.
  panel.addEventListener("touchmove", (e) => start?.pulling && e.preventDefault(), {
    passive: false,
  });
}

/** A row of a list of actions: `{ icon, label, detail, action, danger, disabled, trailing }`. */
export function actionRow({ icon: name, label, detail, danger, disabled, trailing, ...rest }, run) {
  return h(
    "button",
    {
      type: "button",
      class: `sheet-row${danger ? " is-danger" : ""}`,
      disabled,
      on: { click: () => run(rest) },
    },
    name && icon(name),
    h("span", { class: "sheet-row-text" }, h("b", {}, label), detail && h("small", {}, detail)),
    trailing,
  );
}

/** A sheet of actions, `"-"` between groups. The one tapped runs once it's gone. */
export function actionSheet({ title, items, className }) {
  const groups = [[]];
  for (const item of items.filter(Boolean)) {
    if (item === "-") groups.push([]);
    else groups.at(-1).push(item);
  }
  const sheet = openSheet({
    title,
    className,
    body: groups
      .filter((group) => group.length)
      .map((group) =>
        h(
          "div",
          { class: "sheet-group" },
          ...group.map((item) =>
            actionRow(item, () => {
              sheet.close(item.keepKeyboardClosed ? KEEP_CLOSED : undefined);
              item.action();
            }),
          ),
        ),
      ),
  });
  return sheet;
}

/**
 * Asks for one line of text. Resolves to it, or null. `check(text)` may give
 * what's wrong with it.
 */
export function promptSheet({
  title,
  value = "",
  placeholder = "",
  confirm = "Done",
  hint,
  select = "all",
  check = () => null,
}) {
  const input = h("input", {
    type: "text",
    class: "sheet-input",
    value,
    placeholder,
    "aria-label": title,
    autocomplete: "off",
    enterkeyhint: "done",
  });
  const error = h("p", { class: "sheet-error", role: "alert", hidden: true });
  const button = h("button", { type: "submit", class: "primary-btn wide" }, confirm);
  const form = h("form", {}, input, hint && h("p", { class: "sheet-hint" }, hint), error, button);
  const sheet = openSheet({ title, className: "is-prompt", body: [form] });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const problem = await check(text);
    if (!problem) return sheet.close(text);
    error.textContent = problem;
    error.hidden = false;
  });
  input.addEventListener("input", () => (error.hidden = true));
  input.focus();
  // The name without its extension, for one that has it.
  const dot = value.lastIndexOf(".");
  input.setSelectionRange(0, select === "stem" && dot > 0 ? dot : value.length);
  window.galley.phone.keyboard(true);
  return sheet.closed.then((text) => (typeof text === "string" ? text : null));
}

/** What `ask` shows on the phone; see `ask` in platform.js. Resolves to the button's index. */
export function askSheet({ message, detail, buttons = ["OK"], type }) {
  const cancel = buttons.length - 1;
  // The last is Cancel, or the only one there is.
  const danger = type === "warning" && buttons.length > 1;
  const sheet = openSheet({
    label: message,
    className: "is-ask",
    body: [
      h("h2", {}, message),
      detail && h("p", { class: "ask-detail" }, detail),
      h(
        "div",
        { class: "ask-buttons" },
        ...buttons.map((label, i) =>
          h(
            "button",
            {
              type: "button",
              class: `${i === 0 ? (danger ? "danger-btn" : "primary-btn") : "ghost-btn"} wide`,
              on: { click: () => sheet.close(i) },
            },
            label.replace(/…$/, "…"),
          ),
        ),
      ),
    ],
  });
  return sheet.closed.then((i) => (typeof i === "number" ? i : cancel));
}

/* ----- Passing messages ----- */

let toastTimer = null;

/** A message for a moment, with something to do about it if there is (`{ label, run }`). */
export function toast(message, action) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  if (!message) return;
  const el = h(
    "div",
    { class: "toast", role: "status" },
    h("span", {}, message),
    action &&
      h(
        "button",
        {
          type: "button",
          on: {
            click: () => {
              el.remove();
              action.run();
            },
          },
        },
        action.label,
      ),
  );
  // A tap on it leaves the keyboard where it is.
  el.addEventListener("mousedown", (e) => e.preventDefault());
  // Over a sheet or dialog, which would cover it otherwise.
  const dialogs = document.querySelectorAll("dialog[open]:not(.is-closing)");
  (dialogs[dialogs.length - 1] ?? document.body).append(el);
  toastTimer = setTimeout(() => el.remove(), action ? 6000 : 2600);
}
