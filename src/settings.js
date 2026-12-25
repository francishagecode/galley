// The settings screen: a large dialog over whatever is showing, laid out like
// T3 Code's (sections on the left, grouped rows on the right). PAGES describes
// what's in it; every change applies and is saved right away.

import { h } from "./dom.js";
import { ask, isPhone } from "./platform.js";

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
export const LIGHT_THEMES = new Set(["paper", "solar"]);

const FONTS = isPhone
  ? {
      "sans-serif": "System",
      serif: "System serif",
      "'JetBrains Mono', monospace": "JetBrains Mono",
    }
  : {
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
  git: '<svg viewBox="0 0 24 24"><path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>',
  phone:
    '<svg viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18.5h2"/></svg>',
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
// disabled. A row with `other` instead of a `key` isn't a setting of Galley's: it
// shows something kept elsewhere (see OTHER_CONTROLS). `on` is where there's such
// a thing, when that's only the "phone" or the "desktop".
const ALL_PAGES = [
  {
    id: "general",
    label: "General",
    on: "desktop", // a phone saves all by itself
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
    label: isPhone ? "Writing" : "Editor",
    sections: [
      {
        title: "Text",
        rows: [
          {
            key: "fontFamily",
            title: "Font",
            description: isPhone
              ? "For writing. The document has its own."
              : "Fonts that aren't installed fall back to the system's.",
            control: "select",
            options: FONTS,
          },
          {
            key: "fontSize",
            title: "Font size",
            description: "In pixels.",
            control: "number",
            min: 10,
            max: isPhone ? 32 : 24,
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
        title: "Typing",
        on: "phone",
        rows: [
          {
            key: "autocorrect",
            title: "Keyboard suggestions",
            description: "Autocorrect, and a capital to start a sentence.",
            control: "switch",
          },
          {
            key: "smartLists",
            title: "Continue lists",
            description: "Enter starts the next item, and leaves the list on an empty one.",
            control: "switch",
          },
          {
            key: "liveMath",
            title: "Show equations while typing",
            description: "A strip above the keyboard, with the line as it will look.",
            control: "switch",
          },
          {
            key: "haptics",
            title: "Vibrate on touch",
            description: "A light tick for the keys over the keyboard.",
            control: "switch",
          },
        ],
      },
      {
        title: "Goal",
        on: "phone",
        rows: [
          {
            key: "dailyGoal",
            title: "Words a day",
            description: "0 for none.",
            control: "number",
            min: 0,
            max: 5000,
            step: 50,
          },
        ],
      },
      {
        title: "Layout",
        rows: [
          {
            key: "editorMode",
            title: "Editor",
            description: "Edit the text the way it reads, on its pages, or its Typst source.",
            control: "select",
            options: { visual: "Visual", page: "Page", source: "Source" },
          },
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
            description: "Number the lines beside the source.",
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
          {
            key: "followSystem",
            on: "phone",
            title: "Light during the day",
            description: "Changes to a light theme when the phone is in light mode.",
            control: "switch",
          },
          {
            key: "lightTheme",
            on: "phone",
            title: "Light theme",
            description: "The one to change to.",
            control: "select",
            options: { paper: "Paper", solar: "Solar" },
            needs: "followSystem",
          },
          {
            key: "darkPages",
            title: "Dark pages",
            description:
              "In dark themes, white pages are shown black and pictures in negative. Exports stay as they are.",
            control: "switch",
          },
        ],
      },
    ],
  },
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
              "With the text is simplest. Git LFS is for large files. Not in Git keeps them on this device only. For a project you have, change it in its repository settings.",
            control: "select",
            options: { git: "With the text", lfs: "In Git LFS", local: "Not in Git" },
          },
        ],
      },
      {
        title: "You",
        rows: [
          {
            other: "identity",
            title: "Your name on commits",
            description: "Kept in Git's own settings, for all your projects.",
          },
          {
            other: "accounts",
            title: "Signed in to",
            description: "Galley asks when a server needs it. Your device's keychain keeps it.",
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
  {
    id: "phone",
    label: "Phone",
    on: "phone",
    sections: [
      {
        title: "Fonts",
        rows: [
          {
            other: "fonts",
            title: "Your fonts",
            description: "For documents, next to the ones that come with Galley and Android.",
          },
        ],
      },
      {
        title: "Files",
        rows: [
          {
            other: "files",
            title: "Your projects",
            description:
              "They're folders on this phone. Other apps get at them through Android's Files app.",
          },
        ],
      },
      {
        title: "Galley",
        rows: [
          { other: "version", title: "Version", description: "Free, and made for Typst." },
          {
            other: "restore",
            title: "Default settings",
            description: "Puts everything here back to how it was at first.",
          },
        ],
      },
    ],
  },
];

const isHere = ({ on }) => !on || on === (isPhone ? "phone" : "desktop");
const PAGES = ALL_PAGES.filter(isHere).map((page) => ({
  ...page,
  sections: page.sections
    .filter(isHere)
    .map((section) => ({ ...section, rows: section.rows.filter(isHere) })),
}));

const ROWS = PAGES.flatMap((page) => page.sections.flatMap((section) => section.rows)).filter(
  (row) => row.key,
);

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

const smallButton = (label, onClick) =>
  h("button", { type: "button", class: "btn-outline sm", on: { click: onClick } }, label);
const shownValue = (text) => h("span", { class: "settings-value" }, text);

// What the rows with `other` show. Each takes its element and `host` (`git`, which
// asks the main process, `askIdentity` and `restore`), and fills it in; again after
// a change.
const OTHER_CONTROLS = {
  async fonts(el) {
    const { fonts, restart } = window.galley.phone;
    const names = await fonts.list();
    const show = () => OTHER_CONTROLS.fonts(el);
    const changed = async () => {
      await show();
      el.append(smallButton("Restart to use them", restart));
    };
    el.replaceChildren(
      ...names.map((name) =>
        h(
          "div",
          { class: "settings-account" },
          shownValue(name),
          smallButton("Remove", () => fonts.remove(name).then(changed)),
        ),
      ),
      smallButton("Add fonts…", async () => (await fonts.add()) && changed()),
    );
  },

  async files(el) {
    el.replaceChildren(
      smallButton("Show", () => window.galley.reveal(window.galley.phone.projectsDir)),
    );
  },

  async version(el) {
    el.replaceChildren(shownValue(window.galley.phone.version));
  },

  async restore(el, host) {
    el.replaceChildren(smallButton("Restore…", host.restore));
  },

  async identity(el, host) {
    const show = () => OTHER_CONTROLS.identity(el, host);
    const { name, email } = await host.git("identity");
    const change = h(
      "button",
      { type: "button", class: "btn-outline sm" },
      name ? "Change…" : "Set…",
    );
    change.addEventListener("click", async () => {
      if (await host.askIdentity()) show();
    });
    const text = name || email ? [name, email].filter(Boolean).join(" · ") : "Not set yet";
    el.replaceChildren(h("span", { class: "settings-value" }, text), change);
  },

  async accounts(el, host) {
    const accounts = await host.git("signedIn");
    if (!accounts.length) {
      el.replaceChildren(h("span", { class: "settings-value" }, "Nowhere yet"));
      return;
    }
    const out = async (host) => {
      await host.git("signOut", { host });
      OTHER_CONTROLS.accounts(el, host);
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
 * Builds the settings screen over `settings`, which it changes in place:
 * `onChange(key)` is called after each change. `defaults` has the values the
 * reset buttons go back to. `git` and `askIdentity` are for the rows about Git (see
 * OTHER_CONTROLS).
 */
export function createSettingsMenu({ settings, defaults, onChange, git, askIdentity }) {
  const host = { git, askIdentity, restore: restoreDefaults };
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

  function buildOtherRow(row) {
    const control = element("div", `settings-git is-${row.other}`);
    reflectors.push(() => {
      OTHER_CONTROLS[row.other](control, host).catch((e) => {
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
    if (row.other) return buildOtherRow(row);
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
    // For a switch, the whole row will do.
    if (row.control === "switch") {
      el.classList.add("is-pressable");
      el.addEventListener("click", (e) => {
        if (!e.target.closest("button")) control.el.click();
      });
    }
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
    for (const section of page.sections) {
      const el = element("section", "settings-section");
      const group = element("div", "settings-group");
      group.append(...section.rows.map(buildRow));
      el.append(element("h2", "", { textContent: section.title }), group);
      body.append(el);
    }
    scrollEl.append(body);
    return { ...page, tab, body };
  });

  function showPage(id) {
    for (const page of pages) {
      const on = page.id === id;
      page.body.hidden = !on;
      page.tab.classList.toggle("is-active", on);
      if (on) page.tab.setAttribute("aria-current", "page");
      else page.tab.removeAttribute("aria-current");
      if (on) crumbEl.textContent = page.label;
    }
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

  restoreEl.addEventListener("click", restoreDefaults);
  async function restoreDefaults() {
    const changed = ROWS.filter(isChanged);
    if (!changed.length) return;
    const ok = await ask({
      message: "Restore the default settings?",
      detail: `This resets: ${changed.map((row) => row.title).join(", ")}.`,
      confirm: "Restore Defaults",
      cancel: "Cancel",
    });
    if (!ok) return;
    for (const { key } of changed) change(key, defaults[key]);
  }

  function open() {
    // Not over another dialog or palette, which would still get its keys.
    if (document.querySelector("dialog[open]:not(.is-closing), .modal-scrim, .quickpick-scrim"))
      return;
    reflect();
    dialog.showModal();
  }

  function close() {
    // A number that's still being typed counts once its field loses focus.
    if (dialog.contains(document.activeElement)) document.activeElement.blur();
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
