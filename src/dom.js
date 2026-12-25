// Building DOM by hand, for the Git panel and its dialogs: an element maker,
// line icons, and a dialog that holds a form.

/**
 * An element: `h("button", { class: "x", on: { click } }, "Text", child)`.
 * Properties that are null, undefined or false are left out, as are children.
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "on") {
      for (const [type, listener] of Object.entries(value)) el.addEventListener(type, listener);
    } else if (key in el && !key.startsWith("aria")) el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return el;
}

// Lucide geometry, like the rest of the app's icons.
const ICONS = {
  branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>', // prettier-ignore
  sync: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>', // prettier-ignore
  upload: '<path d="M12 13v8"/><path d="m8 17 4-4 4 4"/><path d="M4 14.9A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.24"/>', // prettier-ignore
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.6"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  warning: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4M12 17h.01"/>', // prettier-ignore
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4Z"/><path d="M7.5 7.5h.01"/>', // prettier-ignore
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>', // prettier-ignore
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>', // prettier-ignore
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "line-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name];
  return svg;
}

/** A small button with just an icon, and `label` as its tooltip. */
export function iconButton(name, label, onClick, props = {}) {
  return h(
    "button",
    {
      type: "button",
      class: "icon-btn sm",
      "aria-label": label,
      "data-tip": label,
      "data-tip-pos": "left",
      on: onClick && { click: onClick },
      ...props,
    },
    icon(name),
  );
}

/** A labelled text field; `field.input` is the input itself. */
export function field(label, props = {}, hint) {
  const input = h("input", { type: "text", spellcheck: false, autocomplete: "off", ...props });
  const el = h(
    "label",
    { class: "field" },
    h("span", {}, label),
    input,
    hint && h("small", {}, hint),
  );
  return Object.assign(el, { input });
}

/** A checkbox with its text after it; `check.input` is the checkbox. */
export function check(label, checked = false) {
  const input = h("input", { type: "checkbox", checked });
  return Object.assign(h("label", { class: "check" }, input, h("span", {}, label)), { input });
}

/**
 * Whether a dialog (the settings screen included) is over the window. Asked for each
 * command there is, so without a search through the page: these lists are kept.
 */
export const dialogOpen = () =>
  document.getElementsByClassName("modal-scrim").length > 0 ||
  Array.prototype.some.call(
    document.getElementsByTagName("dialog"),
    (it) => it.open && !it.classList.contains("is-closing"),
  );

/** Whether that or a picker is, which gives way to another one. */
export const somethingOpen = () =>
  dialogOpen() || document.getElementsByClassName("quickpick-scrim").length > 0;

/**
 * Shows a dialog with `body` (nodes) and its buttons. `onSubmit` does the work:
 * while it runs the dialog waits, if it throws the message is shown in it, and
 * otherwise the dialog closes. Resolves to what `onSubmit` returned (true for
 * nothing), or undefined when it was dismissed. `onCancel` is called when it's
 * dismissed while working. `setup` gets `{ el, close, submit, setBusy }` first.
 */
export function showDialog({
  title,
  intro,
  body = [],
  submit = "OK",
  cancel = "Cancel",
  className = "",
  onSubmit = () => true,
  onCancel,
  setup,
}) {
  const previousFocus = document.activeElement;
  return new Promise((resolve) => {
    const error = h("p", { class: "modal-error", role: "alert", hidden: true });
    const progress = h("p", { class: "modal-progress", role: "status" });
    const cancelButton = h("button", { type: "button", class: "ghost-btn" }, cancel);
    const submitButton = submit && h("button", { type: "submit", class: "primary-btn" }, submit);
    const form = h(
      "form",
      { class: `modal ${className}`, method: "dialog", noValidate: true },
      h("h2", {}, title),
      intro && h("p", { class: "modal-intro" }, intro),
      ...body,
      error,
      h("div", { class: "modal-actions" }, progress, cancelButton, submitButton),
    );
    const dialog = h("dialog", { class: "form-dialog", "aria-label": title }, form);
    let working = false;

    function close(value) {
      dialog.close();
      dialog.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
      resolve(value);
    }
    function dismiss() {
      if (working) onCancel?.();
      else close(undefined);
    }
    function setBusy(on, text = "") {
      working = on;
      for (const el of form.elements) if (el !== cancelButton) el.disabled = on;
      cancelButton.disabled = on && !onCancel;
      form.classList.toggle("is-busy", on);
      progress.textContent = text;
    }
    function showError(e) {
      error.textContent = e.message ?? String(e); // the main process's are text
      if (e.code === "failed" && e.detail && e.detail !== e.message) {
        error.append(h("pre", {}, e.detail));
      }
      error.hidden = false;
      error.scrollIntoView({ block: "nearest" });
    }
    async function send() {
      if (working) return;
      error.hidden = true;
      // Read before the fields are disabled, which some browsers blank.
      const before = document.activeElement;
      setBusy(true);
      try {
        const value = (await onSubmit()) ?? true;
        setBusy(false);
        if (value !== false) close(value);
      } catch (e) {
        setBusy(false);
        if (e.code !== "cancelled") showError(e);
        if (form.contains(before)) before.focus();
      }
    }

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      send();
    });
    form.addEventListener("input", () => (error.hidden = true));
    cancelButton.addEventListener("click", dismiss);
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      dismiss();
    });
    setup?.({ el: form, close, submit: send, setBusy, submitButton });
    document.body.append(dialog);
    dialog.showModal();
    const first = form.querySelector("[autofocus], .field input");
    first?.focus();
    first?.select?.();
  });
}
