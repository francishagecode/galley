// The settings screen: a large dialog over whatever is showing, laid out like
// T3 Code's (sections on the left, grouped rows on the right). PAGES describes
// what's in it; every change applies and is saved right away.

import { isMac } from "./chrome.js";
import { h } from "./dom.js";
import { formatKeys, isShortcut } from "./keys.js";
import { ask } from "./platform.js";

/** Themes by the name of their class in styles.css (`theme-<name>`). */
export const THEMES = {
  midnight: "Midnight",
  carbon: "Carbon",
  mariana: "Mariana",
  monokai: "Monokai",
  slate: "Slate",
  paper: "Paper",
  solar: "Solar",
};

const FONTS = {
  "'JetBrains Mono', ui-monospace, monospace": "JetBrains Mono",
  "ui-monospace, 'SF Mono', Menlo, monospace": "System Mono",
  "'Fira Code', ui-monospace, monospace": "Fira Code",
  "'IBM Plex Mono', ui-monospace, monospace": "IBM Plex Mono",
  "Menlo, ui-monospace, monospace": "Menlo",
  "Monaco, ui-monospace, monospace": "Monaco",
  "Consolas, ui-monospace, monospace": "Consolas",
  "'Cascadia Code', ui-monospace, monospace": "Cascadia Code",
};

const ICONS = {
  general:
    '<svg viewBox="0 0 24 24"><path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>',
  editor: '<svg viewBox="0 0 24 24"><path d="m18 16 4-4-4-4M6 8l-4 4 4 4M14.5 4l-5 16"/></svg>',
  appearance:
    '<svg viewBox="0 0 24 24"><path d="M12 22a10 10 0 1 1 10-10c0 2.8-2.2 4-4 4h-2.3a1.7 1.7 0 0 0-1.3 2.8c.9 1.1.2 3.2-2.4 3.2Z"/><path d="M13.5 6.5h.01M17.5 10.5h.01M8.5 7.5h.01M6.5 12.5h.01"/></svg>',
  keyboard:
    '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 15h6"/></svg>',
  git: '<svg viewBox="0 0 24 24"><path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  restore:
    '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
};

// Each row changes the setting named `key`. Numbers show as `value / scale`,
// with `min`, `max` and `step` as shown. A row whose `needs` setting is off is
// disabled. A row with `git` instead of a `key` isn't a setting of Galley's: it
// shows something kept elsewhere (see GIT_CONTROLS). A page with `build` instead
// of `sections` makes its own content (see SHORTCUTS).
const PAGES = [
  {
    id: "general",
    label: "General",
    sections: [
      {
        title: "Saving",
        rows: [
          {
            key: "autosave",
            title: "Autosave",
            description: "Save files on their own, shortly after you stop typing.",
            control: "switch",
          },
          {
            key: "autosaveDelay",
            title: "Autosave delay",
            description: "How long to wait after the last edit, in seconds.",
            control: "number",
            scale: 1000,
            min: 0.5,
            max: 5,
            step: 0.5,
            needs: "autosave",
          },
        ],
      },
    ],
  },
  {
    id: "editor",
    label: "Editor",
    sections: [
      {
        title: "Text",
        rows: [
          {
            key: "fontFamily",
            title: "Font",
            description: "Fonts that aren't installed fall back to the system's.",
            control: "select",
            options: FONTS,
          },
          {
            key: "fontSize",
            title: "Font size",
            description: "In pixels.",
            control: "number",
            min: 10,
            max: 24,
            step: 1,
          },
          {
            key: "lineHeight",
            title: "Line height",
            description: "As a multiple of the font size.",
            control: "number",
            scale: 10,
            min: 1.2,
            max: 2.2,
            step: 0.1,
          },
        ],
      },
      {
        title: "Layout",
        rows: [
          {
            key: "tabSize",
            title: "Tab size",
            description: "How many spaces each level of indentation takes.",
            control: "number",
            min: 2,
            max: 8,
            step: 1,
          },
          {
            key: "lineNumbers",
            title: "Line numbers",
            description: "Number the lines beside the text.",
            control: "switch",
          },
        ],
      },
    ],
  },
  {
    id: "appearance",
    label: "Appearance",
    sections: [
      {
        title: "Colors",
        rows: [
          {
            key: "theme",
            title: "Theme",
            description: "Colors the whole window, including syntax highlighting.",
            control: "themes",
          },
        ],
      },
    ],
  },
  { id: "keyboard", label: "Keyboard", build: buildShortcuts },
  {
    id: "git",
    label: "Git",
    sections: [
      {
        title: "New projects",
        rows: [
          {
            key: "gitNewProjects",
            title: "Keep versions with Git",
            description:
              "Track projects made in Galley from the start. You can still choose each time.",
            control: "switch",
          },
          {
            key: "gitMedia",
            title: "Images and other media",
            description:
              "With the text is simplest. Git LFS is for large files. Not in Git keeps them on this computer only. For a project you have, change it in its repository settings.",
            control: "select",
            options: { git: "With the text", lfs: "In Git LFS", local: "Not in Git" },
          },
        ],
      },
      {
        title: "You",
        rows: [
          {
            git: "identity",
            title: "Your name on commits",
            description: "Kept in Git's own settings, for all your projects.",
          },
          {
            git: "accounts",
            title: "Signed in to",
            description: "Galley asks when a server needs it. Your computer's keychain keeps it.",
          },
        ],
      },
      {
        title: "Server",
        rows: [
          {
            key: "gitAutoFetch",
            title: "Look for new commits",
            description:
              "Every ten minutes, for projects you've synced before. Nothing is changed or sent on its own.",
            control: "switch",
          },
        ],
      },
    ],
  },
];

