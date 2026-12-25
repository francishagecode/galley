// The window with what a file was before, from what Galley keeps by itself (see
// electron/history.js). It looks like that of Git's versions, for one file.

import { renderPatch, textPatch } from "./diff.js";
import { h, icon, iconButton } from "./dom.js";
import { timeAgo } from "./ui.js";

const time = (at) => new Date(at).toLocaleTimeString(undefined, { timeStyle: "short" });

const day = (at) =>
  new Date(at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

const words = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/**
 * Shows the versions of the file called `name`, from `times` (newest first). `read(at)`
 * resolves to the text of one, `current()` is what the file has now, and `restore(text)`
 * makes it what it was.
 */
export function showHistory({ name, times, read, current, restore }) {
  let selected = null;
  const title = `Earlier Versions of ${name}`;
  const list = h("div", { class: "versions-list", role: "listbox", "aria-label": title });
  const detail = h("div", { class: "versions-detail" });
  const closeButton = iconButton("close", "Close", () => dialog.close(), { "data-tip": null });
  const dialog = h(
    "dialog",
    { class: "settings versions", "aria-label": title },
    h(
      "div",
      { class: "settings-window", tabIndex: -1 },
      h(
        "div",
        { class: "versions-side" },
        h("header", { class: "versions-header" }, icon("history"), h("h2", { title }, title)),
        list,
      ),
      h("div", { class: "versions-main" }, h("header", {}, closeButton), detail),
    ),
  );

  const row = (at) =>
    h(
      "button",
      {
        type: "button",
        class: "version-row",
        role: "option",
        "data-id": String(at),
        "aria-selected": "false",
        on: { click: () => select(at) },
      },
      h("b", {}, `${day(at)}, ${time(at)}`),
      h("small", {}, timeAgo(at)),
    );

  async function select(at) {
    selected = at;
    for (const el of list.children) {
      const on = el.dataset.id === String(at);
      el.setAttribute("aria-selected", String(on));
      if (on) el.scrollIntoView({ block: "nearest" });
    }
    let text;
    try {
      text = await read(at);
    } catch {
      text = null;
    }
    if (selected !== at || !dialog.open) return;
    if (text === null) {
      detail.replaceChildren(h("p", { class: "versions-empty" }, "This one isn't there any more."));
      return;
    }
    const { patch, added, removed } = textPatch(text, current());
    const changed = [
      removed && `${words(removed, "line", "lines")} of it changed or gone`,
      added && `${words(added, "line", "lines")} new`,
    ].filter(Boolean);
    const copy = h("button", { type: "button", class: "btn-outline sm" }, icon("copy"), "Copy All");
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(text);
      copy.lastChild.textContent = "Copied";
    });
    const back = h(
      "button",
      { type: "button", class: "btn-outline sm", disabled: !patch },
      icon("undo"),
      "Go Back to This",
    );
    back.addEventListener("click", () => {
      dialog.close();
      restore(text, `${day(at)}, ${time(at)}`);
    });
    detail.replaceChildren(
      h(
        "div",
        { class: "version-header" },
        h("h3", {}, `${day(at)}, ${time(at)}`),
        h("p", { class: "dim" }, `Since then: ${changed.join(", ") || "nothing changed"}.`),
        h("div", { class: "version-actions" }, back, copy),
      ),
      patch && h("div", { class: "file-section file-diff" }, renderPatch(patch)),
    );
    detail.scrollTop = 0;
  }

  list.addEventListener("keydown", (e) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const next = times[times.indexOf(selected) + by];
    if (next === undefined) return;
    list.querySelector(`[data-id="${next}"]`).focus();
    select(next);
  });

  let pressedBackdrop = false;
  dialog.addEventListener("pointerdown", (e) => (pressedBackdrop = e.target === dialog));
  dialog.addEventListener("click", (e) => {
    if (pressedBackdrop && e.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  if (times.length) {
    list.append(...times.map(row));
    select(times[0]);
    list.firstChild.focus();
  } else {
    const [none, why] = [
      "Nothing yet.",
      "Galley keeps what a file was every few minutes while you change it. There will be something here once you have.",
    ];
    list.append(h("p", { class: "versions-empty" }, none));
    detail.append(h("p", { class: "versions-empty" }, why));
  }
}
