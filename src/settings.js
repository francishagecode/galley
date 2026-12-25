// The settings screen: a large dialog over whatever is showing, laid out like
// T3 Code's (sections on the left, grouped rows on the right). PAGES describes
// what's in it; every change applies and is saved right away.

import { OWN_COLORS } from "./accent.js";
import { isMac } from "./chrome.js";
import { h, somethingOpen } from "./dom.js";
import { formatKeys, isShortcut } from "./keys.js";
import { fillLanguages } from "./languages.js";
import { ask, isPhone } from "./platform.js";
import { fontFamilyOf, fontNameOf, LIMITS } from "./preferences.js";
import { buildProject, buildSnippets } from "./settings-pages.js";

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
  keyboard:
    '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 15h6"/></svg>',
  preview:
    '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  snippets:
    '<svg viewBox="0 0 24 24"><path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1"/></svg>',
  project:
    '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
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

const number = (key, { scale = 1, step = 1, ...row }) => ({
  key,
  control: "number",
  scale,
  step,
  min: LIMITS[key][0] / scale,
  max: LIMITS[key][1] / scale,
  ...row,
});

// Each row changes the setting named `key`. Numbers show as `value / scale`,
// with `min`, `max` and `step` as shown. A row whose `needs` setting is off, or
// whose `unless` setting is on, is disabled. A row with `other` instead of a `key`
// isn't a setting of Galley's: it shows something kept elsewhere (see
// OTHER_CONTROLS), and one with `actions` has buttons (see createSettingsMenu). A
// page with `build` instead of `sections` makes its own content, which `about`
// says for the search. `on` is where there's such a thing, when that's only the
// "phone" or the "desktop".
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
          number("autosaveDelay", {
            title: "Autosave delay",
            description: "How long to wait after the last edit, in seconds.",
            scale: 1000,
            step: 0.5,
            needs: "autosave",
          }),
          {
            key: "fileHistory",
            title: "Keep earlier versions",
            description:
              "What a file was, every few minutes while you change it, for three months, on this computer. Right-click a file to see them.",
            control: "switch",
          },
          {
            title: "Kept so far",
            description: "Of the files in all your projects. Git's versions aren't among them.",
            actions: { clearVersions: "Delete…" },
          },
        ],
      },
      {
        title: "Starting",
        rows: [
          {
            key: "restoreSession",
            title: "Open the last project",
            description: "Go on where you left off, rather than with the list of projects.",
            control: "switch",
          },
        ],
      },
      {
        title: "Window",
        rows: [
          {
            key: "showTextFiles",
            title: "List other text files",
            description: "Bibliographies, data and notes, along with the Typst files.",
            control: "switch",
          },
          {
            key: "fileTabs",
            title: "Tabs",
            description: "One for each file that's open, above the text.",
            control: "switch",
          },
          {
            key: "formatBar",
            title: "Formatting buttons",
            description: "Headings, bold, lists and the like, above the text.",
            control: "switch",
          },
          {
            key: "sectionInTitle",
            title: "Section in the title bar",
            description: "The one you're in, after the file's name. A click goes to another.",
            control: "switch",
          },
          {
            key: "statusLine",
            title: "Status line",
            description: "Problems, line and column, words and page, along the bottom.",
            control: "switch",
          },
        ],
      },
      {
        title: "These settings",
        rows: [
          {
            title: "Take them with you",
            description: "Write what you've changed to a file, or read it on another computer.",
            actions: { exportSettings: "Export…", importSettings: "Import…" },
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
            control: "font",
          },
          number("fontSize", { title: "Font size", description: "In pixels." }),
          {
            key: "fontWeight",
            title: "Weight",
            description: "If the font has it. Bold text and headings stay as they are.",
            control: "select",
            options: { light: "Light", normal: "Normal", medium: "Medium" },
          },
          number("lineHeight", {
            title: "Line height",
            description: "As a multiple of the font size.",
            scale: 10,
            step: 0.1,
          }),
          {
            key: "ligatures",
            title: "Ligatures",
            description:
              "Join characters like == and => into one shape, if the font can. In JetBrains Mono that hides the level of a heading.",
            control: "select",
            options: { auto: "Not in JetBrains Mono", on: "Always", off: "Never" },
          },
        ],
      },
      {
        title: "Keyboard",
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
          number("dailyGoal", {
            title: "Words a day",
            description: "0 for none.",
            step: 50,
          }),
        ],
      },
      {
        title: "Lines",
        rows: [
          {
            key: "editorMode",
            on: "desktop",
            title: "Editor",
            description: "Edit the text the way it reads, on its pages, or its Typst source.",
            control: "select",
            options: { visual: "Visual", page: "Page", source: "Source" },
          },
          {
            key: "wordWrap",
            on: "desktop",
            title: "Wrap long lines",
            description: "Rather than scroll sideways.",
            control: "switch",
          },
          {
            key: "hangingIndent",
            on: "desktop",
            title: "Indent what's wrapped",
            description: "Long lines go on below where their text starts, as in lists.",
            control: "switch",
            needs: "wordWrap",
          },
          number("textWidth", {
            on: "desktop",
            title: "Widest line",
            description: "In characters, with the text in the middle. 0 uses the whole pane.",
            step: 5,
            needs: "wordWrap",
          }),
          number("tabSize", {
            title: "Tab size",
            description: "How many spaces each level of indentation takes.",
          }),
          {
            key: "indentWithTabs",
            title: "Indent with tabs",
            description: "In new files. What's in a file already goes on as it is.",
            control: "switch",
          },
          {
            key: "showSpaces",
            on: "desktop",
            title: "Show spaces",
            description: "A dot for each space, and an arrow for a tab.",
            control: "switch",
          },
          {
            key: "lineNumbers",
            title: "Line numbers",
            description: "Number the lines beside the source.",
            control: "switch",
          },
          {
            key: "relativeLines",
            on: "desktop",
            title: "Count from the cursor",
            description: "Other lines show how far away they are, as for Vim's 5j.",
            control: "switch",
            needs: "lineNumbers",
          },
          {
            key: "activeLine",
            title: "Mark the cursor's line",
            description: "Shade the line that's being written.",
            control: "switch",
          },
          {
            key: "cursorBlink",
            title: "Blinking cursor",
            description: "Otherwise it stays on.",
            control: "switch",
          },
          {
            key: "colorSwatches",
            on: "desktop",
            title: "Show colors",
            description: "A square beside each rgb(…) and luma(…), to pick another color with.",
            control: "switch",
          },
          {
            key: "problemsBesideLines",
            on: "desktop",
            title: "Problems beside their lines",
            description: "Say what's wrong right after the line, as well as when you point at it.",
            control: "switch",
          },
          {
            key: "folding",
            on: "desktop",
            title: "Folding arrows",
            description: "To fold sections and blocks away, beside the text.",
            control: "switch",
          },
        ],
      },
      {
        title: "Scrolling",
        on: "desktop",
        rows: [
          {
            key: "scrollPastEnd",
            title: "Scroll past the end",
            description: "Until the last line is at the top.",
            control: "switch",
          },
          {
            key: "typewriter",
            title: "Keep the cursor in the middle",
            description: "The text moves rather than the line that's being written.",
            control: "switch",
          },
        ],
      },
      {
        title: "Focus mode",
        on: "desktop",
        rows: [
          number("focusWidth", {
            title: "Widest line in focus mode",
            description: "In characters. Focus mode has only the text on screen.",
            step: 5,
          }),
          {
            key: "focusDim",
            title: "Dim the other paragraphs",
            description: "All but the one that's being written.",
            control: "switch",
          },
        ],
      },
      {
        title: "Typing",
        rows: [
          {
            key: "suggestWhileTyping",
            title: "Suggest while typing",
            description: "Otherwise only when asked, with Ctrl+Space.",
            control: "switch",
          },
          {
            key: "hoverInfo",
            on: "desktop",
            title: "Explain what's under the pointer",
            description: "Values, functions and fonts, in a box beside them.",
            control: "switch",
          },
          {
            key: "parameterHints",
            on: "desktop",
            title: "Explain parameters",
            description: "What a function takes, while you write a call.",
            control: "switch",
          },
          {
            key: "vimKeys",
            on: "desktop",
            title: "Vim keys",
            description:
              "Outside insert mode, Ctrl+D, Ctrl+F and the like do what they do in Vim. :w saves.",
            control: "switch",
          },
          {
            key: "closeBrackets",
            title: "Close brackets and quotes",
            description: "And put them around what's selected.",
            control: "switch",
          },
          {
            key: "continueLists",
            on: "desktop",
            title: "Continue lists",
            description: "Enter starts the next item, and counts on in a numbered list.",
            control: "switch",
          },
        ],
      },
      {
        title: "Pasting",
        on: "desktop",
        rows: [
          {
            key: "pasteFormatted",
            title: "Keep formatting",
            description:
              "Tables from a spreadsheet, headings, lists, links and emphasis become Typst, and so do Markdown and LaTeX. Ctrl+Shift+V pastes only the text.",
            control: "switch",
          },
        ],
      },
      {
        title: "Formatting",
        on: "desktop",
        rows: [
          {
            key: "formatOnSave",
            title: "Format when saving",
            description: "When you save a file yourself, not with autosave.",
            control: "switch",
          },
          {
            key: "tidyOnSave",
            title: "Tidy the ends of lines when saving",
            description:
              "Takes the spaces off, and breaks the last line. Not with autosave either.",
            control: "switch",
          },
          number("formatWidth", {
            title: "Line width",
            description: "The widest a line of code gets, in characters.",
            step: 5,
          }),
          {
            key: "formatWrap",
            title: "Paragraphs",
            description: "With a line for each sentence, Git shows best what changed.",
            control: "select",
            options: {
              keep: "Keep their lines",
              fill: "Fill lines up to the width",
              sentence: "A line for each sentence",
            },
          },
        ],
      },
      {
        title: "Spelling",
        on: "desktop",
        rows: [
          {
            key: "spelling",
            title: "Check spelling",
            description:
              "Of the text, not of code or math. The dictionary is downloaded from Google the first time, and what you write stays on this computer.",
            control: "switch",
          },
          {
            key: "spellingLanguage",
            title: "Language",
            description:
              "The document's is what it says itself, with #set text(lang: …), or else the system's.",
            control: "language",
            needs: "spelling",
          },
          {
            key: "spellingWords",
            title: "Your words",
            description:
              "Names and terms that are right too, with spaces or commas between them. A project can have its own.",
            control: "text",
            needs: "spelling",
          },
        ],
      },
    ],
  },
  {
    id: "preview",
    label: "Preview",
    sections: [
      {
        title: "Place",
        rows: [
          {
            key: "previewSide",
            on: "desktop",
            title: "Preview",
            description: "Where it is on screen. It can also have a window of its own.",
            control: "select",
            options: {
              right: "Right of the text",
              left: "Left of the text",
              below: "Below the text",
            },
          },
        ],
      },
      {
        title: "Following the text",
        rows: [
          {
            key: "previewUpdate",
            on: "desktop",
            title: "Update",
            description: "A long document may be calmer to write with after a pause.",
            control: "select",
            options: { typing: "While typing", pause: "After a pause", save: "When saving" },
          },
          {
            key: "followCursor",
            title: "Follow the cursor",
            description: "Scroll the preview to what's being written.",
            control: "switch",
          },
          {
            key: "scrollTogether",
            on: "desktop",
            title: "Scroll together",
            description: "Scroll the preview along when you scroll the text.",
            control: "switch",
          },
        ],
      },
      {
        title: "Pages",
        rows: [
          {
            key: "pageColors",
            title: "Colors",
            description:
              "Dark pages are easier on the eyes at night. Pictures look inverted too, and exports stay as they are.",
            control: "select",
            options: { paper: "As they are", dark: "Dark in dark themes", always: "Always dark" },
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
            unless: "matchSystem",
          },
          {
            key: "accent",
            on: "desktop",
            title: "Accent",
            description: "For buttons, links and what's selected.",
            control: "color",
          },
          {
            key: "themeColors",
            on: "desktop",
            title: "Theme colors",
            description: "Change any of them. Each theme keeps its own.",
            control: "palette",
          },
          {
            key: "matchSystem",
            on: "desktop",
            title: "Match the system",
            description: "Go light and dark along with the rest of the computer.",
            control: "switch",
          },
          {
            key: "lightTheme",
            on: "desktop",
            title: "When it's light",
            description: "The theme to use then.",
            control: "select",
            options: THEMES,
            needs: "matchSystem",
          },
          {
            key: "darkTheme",
            on: "desktop",
            title: "When it's dark",
            description: "The theme to use then.",
            control: "select",
            options: THEMES,
            needs: "matchSystem",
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
        ],
      },
      {
        title: "Size",
        on: "desktop",
        rows: [
          number("uiScale", {
            title: "Scale",
            description: "Of everything in the window, in percent.",
            step: 5,
          }),
        ],
      },
    ],
  },
  {
    id: "keyboard",
    label: "Keyboard",
    on: "desktop",
    build: buildShortcuts,
    about: "keyboard shortcuts keys commands",
  },
  {
    id: "snippets",
    label: "Snippets",
    on: "desktop",
    build: buildSnippets,
    about: "snippets templates own text completions",
  },
  {
    id: "project",
    label: "This Project",
    on: "desktop",
    build: buildProject,
    about: "this project inputs sys.inputs fonts font folders goal words length",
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
    ?.filter(isHere)
    .map((section) => ({ ...section, rows: section.rows.filter(isHere) }))
    .filter((section) => section.rows.length),
}));