const ROWS = PAGES.flatMap((page) => page.sections ?? [])
  .flatMap((section) => section.rows)
  .filter((row) => row.key);

function element(tag, className, props = {}) {
  return Object.assign(document.createElement(tag), { className, ...props });
}

function iconButton(className, icon, label) {
  const button = element("button", className, { type: "button", innerHTML: icon });
  button.setAttribute("aria-label", label);
  return button;
}

// What a row can hold. Each takes the row and a function to call with a new
// value; `reflect` shows a value, `setDisabled` turns it off, and `focus` is
// what gets the keyboard. `below` puts it under the row's text.
const CONTROLS = {
  switch(row, commit) {
    const el = element("button", "switch", { type: "button" });
    el.setAttribute("role", "switch");
    el.setAttribute("aria-label", row.title);
    el.addEventListener("click", () => commit(el.getAttribute("aria-checked") !== "true"));
    return {
      el,
      reflect: (value) => el.setAttribute("aria-checked", String(Boolean(value))),
      setDisabled: (off) => (el.disabled = off),
      focus: () => el.focus(),
    };
  },

  select(row, commit) {
    const el = element("select", "");
    el.setAttribute("aria-label", row.title);
    for (const [value, label] of Object.entries(row.options)) el.add(new Option(label, value));
    el.addEventListener("change", () => commit(el.value));
    return {
      el,
      reflect: (value) => (el.value = value),
      setDisabled: (off) => (el.disabled = off),
      focus: () => el.focus(),
    };
  },

  number(row, commit) {
    const { scale = 1, min, max, step } = row;
    const el = element("div", "stepper");
    const input = element("input", "", { type: "number", min, max, step });
    input.setAttribute("aria-label", row.title);
    const less = iconButton("", ICONS.minus, `Decrease ${row.title.toLowerCase()}`);
    const more = iconButton("", ICONS.plus, `Increase ${row.title.toLowerCase()}`);
    // The arrow keys do the same in the field.
    less.tabIndex = more.tabIndex = -1;
    let shown;

    const reflect = (value) => {
      shown = value;
      input.value = (value / scale).toFixed(step < 1 ? 1 : 0);
      less.disabled = input.disabled || value <= min * scale;
      more.disabled = input.disabled || value >= max * scale;
    };
    const take = () => {
      const typed = input.valueAsNumber;
      if (Number.isNaN(typed)) reflect(shown);
      else commit(Math.round(Math.min(max, Math.max(min, typed)) * scale));
    };
    input.addEventListener("change", take);
    less.addEventListener("click", () => (input.stepDown(), take()));
    more.addEventListener("click", () => (input.stepUp(), take()));
    el.append(less, input, more);
    return {
      el,
      reflect,
      setDisabled(off) {
        input.disabled = off;
        reflect(shown);
      },
      focus: () => input.focus(),
    };
  },

  themes(row, commit) {
    const el = element("div", "theme-grid");
    el.setAttribute("role", "radiogroup");
    el.setAttribute("aria-label", row.title);
    for (const [value, label] of Object.entries(THEMES)) {
      const card = element("label", "theme-card");
      const radio = element("input", "", { type: "radio", name: "settings-theme", value });
      radio.addEventListener("change", () => commit(value));
      // The theme's own class gives the sketch its colours.
      const sketch = element("span", `theme-sketch theme-${value}`, {
        innerHTML: "<i></i><i></i><i></i><i></i><i></i>",
      });
      sketch.setAttribute("aria-hidden", "true");
      card.append(radio, sketch, element("span", "theme-name", { textContent: label }));
      el.append(card);
    }
    const radios = [...el.querySelectorAll("input")];
    return {
      el,
      below: true,
      reflect: (value) => radios.forEach((radio) => (radio.checked = radio.value === value)),
      setDisabled: (off) => radios.forEach((radio) => (radio.disabled = off)),
      focus: () => radios.find((radio) => radio.checked)?.focus(),
    };
  },
};

