// Galley's settings: what there is, what they are to begin with, and which
// values make sense. They're kept in localStorage, and can be written to a file
// and read back, so what's read may have been written by hand, or by an older
// or newer Galley.

import { isColor, OWN_COLORS } from "./accent.js";
import { PHONE_SETTINGS } from "./mobile/settings.js";

// As in platform.js, which there's nothing for in the tests.
const isPhone = globalThis.window?.galley?.platform === "android";

const STORAGE_KEY = "galley.settings.v2";

// Bumped by UI changes that migrate saved settings. 2: Carbon replaced Mariana
// as the default theme. 3: Midnight replaced Carbon, and JetBrains Mono the
// system's monospace font. 4: the open files have tabs.
const UI_VERSION = 4;

export const DEFAULT_SETTINGS = {
  editorMode: "visual", // how the text shows: "visual", on its "page", or as its "source"
  // Text
  fontFamily: "'JetBrains Mono', ui-monospace, monospace",
  fontSize: 14, // px
  fontWeight: "normal", // or "light", or "medium"
  lineHeight: 16, // tenths -> 1.6
  ligatures: "auto", // "==" and the like as one shape: "on", "off" or by the font
  // Lines
  tabSize: 2,
  indentWithTabs: false, // in files that aren't indented yet
  showSpaces: false, // dots for spaces, and arrows for tabs
  wordWrap: true,
  hangingIndent: true, // what's wrapped is indented like its line
  textWidth: 0, // the widest a line gets, in characters; 0 for as wide as the pane
  lineNumbers: true,
  relativeLines: false, // counted from the cursor's
  activeLine: true, // the cursor's is marked
  cursorBlink: true,
  colorSwatches: true, // a square of each color beside it, to pick another
  problemsBesideLines: false, // what's wrong, after the line it's in
  folding: true,
  scrollPastEnd: true,
  typewriter: false, // keep the cursor's line in the middle
  focusWidth: 80, // textWidth in focus mode, where it can't be 0
  focusDim: false, // focus mode dims the other paragraphs
  // Typing
  suggestWhileTyping: true,
  hoverInfo: true, // say what the thing under the pointer is
  parameterHints: true, // say what a function takes while a call is written
  vimKeys: false,
  closeBrackets: true,
  continueLists: true,
  pasteFormatted: true, // tables, headings, links and the like, as Typst
  snippets: [], // the user's own: { name, text }
  formatOnSave: false, // not when saving on its own
  tidyOnSave: false, // take spaces off the ends of lines; not then either
  formatWidth: 80, // characters
  formatWrap: "keep", // breaks in paragraphs: "keep" them, "fill" lines, or one per "sentence"
  spelling: false, // check it
  spellingLanguage: "", // a code like "en-GB"; "" for the document's
  spellingWords: "", // the user's own, which are right too
  // Preview
  previewUpdate: "typing", // when it follows edits: while "typing", after a "pause", or on "save"
  previewSide: "right", // of the text; or "left", or "below"
  followCursor: true, // it scrolls to what's being written
  scrollTogether: false, // it scrolls along with the text
  pageColors: "paper", // "paper" as they are, "dark" in dark themes, or "always" dark
  // Window
  theme: "midnight",
  matchSystem: false, // one of the next two instead, by the system's setting
  lightTheme: "paper",
  darkTheme: "midnight",
  accent: "", // a color like "#4a66c4" in place of the theme's; "" for that
  themeColors: {}, // others for a theme's own: { paper: { heading: "#aa3333" } }, see accent.js
  uiScale: 100, // %
  fileTabs: true, // one for each file that's open, above the text
  formatBar: true, // buttons for markup above the text
  sectionInTitle: true, // the one the cursor is in, after the file's name
  statusLine: true, // problems, line and column, words and page along the bottom
  showTextFiles: true, // list bibliographies, data and notes with the Typst files
  previewWindow: false, // the preview is in a window of its own
  sidebarVisible: true,
  sidebarWidth: 256, // px
  sidebarTab: "outline", // its lower section: "outline", "pages", "search", "images" or "git"
  outlineScope: "file", // the outline of the open "file", or of the whole "document"
  thumbSize: "m", // the images' thumbnails: "s", "m" or "l"
  // Files
  restoreSession: true, // open the last project at startup
  autosave: true,
  autosaveDelay: 1000, // ms of idle before autosave fires
  fileHistory: true, // keep what files were before they're saved over
  // Git
  gitNewProjects: true, // track new projects with Git
  gitMedia: "git", // how they keep media: "git", "lfs" or "local"
  gitAutoFetch: true, // look for new commits on the server now and then

  shortcuts: {}, // the changed ones, by command: { "file.save": ["Mod+S"] }
  uiVersion: UI_VERSION,

  ...(isPhone && PHONE_SETTINGS),
};