const ROWS = PAGES.flatMap((page) => page.sections ?? [])
  .flatMap((section) => section.rows)
  .filter((row) => row.key);

/** The settings that are on or off, which can have a shortcut. */
export const SWITCHES = ROWS.filter((row) => row.control === "switch");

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

  // A color, or "" for none of one's own.
  color(row, commit) {
    const input = element("input", "color-field", { type: "color" });
    input.setAttribute("aria-label", row.title);
    input.addEventListener("input", () => commit(input.value));
    return {
      el: input,
      reflect(value) {
        // To begin with, it's the color that's there now.
        input.value = value || getComputedStyle(document.body).getPropertyValue("--accent").trim();
      },
      setDisabled: (off) => (input.disabled = off),
      focus: () => input.focus(),
    };
  },

  // The colors of the theme that's showing, each to change or to put back.
  palette(row, commit) {
    const el = element("div", "color-grid");
    const themeNow = () => Object.keys(THEMES).find((it) => document.body.matches(`.theme-${it}`));
    let all = {};
    const put = (name, value) => {
      const theme = themeNow();
      const { [theme]: colors = {}, ...others } = all;
      const { [name]: _, ...left } = colors;
      if (value) left[name] = value;
      commit(Object.keys(left).length ? { ...others, [theme]: left } : others);
    };
    const fields = Object.entries(OWN_COLORS).map(([name, { label, names }]) => {
      const input = element("input", "color-field", { type: "color" });
      input.setAttribute("aria-label", label);
      input.addEventListener("input", () => put(name, input.value));
      const back = iconButton("settings-reset", ICONS.undo, `Reset ${label.toLowerCase()}`);
      back.dataset.tip = "As the theme has it";
      back.addEventListener("click", () => {
        put(name, null);
        input.focus();
      });
      const text = element("span", "", { textContent: label });
      const field = element("label", "color-own");
      field.append(input, text, back);
      el.append(field);
      return { name, variable: names[0], input, back };
    });
    return {
      el,
      below: true,
      reflect(value) {
        all = value;
        const now = getComputedStyle(document.body);
        const own = value[themeNow()] ?? {};
        for (const { name, variable, input, back } of fields) {
          input.value = own[name] ?? now.getPropertyValue(variable).trim();
          back.hidden = !own[name];
        }
      },
      setDisabled: (off) => fields.forEach(({ input }) => (input.disabled = off)),
      focus: () => fields[0].input.focus(),
    };
  },

  language(row, commit) {
    const { el, ...control } = CONTROLS.select({ ...row, options: {} }, commit);
    return { ...control, el, reflect: (value) => fillLanguages(el, "The document's", value) };
  },

  text(row, commit) {
    const el = element("textarea", "settings-input is-words", { rows: 2, spellcheck: false });
    el.setAttribute("aria-label", row.title);
    el.addEventListener("change", () => commit(el.value.trim()));
    return {
      el,
      reflect: (value) => (el.value = value),
      setDisabled: (off) => (el.disabled = off),
      focus: () => el.focus(),
    };
  },

  // One of FONTS, or any other by its name.
  font(row, commit) {
    const select = element("select", "");
    select.setAttribute("aria-label", row.title);
    for (const [value, label] of Object.entries(FONTS)) select.add(new Option(label, value));
    select.add(new Option("Another…", ""));
    const name = element("input", "settings-input", { type: "text", spellcheck: false });
    name.setAttribute("aria-label", "Font name");
    name.placeholder = "Name of the font";
    select.addEventListener("change", () => {
      name.hidden = select.value !== "";
      if (select.value) commit(select.value);
      else {
        name.focus();
        name.select();
      }
    });
    name.addEventListener("change", () => commit(fontFamilyOf(name.value)));
    const el = element("div", "settings-font");
    el.append(select, name);
    return {
      el,
      reflect(value) {
        const listed = Object.hasOwn(FONTS, value);
        select.value = listed ? value : "";
        name.hidden = listed;
        name.value = fontNameOf(value);
      },
      setDisabled: (off) => (select.disabled = name.disabled = off),
      focus: () => select.focus(),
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
    const out = async (server) => {
      await host.git("signOut", { host: server });
      OTHER_CONTROLS.accounts(el, host);
    };
    el.replaceChildren(
      ...accounts.map(({ host: server, username }) =>
        h(
          "div",
          { class: "settings-account" },
          h("span", { class: "settings-value" }, `${server} · ${username}`),
          h(
            "button",
            { type: "button", class: "btn-outline sm", on: { click: () => out(server) } },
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
  let drawing = false;
  filter.addEventListener("input", () => reflect());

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

  let isInSearch = false;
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
            // Drawing the list again takes the keyboard from the button too.
            if (recording !== command.id || drawing) return;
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

  function reflect({ all = !isInSearch } = {}) {
    const commands = shortcuts();
    const query = filter.value.trim().toLowerCase().replace(/\s+/g, " ");
    const matches = ({ id, title, group }) =>
      `${group} ${title}`.toLowerCase().includes(query) ||
      commands.keysFor(id).some((keys) => show(keys).toLowerCase().includes(query));
    const groups = new Map();
    for (const command of commands.all()) {
      if (query && !matches(command)) continue;
      if (!all && command.id.startsWith("setting.")) continue;
      if (!groups.has(command.group)) groups.set(command.group, []);
      groups.get(command.group).push(command);
    }
    drawing = true;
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
    drawing = false;
    if (!groups.size) list.append(h("p", { class: "settings-note" }, "No command matches."));
    resetAll.disabled = !commands.all().some(({ id }) => commands.isChanged(id));
  }

  return {
    el,
    reflect,
    leave: () => recording && (stop(), (note.textContent = "")),
    /** Lists the commands that match; for the search over all pages. */
    search(query) {
      filter.value = query;
      isInSearch = Boolean(query); // the settings are there themselves
      reflect();
      return list.querySelector(".settings-row") !== null;
    },
  };
}

/**
 * Builds the settings screen over `settings`, which it changes in place:
 * `onChange(key)` is called after each change. `defaults` has the values the
 * reset buttons go back to. `git` and `askIdentity` are for the rows about Git (see
 * OTHER_CONTROLS), `actions` for those with buttons, by name, and `shortcuts()` gives
 * the commands (see commands.js) for the Keyboard page. `project` is for the page
 * about the open one (see buildProject).
 */
export function createSettingsMenu({
  settings,
  defaults,
  onChange,
  git,
  askIdentity,
  actions,
  shortcuts,
  project,
}) {
  const host = { git, askIdentity, restore: restoreDefaults };
  const dialog = element("dialog", "settings");
  dialog.setAttribute("aria-label", "Settings");
  dialog.innerHTML = `
    <div class="settings-window" tabindex="-1" autofocus>
      <nav class="settings-nav" aria-label="Settings sections">
        <input type="search" class="settings-filter" placeholder="Find a setting"
          spellcheck="false" aria-label="Find a setting">
      </nav>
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
  const findEl = navEl.querySelector(".settings-filter");
  const scrollEl = dialog.querySelector(".settings-scroll");
  const crumbEl = dialog.querySelector(".settings-crumb.is-current");
  const restoreEl = dialog.querySelector(".settings-restore");
  const reflectors = [];
  let shown = PAGES[0].id;

  const found = []; // { row, text, el, section } for the search

  const written = (value) => (typeof value === "object" ? JSON.stringify(value) : value);
  const isOff = (row) =>
    Boolean((row.needs && !settings[row.needs]) || (row.unless && settings[row.unless]));
  const isChanged = ({ key }) => written(settings[key]) !== written(defaults[key]);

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

  function buildActionsRow(row) {
    return h(
      "div",
      { class: "settings-row" },
      h("div", { class: "settings-row-text" }, h("h3", {}, row.title), h("p", {}, row.description)),
      h(
        "div",
        { class: "settings-git" },
        ...Object.entries(row.actions).map(([name, label]) =>
          h(
            "button",
            { type: "button", class: "btn-outline sm", on: { click: () => actions[name]() } },
            label,
          ),
        ),
      ),
    );
  }

  function buildRow(row) {
    if (row.other) return buildOtherRow(row);
    if (row.actions) return buildActionsRow(row);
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
      const off = isOff(row);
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
      custom = page.build({
        shortcuts,
        settings,
        changed: () => onChange("snippets"),
        ...project,
      });
      body.append(custom.el);
    }
    for (const section of page.sections ?? []) {
      const el = element("section", "settings-section");
      const group = element("div", "settings-group");
      for (const row of section.rows) {
        const rowEl = buildRow(row);
        const words = [page.label, section.title, row.title, row.description];
        words.push(...Object.values(row.options ?? row.actions ?? {}));
        found.push({ row, text: words.join(" ").toLowerCase(), el: rowEl, section: el });
        group.append(rowEl);
      }
      el.append(element("h2", "", { textContent: section.title }), group);
      body.append(el);
    }
    scrollEl.append(body);
    return { ...page, tab, body, custom };
  });

  /** Shows only the rows that have all the words typed, of every page. */
  function search() {
    const query = findEl.value.trim().toLowerCase();
    if (!query) return showPage(shown);
    const words = query.split(/\s+/);
    const matches = (text) => words.every((word) => text.includes(word));
    const sections = new Set();
    for (const { text, el, section } of found) {
      el.hidden = !matches(text);
      section.hidden = !(sections.has(section) || !el.hidden);
      if (!el.hidden) sections.add(section);
    }
    let any = false;
    for (const page of pages) {
      page.custom?.leave();
      let on = [...page.body.querySelectorAll(":scope > section")].some((el) => sections.has(el));
      if (page.custom) {
        page.custom.reflect();
        on = page.custom.search?.(query) || matches(page.about);
      }
      page.body.hidden = !on;
      any ||= on;
      page.tab.classList.remove("is-active");
      page.tab.removeAttribute("aria-current");
    }
    crumbEl.textContent = any ? "Search" : "Nothing found";
    restoreEl.hidden = true;
    scrollEl.classList.add("is-search");
    scrollEl.scrollTop = 0;
  }

  function showPage(id) {
    if (scrollEl.classList.contains("is-search")) {
      findEl.value = "";
      scrollEl.classList.remove("is-search");
      for (const { el, section } of found) el.hidden = section.hidden = false;
      for (const page of pages) page.custom?.search?.("");
    }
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

  findEl.addEventListener("input", search);
  findEl.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !findEl.value) return;
    e.preventDefault(); // which would close the settings
    showPage(shown);
  });

  // Arrow keys move between sections, as in T3 Code.
  navEl.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const tabs = [findEl, ...pages.map((page) => page.tab)];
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

  /** What the setting of a row is now, in words, where that's short. */
  function valueOf({ key, control, scale = 1, options }) {
    const value = settings[key];
    if (control === "switch") return value ? "On" : "Off";
    if (control === "number") return String(value / scale);
    return options?.[value] ?? "";
  }

  /** Shows a page (the last one if it's not said), and the row of the setting `key` there. */
  function open(page, key) {
    // Not over another dialog or palette, which would still get its keys.
    if (somethingOpen()) return;
    reflect();
    dialog.showModal();
    showPage(page ?? shown);
    const el = key && found.find(({ row }) => row.key === key)?.el;
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    const field = el.querySelector("input, select, textarea");
    (field ?? el.querySelector("button:not(.settings-reset)"))?.focus();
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
    change,
    /**
     * The settings that can be changed now, for the command palette: their rows, with the
     * `page` and the `section` they're in and what they are (`value`).
     */
    list: () =>
      PAGES.flatMap(({ id, label, sections = [] }) =>
        sections.flatMap(({ title, rows }) =>
          rows
            .filter((row) => row.key && !isOff(row))
            .map((row) => ({ ...row, page: id, place: [label, title], value: valueOf(row) })),
        ),
      ),
    /** The settings were changed from elsewhere. */
    refresh() {
      reflect();
      for (const page of pages) if (!page.body.hidden) page.custom?.reflect();
    },
    get visible() {
      return dialog.open;
    },
  };
}