// What the rows with `git` show. Each takes its element and `git` (`call`, which
// asks the main process, and `askIdentity`), and fills it in; again after a change.
const GIT_CONTROLS = {
  async identity(el, git) {
    const show = () => GIT_CONTROLS.identity(el, git);
    const { name, email } = await git.call("identity");
    const change = h(
      "button",
      { type: "button", class: "btn-outline sm" },
      name ? "Change…" : "Set…",
    );
    change.addEventListener("click", async () => {
      if (await git.askIdentity()) show();
    });
    const text = name || email ? [name, email].filter(Boolean).join(" · ") : "Not set yet";
    el.replaceChildren(h("span", { class: "settings-value" }, text), change);
  },

  async accounts(el, git) {
    const accounts = await git.call("signedIn");
    if (!accounts.length) {
      el.replaceChildren(h("span", { class: "settings-value" }, "Nowhere yet"));
      return;
    }
    const out = async (host) => {
      await git.call("signOut", { host });
      GIT_CONTROLS.accounts(el, git);
    };
    el.replaceChildren(
      ...accounts.map(({ host, username }) =>
        h(
          "div",
          { class: "settings-account" },
          h("span", { class: "settings-value" }, `${host} · ${username}`),
          h(
            "button",
            { type: "button", class: "btn-outline sm", on: { click: () => out(host) } },
            "Sign Out",
          ),
        ),
      ),
    );
  },
};

/**
 * The Keyboard page: every command with its shortcut, which clicking changes to
 * the next one pressed. Returns `{ el, reflect, leave }`; `leave` stops
 * waiting for one.
 */