/** The least and most of the settings that are numbers. */
export const LIMITS = {
  fontSize: [8, 32],
  lineHeight: [10, 26],
  tabSize: [1, 8],
  textWidth: [0, 200],
  focusWidth: [40, 200],
  formatWidth: [40, 160],
  autosaveDelay: [500, 10_000],
  uiScale: [70, 160],
  sidebarWidth: [190, 520],
  dailyGoal: [0, 5000], // on the phone
};

/** What the settings with a few choices can be. Themes are checked where they're used. */
const CHOICES = {
  editorMode: ["visual", "page", "source"],
  formatWrap: ["keep", "fill", "sentence"],
  fontWeight: ["light", "normal", "medium"],
  ligatures: ["auto", "on", "off"],
  previewUpdate: ["typing", "pause", "save"],
  previewSide: ["right", "left", "below"],
  pageColors: ["paper", "dark", "always"],
  sidebarTab: ["outline", "pages", "search", "images", "git", ...(isPhone ? ["files"] : [])],
  outlineScope: ["file", "document"],
  thumbSize: ["s", "m", "l"],
  gitMedia: ["git", "lfs", "local"],
};

const ownColors = (colors) =>
  Object.fromEntries(
    Object.entries(colors ?? {}).filter(
      ([name, value]) => Object.hasOwn(OWN_COLORS, name) && isColor(value),
    ),
  );

const CHECKS = {
  accent: (value) => (value === "" || isColor(value) ? value : null),
  themeColors: (value) =>
    value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value).map(([theme, colors]) => [theme, ownColors(colors)]),
        )
      : null,
  snippets: (value) =>
    Array.isArray(value)
      ? value
          .filter((it) => typeof it?.name === "string" && typeof it?.text === "string")
          .map(({ name, text }) => ({ name, text }))
      : null,
  shortcuts: (value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).filter(
            ([, keys]) => Array.isArray(keys) && keys.every((k) => typeof k === "string"),
          ),
        )
      : null,
};

/** A setting's `value` if it makes sense, or null. */
function checked(key, value) {
  if (CHECKS[key]) return CHECKS[key](value);
  if (typeof value !== typeof DEFAULT_SETTINGS[key]) return null;
  if (LIMITS[key]) {
    const [least, most] = LIMITS[key];
    return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : null;
  }
  return CHOICES[key] && !CHOICES[key].includes(value) ? null : value;
}

/**
 * All the settings, from what was `stored`: what's missing or makes no sense is
 * as it comes, and what's unknown is left out.
 */
export function completeSettings(stored) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  if (!stored || typeof stored !== "object") return settings;
  for (const key of Object.keys(settings)) {
    if (Object.hasOwn(stored, key)) settings[key] = checked(key, stored[key]) ?? settings[key];
  }
  // Move settings still at an old default to the new one, once; picking the
  // old one again afterwards sticks.
  if (!(stored.uiVersion >= 4)) settings.fileTabs = DEFAULT_SETTINGS.fileTabs;
  if (!(stored.uiVersion >= 3)) {
    const { theme, fontFamily } = stored;
    if (theme === "carbon" || (theme === "mariana" && !(stored.uiVersion >= 2))) {
      settings.theme = DEFAULT_SETTINGS.theme;
    }
    if (fontFamily === "ui-monospace, 'SF Mono', Menlo, monospace") {
      settings.fontFamily = DEFAULT_SETTINGS.fontFamily;
    }
  }
  settings.uiVersion = UI_VERSION;
  return settings;
}

export function loadSettings() {
  try {
    return completeSettings(JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return completeSettings(null);
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {}
}

// Where the window is and how it's divided belong to this computer.
const LOCAL = ["sidebarVisible", "sidebarWidth", "sidebarTab", "outlineScope", "uiVersion"];

/** The settings that were changed, as the text of a file. */
export function settingsFile(settings) {
  const changed = Object.entries(settings).filter(
    ([key, value]) =>
      !LOCAL.includes(key) && JSON.stringify(value) !== JSON.stringify(DEFAULT_SETTINGS[key]),
  );
  return `${JSON.stringify({ galley: "settings", ...Object.fromEntries(changed) }, null, 2)}\n`;
}

/**
 * The settings in a file's `text`, those it doesn't have being as they come, and
 * the ones about this computer's window as in `current`. Throws if it isn't one.
 */
export function readSettingsFile(text, current) {
  let stored;
  try {
    stored = JSON.parse(text);
  } catch {
    throw new Error("It isn't a settings file.");
  }
  if (stored?.galley !== "settings") throw new Error("It isn't a file of Galley's settings.");
  const kept = Object.fromEntries(LOCAL.map((key) => [key, current[key]]));
  return completeSettings({ ...stored, ...kept });
}

/** A `font-family` for the font called `name`, with fallbacks. */
export function fontFamilyOf(name) {
  const clean = name.replace(/["'\\;{}<>]/g, "").trim();
  return clean ? `'${clean}', ui-monospace, monospace` : DEFAULT_SETTINGS.fontFamily;
}

/** The first font of a `font-family`, for a field to type it in. */
export const fontNameOf = (family) => family.split(",")[0].replace(/['"]/g, "").trim();