function buildShortcuts({ shortcuts }) {
  const show = (keys) => formatKeys(keys, { mac: isMac });
  const filter = h("input", {
    type: "search",
    class: "settings-filter",
    placeholder: "Find a command, or type its shortcut",
    spellcheck: false,
    "aria-label": "Find a command",
  });
  const resetAll = h(
    "button",
    { type: "button", class: "btn-ghost sm", on: { click: restoreAll } },
    "Reset all",
  );
  const note = h("p", { class: "settings-note", role: "status" });
  const list = h("div", { class: "settings-list" });
  const el = h("div", {}, h("div", { class: "settings-tools" }, filter, resetAll), note, list);
  let recording = null; // the id of the command waiting for a shortcut
  filter.addEventListener("input", reflect);

  function stop() {
    recording = null;
    shortcuts().record(null);
  }

  function start(id) {
    recording = id;
    note.textContent = "Press the new shortcut. Backspace removes it, and Escape leaves it as is.";
    shortcuts().record((keys) => {
      if (keys === "Escape") note.textContent = "";
      else if (keys === "Backspace" || keys === "Delete") assign(id, null);
      else if (isShortcut(keys)) assign(id, keys);
      else {
        note.textContent = `${show(keys)} on its own is for typing. Add ${show("Mod+")} or ${show("Alt+")} to it.`;
        return;
      }
      stop();
      reflect();
      focus(id);
    });
    reflect();
    focus(id);
  }

  /** Gives `id` the shortcut `keys`, taking it from the command that had it. */
  function assign(id, keys) {
    const commands = shortcuts();
    const other = keys && commands.find(keys);
    note.textContent = "";
    if (other && other !== id) {
      const left = commands.keysFor(other).filter((k) => k !== keys);
      commands.setKeys(other, left);
      const { title } = commands.all().find((c) => c.id === other) ?? { title: other };
      note.textContent = left.length
        ? `${show(keys)} was a shortcut for ${title}, which is still on ${show(left[0])}.`
        : `${show(keys)} was the shortcut for ${title}, which has none now.`;
    }
    commands.setKeys(id, keys ? [keys] : []);
  }

  async function restoreAll() {
    const ok = await ask({
      message: "Reset all shortcuts?",
      detail: "Every command gets the shortcut it came with.",
      confirm: "Reset Shortcuts",
      cancel: "Cancel",
    });
    if (!ok) return;
    const commands = shortcuts();
    for (const { id } of commands.all()) if (commands.isChanged(id)) commands.reset(id);
    note.textContent = "";
    reflect();
  }

  const focus = (id) => list.querySelector(`[data-id="${id}"]`)?.focus();

  function row(command) {
    const commands = shortcuts();
    const keys = commands.keysFor(command.id);
    const waiting = recording === command.id;
    const button = h(
      "button",
      {
        type: "button",
        class: `shortcut${waiting ? " is-recording" : ""}${keys.length ? "" : " is-empty"}`,
        "data-id": command.id,
        "aria-label": `Shortcut for ${command.title}: ${show(keys[0]) || "none"}`,
        on: {
          click: () => (waiting ? (stop(), (note.textContent = ""), reflect()) : start(command.id)),
          blur: () => {
            if (recording !== command.id || !button.isConnected) return;
            stop();
            note.textContent = "";
            reflect();
          },
        },
      },
      waiting ? "Press keys…" : show(keys[0]) || "Add",
    );
    const reset = iconButton(
      "settings-reset",
      ICONS.undo,
      `Reset the shortcut for ${command.title}`,
    );
    reset.dataset.tip = "Reset to default";
    reset.hidden = !commands.isChanged(command.id);
    reset.addEventListener("click", () => {
      const [first] = commands.defaultKeys(command.id);
      if (first) assign(command.id, first);
      commands.reset(command.id);
      reflect();
      focus(command.id);
    });
    return h(
      "div",
      { class: "settings-row is-compact" },
      h("div", { class: "settings-row-text" }, h("h3", {}, command.title, reset)),
      button,
    );
  }

  function reflect() {
    const commands = shortcuts();
    const query = filter.value.trim().toLowerCase().replace(/\s+/g, " ");
    const matches = ({ id, title, group }) =>
      `${group} ${title}`.toLowerCase().includes(query) ||
      commands.keysFor(id).some((keys) => show(keys).toLowerCase().includes(query));
    const groups = new Map();
    for (const command of commands.all()) {
      if (query && !matches(command)) continue;
      if (!groups.has(command.group)) groups.set(command.group, []);
      groups.get(command.group).push(command);
    }
    list.replaceChildren(
      ...[...groups].map(([group, items]) =>
        h(
          "section",
          { class: "settings-section" },
          h("h2", {}, group),
          h("div", { class: "settings-group" }, ...items.map(row)),
        ),
      ),
    );
    if (!groups.size) list.append(h("p", { class: "settings-note" }, "No command matches."));
    resetAll.disabled = !commands.all().some(({ id }) => commands.isChanged(id));
  }

  return { el, reflect, leave: () => recording && (stop(), (note.textContent = "")) };
}

/**
 * Builds the settings screen over `settings`, which it changes in place:
 * `onChange(key)` is called after each change. `defaults` has the values the
 * reset buttons go back to. `git` is for the rows about Git (see GIT_CONTROLS),
 * and `shortcuts()` gives the commands (see commands.js) for the Keyboard page.
 */
export function createSettingsMenu({ settings, defaults, onChange, git, shortcuts }) {
  const dialog = element("dialog", "settings");
  dialog.setAttribute("aria-label", "Settings");
  dialog.innerHTML = `
    <div class="settings-window" tabindex="-1" autofocus>
      <nav class="settings-nav" aria-label="Settings sections"></nav>
      <div class="settings-main">
        <header class="settings-header">
          <span class="settings-crumb">Settings</span>${ICONS.chevron}
          <span class="settings-crumb is-current"></span>
          <button type="button" class="btn-ghost sm settings-restore">
            ${ICONS.restore}Restore defaults
          </button>
          <button type="button" class="icon-btn sm settings-close" data-tip="Close  Esc"
            data-tip-pos="left" aria-label="Close">${ICONS.close}</button>
        </header>
        <div class="settings-scroll"></div>
      </div>
    </div>`;
  const navEl = dialog.querySelector(".settings-nav");
  const scrollEl = dialog.querySelector(".settings-scroll");
  const crumbEl = dialog.querySelector(".settings-crumb.is-current");
  const restoreEl = dialog.querySelector(".settings-restore");
  const reflectors = [];
  let shown = PAGES[0].id;

  const isChanged = (row) => settings[row.key] !== defaults[row.key];

  function reflect() {
    for (const update of reflectors) update();
    restoreEl.disabled = !ROWS.some(isChanged);
  }

  function change(key, value) {
    if (settings[key] !== value) {
      settings[key] = value;
      onChange(key);
    }
    reflect();
  }

  function buildGitRow(row) {
    const control = element("div", "settings-git");
    reflectors.push(() => {
      GIT_CONTROLS[row.git](control, git).catch((e) => {
        control.replaceChildren(h("span", { class: "settings-value" }, e.message));
      });
    });
    return h(
      "div",
      { class: "settings-row" },
      h("div", { class: "settings-row-text" }, h("h3", {}, row.title), h("p", {}, row.description)),
      control,
    );
  }

  function buildRow(row) {
    if (row.git) return buildGitRow(row);
    const el = element("div", "settings-row");
    const text = element("div", "settings-row-text");
    const title = element("h3", "", { textContent: row.title });
    const reset = iconButton(
      "settings-reset",
      ICONS.undo,
      `Reset ${row.title.toLowerCase()} to default`,
    );
    reset.dataset.tip = "Reset to default";
    title.append(reset);
    text.append(title, element("p", "", { textContent: row.description }));

    const control = CONTROLS[row.control](row, (value) => change(row.key, value));
    reset.addEventListener("click", () => {
      change(row.key, defaults[row.key]);
      control.focus(); // the button just went away
    });
    el.classList.toggle("is-stacked", Boolean(control.below));
    el.append(text, control.el);

    reflectors.push(() => {
      const off = row.needs !== undefined && !settings[row.needs];
      control.reflect(settings[row.key]);
      control.setDisabled(off);
      el.classList.toggle("is-disabled", off);
      reset.hidden = off || !isChanged(row);
    });
    return el;
  }

  const pages = PAGES.map((page) => {
    const tab = element("button", "nav-row", { type: "button", title: page.label });
    tab.innerHTML = `${ICONS[page.id]}<span class="nav-label">${page.label}</span>`;
    tab.addEventListener("click", () => showPage(page.id));
    navEl.append(tab);

    const body = element("div", "settings-page");
    let custom = null;
    if (page.build) {
      custom = page.build({ shortcuts });
      body.append(custom.el);
    }
    for (const section of page.sections ?? []) {
      const el = element("section", "settings-section");
      const group = element("div", "settings-group");
      group.append(...section.rows.map(buildRow));
      el.append(element("h2", "", { textContent: section.title }), group);
      body.append(el);
    }
    scrollEl.append(body);
    return { ...page, tab, body, custom };
  });

  function showPage(id) {
    for (const page of pages) {
      page.custom?.leave();
      if (page.id === id && dialog.open) page.custom?.reflect();
      const on = page.id === id;
      page.body.hidden = !on;
      page.tab.classList.toggle("is-active", on);
      if (on) page.tab.setAttribute("aria-current", "page");
      else page.tab.removeAttribute("aria-current");
      if (on) crumbEl.textContent = page.label;
    }
    shown = id;
    restoreEl.hidden = id !== "general";
    scrollEl.scrollTop = 0;
  }

  // Arrow keys move between sections, as in T3 Code.
  navEl.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const tabs = pages.map((page) => page.tab);
    tabs[tabs.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  });

  restoreEl.addEventListener("click", async () => {
    const changed = ROWS.filter(isChanged);
    const ok = await ask({
      message: "Restore the default settings?",
      detail: `This resets: ${changed.map((row) => row.title).join(", ")}.`,
      confirm: "Restore Defaults",
      cancel: "Cancel",
    });
    if (!ok) return;
    for (const { key } of changed) change(key, defaults[key]);
  });

  function open(page) {
    // Not over another dialog or palette, which would still get its keys.
    if (document.querySelector("dialog[open], .modal-scrim, .quickpick-scrim")) return;
    reflect();
    dialog.showModal();
    showPage(page ?? shown);
  }

  function close() {
    // A number that's still being typed counts once its field loses focus.
    if (dialog.contains(document.activeElement)) document.activeElement.blur();
    for (const page of pages) page.custom?.leave();
    dialog.close();
  }

  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dialog.querySelector(".settings-close").addEventListener("click", close);
  // A press on the backdrop closes it; one that began inside (selecting text,
  // say) and ended there doesn't.
  let pressedBackdrop = false;
  dialog.addEventListener("pointerdown", (e) => (pressedBackdrop = e.target === dialog));
  dialog.addEventListener("click", (e) => {
    if (pressedBackdrop && e.target === dialog) close();
  });

  showPage(PAGES[0].id);
  document.body.append(dialog);

  return {
    open,
    close,
    get visible() {
      return dialog.open;
    },
  };
}
