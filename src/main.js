import "./fonts.css";
import "./projects.css";
import "./images.css";
import "./settings.css";
import "./git.css";
import "./visual/visual.css";
import "./page/page.css";
import "./panels.css";
import {
  assetThumbUrl,
  ask,
  closeWindow,
  connectLive,
  editMenu,
  git as gitCall,
  invoke,
  isPhone,
  onCloseRequested,
  stayOpen,
  onFilesChanged,
  onOpenRequest,
  open,
  openExternal,
  pageImageUrl,
  pathForFile,
  projects,
  reveal,
  save,
  setWindowZoom,
  takeLaunchTarget,
  watch,
  misspelled,
  spellings,
} from "./platform.js";
import { Annotation, ChangeSet, EditorSelection, Text } from "@codemirror/state";
import { EditorView, repositionTooltips } from "@codemirror/view";
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  deleteLine,
  isolateHistory,
  moveLineDown,
  moveLineUp,
  redo,
  toggleComment,
  undo,
} from "@codemirror/commands";
import { foldAll, unfoldAll, unfoldCode } from "@codemirror/language";
import { selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import {
  cellExtensions,
  createEditor,
  createEditorState,
  applyPreferences,
  wrapSelection,
  foldHere,
  joinSelected,
  setCase,
  setHeading,
  sortSelected,
  tidyLines,
  setList,
  insertSnippet,
  getDocText,
  gotoOffset as gotoSource,
  openFind,
  showDiagnostics,
} from "./editor.js";
import { isMac, shortcutLabel, showShortcuts } from "./chrome.js";
import { createCommands } from "./commands.js";
import { isForVim, loadVim, vimLoaded } from "./vim.js";
import { textChanges } from "./diff.js";
import { dialogOpen, field, h, showDialog, somethingOpen } from "./dom.js";
import { createGit } from "./git.js";
import { askClone, askIdentity, askName } from "./git-dialogs.js";
import { createFileActions, isText, isTypst, markupFor } from "./file-actions.js";
import { documentsWith, includesUnknown } from "./documents.js";
import { createExport } from "./export.js";
import { createFileTabs, movedTab, neighbor, tabNames, withTab } from "./file-tabs.js";
import { createFileTree, treeRows } from "./file-tree.js";
import { createPreviewFind } from "./find-preview.js";
import { createFixer } from "./fixes.js";
import {
  askLine,
  askNewName,
  askPage,
  nextProblem,
  pickHeading,
  pickProblem,
  pickTodo,
  pickUse,
} from "./go-to.js";
import { createHome } from "./home.js";
import { pointOut } from "./marked.js";
import { createKeeper } from "./keep-unsaved.js";
import { createLanguage } from "./language.js";
import { linkAt } from "./links.js";
import {
  DEFAULT_SETTINGS,
  LIMITS,
  loadSettings,
  readSettingsFile,
  saveSettings,
  settingsFile,
} from "./preferences.js";
import { htmlToTypst, linkOn } from "./paste.js";
import { createPopOut } from "./pop-out.js";
import { createPresenter } from "./present.js";
import { createSearchPanel } from "./search-panel.js";
import { createScrollAlong } from "./scroll-along.js";
import { createSettingsMenu, SWITCHES, THEMES } from "./settings.js";
import { todosIn } from "./todos.js";
import { insertOwnSnippet, snippetSource } from "./snippets.js";
import { createTables } from "./tables.js";
import { createStatusLine, pickSection } from "./status-line.js";
import { fuzzyScore, isForPick, quickPick, showContextMenu, timeAgo } from "./ui.js";
import {
  importPlace,
  packagesIn,
  packageUpdates,
  pickPackage,
  pickSnippet,
  pickSymbol,
  symbolMarkup,
} from "./insert.js";
import { newLabel, pickReference, referenceTo } from "./refer.js";
import {
  documentParts,
  entriesIn,
  findDoi,
  isJustDoi,
  readEntry,
  sameDoi,
  sourceKey,
  writeEntry,
} from "./sources.js";
import { languageName, setLanguages } from "./languages.js";
import { createOutline, fileOutline, headingAt } from "./outline.js";
import {
  changeLevel,
  moveSection,
  ownText,
  placeBeside,
  placesFor,
  sectionAt,
  sectionsOf,
} from "./sections.js";
import { convert, hasTex, isTexMath, languageOf } from "./convert.js";
import { showHistory } from "./file-history.js";
import { createPageList } from "./page-list.js";
import { createPanes } from "./panes.js";
import { createPlaces } from "./places.js";
import { loosePaths, movedPath, resolvePath, writePath } from "./references.js";
import { pathForSection, sectionFile, whatBreaks } from "./split.js";
import { createSpelling, spellingTheme, wordList } from "./spelling.js";
import { isName, modeForInsert } from "./typst-language.js";
import { applyAccent, applyColors } from "./accent.js";
import { createResources, IMAGE_FILE, ASSET_MIME, typstPath, typstString } from "./resources.js";
import { createArrange, defaultWidth } from "./arrange.js";
import {
  actionStates,
  activeView,
  cursorOffset,
  goTo as goToVisual,
  labelsIn,
  placeBlock,
  runAction,
} from "./visual/actions.js";
import { moveBlocks } from "./visual/edits.js";
import { refreshVisual } from "./visual/index.js";
import { planned } from "./visual/state.js";
import { createPageEditor } from "./page/index.js";

const DEFAULT_DOC = `= Hello, Typst!

This is a scratch document: try things out here. It's still here next time,
and you can save it as a file.

== Try these
- Press *Ctrl+B* to bold, *Ctrl+I* to italic
- Use #link("https://typst.app/docs")[the Typst docs] for syntax
- Click anything in the preview to jump to its source

== Math
Inline: $ a^2 + b^2 = c^2 $.

Display:
$ integral_0^infinity e^(-x^2) dif x = sqrt(pi)/2 $

== List
+ First
+ Second
+ Third
`;

/* =====================================================================
   Settings (persisted)
   --------------------------------------------------------------------- */

const settings = loadSettings();

// The phone has an editor of its own, for the source, and other files than Typst's
// have nothing else.
/** Whether the text is shown the way it reads, rather than its source. */
const isVisual = () =>
  !isPhone && settings.editorMode !== "source" && isTypst(activePath ?? ".typ");
/** Whether that's on the pages themselves. */
const isPage = () => isVisual() && settings.editorMode === "page";

// What the phone's interface adds to the below; see `workspace` at the end. Each
// is called when it's there, which on the desktop none of them is.
const hooks = {};

/* =====================================================================
   State
   --------------------------------------------------------------------- */

// Hidden until boot decides between reopening a project and the projects
// screen, so neither flashes before the other.
document.body.classList.add("booting");

/** The sync and buffer key of the untitled scratch document. */
const UNTITLED = "<untitled>";

let activePath = null; // path of file currently in the editor view
let dirty = false; // dirty state of the active file
let focusMode = false; // whether there's only the text on screen
let recentFiles = []; // the files that were in the editor view, the last first
let compileTimer = null;
let compiling = false;
let needsRecompile = false;

const project = {
  // "folder", "file" (a lone .typ file), "scratch" (untitled), or null while
  // the projects screen shows.
  kind: null,
  id: null, // its id in recent projects: the folder, or the lone file
  root: null, // the folder in the file tree ("folder" only)
  files: [], // list of DirEntryInfo from the engine
  collapsed: new Set(), // collapsed folder rel-paths in the tree
  cursors: {}, // where the cursor was in files opened before, by path
  fonts: [], // font files among them, which the document can use
  goal: 0, // how many words the document should have; 0 for none
  spelling: projectSpelling(), // what its text is checked by besides the settings
  language: undefined, // what the document says it's in, null if it doesn't; undefined: not known yet
  tabs: [], // the files that have one, if there are to be tabs
  options: projectOptions(), // see ProjectOptions in engine/src/typst_world.rs
  entry: null, // the main file the preview compiles ("folder" only)
  missingEntry: null, // the main file, while the branch that's out hasn't got it
};

// Files the main file read (imports, includes) when it last compiled, or null
// when it hasn't yet.
let entrySources = null;
// The documents besides that which the open file (`path`) may be part of, going by what
// the files say. The preview shows the first. With none, a file that the main file
// doesn't read either previews on its own. It's `outdated` once another file changed.
let partOf = { path: null, documents: [], outdated: false };
// What the preview shows: the file compiled last (null: the scratch document).
let previewedPath;
// The files that one read, or null when nothing has compiled yet.
let previewSources = null;
// Whether the last compile succeeded, so the preview is of the text the engine
// has (after a failed one it still shows the document before).
let previewCurrent = false;

// buffers map: path -> { state: EditorState, dirty: bool, diskText: string }
// We keep each file's CodeMirror state around so switching files preserves
// per-file undo history and cursor position. `diskText` is the file's content
// as Galley last read or wrote it, which tells outside edits from our own saves.
const buffers = new Map();

let pageHashByIndex = [];
let pageCount = 0; // on the document's own paper

// What the engine has of each open file: `hash` names the text it last got
// (null: send it in full), `pending` the edits made since. Every open file is
// sent, so the preview includes unsaved edits in any of them. `session`
// changes whenever this starts over, which tells the engine to forget the
// files it has.
const syncByFile = new Map();
let session = 0;

function syncKey() {
  return activePath || UNTITLED;
}

function trackSync(key, length) {
  syncByFile.set(key, { hash: null, pending: ChangeSet.empty(length) });
}

function getSyncState() {
  const k = syncKey();
  if (!syncByFile.has(k)) trackSync(k, view.state.doc.length);
  return syncByFile.get(k);
}

const mapThrough = (edits, pos) => (edits ? edits.mapPos(Math.min(pos, edits.length), 1) : pos);

// What's being waited for with a position in hand: the edits made meanwhile, by file.
const editTrackers = new Set();

/**
 * Follows the edits from now on (after those in `edits`, by file), until `stop`
 * is called. `at(key, pos)` is where a position from before them is.
 */
function trackEdits(edits = new Map()) {
  editTrackers.add(edits);
  return {
    at: (key, pos) => mapThrough(edits.get(key), pos),
    stop: () => editTrackers.delete(edits),
  };
}

/** The same for positions in the text the engine has. */
const trackFromEngine = () =>
  trackEdits(new Map([...syncByFile].map(([key, { pending }]) => [key, pending])));

/** Notes an edit of an open file: for the engine, and wherever positions in it are kept. */
function noteEdit(key, changes) {
  const sync = syncByFile.get(key);
  if (sync) sync.pending = sync.pending.compose(changes);
  if (key !== syncKey()) lookForDocuments();
  for (const edits of editTrackers) {
    edits.set(key, edits.get(key)?.compose(changes) ?? changes);
  }
  for (const d of diagnosticsByKey.get(key) ?? []) {
    d.from = mapThrough(changes, d.from);
    if (d.to != null) d.to = mapThrough(changes, d.to);
  }
  for (const item of documentOutline ?? []) {
    if (item.offset != null && (item.path ?? UNTITLED) === key) {
      item.offset = mapThrough(changes, item.offset);
    }
  }
  arrange.mapChanges(key === UNTITLED ? null : key, changes);
}

/**
 * Keeps `pos` of the file that's showing while something else is done. The
 * function it gives says where that is now, or null if another file shows.
 */
function keepPlace(pos) {
  const key = syncKey();
  const started = session;
  const edits = trackEdits();
  return () => {
    edits.stop();
    return started === session && key === syncKey() ? edits.at(key, pos) : null;
  };
}

/** Sends every open file in full with the next compile, under a new session. */
function restartSync() {
  session++;
  for (const sync of syncByFile.values()) sync.hash = null;
}

const statusEl = document.getElementById("status");
const crumbProjectEl = document.getElementById("crumb-project");
const crumbFileEl = document.getElementById("crumb-file");
const crumbsEl = document.getElementById("crumbs");
const crumbSectionEl = document.getElementById("crumb-section");
const previewEl = document.getElementById("preview");
const errorBoxEl = document.getElementById("error-box");
const splitEl = document.getElementById("split");
const sidebarEl = document.getElementById("sidebar");
const viewModeSeg = document.getElementById("view-mode-seg");
const zoomLevelEl = document.getElementById("zoom-level");
const previewScrollEl = document.querySelector(".preview-scroll");
const previewPaneEl = document.querySelector(".preview-pane");
const previewWindowButton = document.getElementById("btn-preview-window");
const exportBtn = document.getElementById("btn-export");
const exportPanel = document.getElementById("export-panel");

// A toolbar popover: opened by its button, closed by it, by a click outside or
// by Escape.
function makePopover(panel, btn, { onOpen, onClose } = {}) {
  function toggle(force) {
    const isOpen = !panel.hidden;
    const next = force !== undefined ? force : !isOpen;
    panel.hidden = !next;
    btn.classList.toggle("is-active", next);
    if (next) onOpen?.();
    else if (isOpen) onClose?.();
  }
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggle();
  });
  document.addEventListener("click", (e) => {
    if (panel.hidden) return;
    if (e.target.closest(`#${panel.id}`) || e.target.closest(`#${btn.id}`)) return;
    toggle(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) toggle(false);
  });
  return toggle;
}

/* =====================================================================
   Editor
   --------------------------------------------------------------------- */

// Marks the edit that loads a file's new content from disk, which leaves the
// buffer saved rather than dirty.
const fromDisk = Annotation.define();

// Module-level handler that all per-buffer states share, since `view.setState`
// swaps CodeMirror state when the user clicks a different file in the tree.
function handleEdit(update) {
  const reload = update.transactions.some((tr) => tr.annotation(fromDisk));
  keeper.touch();
  if (!reload) {
    dirty = true;
    const buf = activePath && buffers.get(activePath);
    if (buf) buf.dirty = true;
  }
  if (update.changes) {
    getSyncState(); // so there is one
    noteEdit(syncKey(), update.changes);
  }
  updateStatus();
  if (reload) scheduleCompile();
  else compileEdit();
  scheduleOutline();
  searchPanel.refresh();
  if (project.kind === "scratch") {
    clearTimeout(scratchTimer);
    scratchTimer = setTimeout(keepScratch, 1000);
  } else if (!reload) scheduleAutosave();
  hooks.edited?.(update, { reload });
}

function onCursorMoved() {
  if (isPage()) pageEditor.changed();
  scheduleCursorSync();
  scheduleToolbar();
}

// What the visual editor asks of the app; see visual/state.js.
const visualHost = {
  structure: (text, since, touched) => invoke("structure", { text, since, touched }),

  async fragments(state, items) {
    const sync = syncByFile.get(syncKey());
    if (!project.kind || !sync?.hash || !previewCurrent) return null;
    // The engine has the text without what was typed since the last compile.
    const back = sync.pending.invertedDesc;
    if (back.length !== state.doc.length) return null;
    const { hash } = sync;
    try {
      return await invoke("fragments", {
        path: activePath,
        hash,
        items: items.map((item) => ({
          ...item,
          from: back.mapPos(item.from, 1),
          to: back.mapPos(item.to, -1),
        })),
      });
    } catch (e) {
      // Compiled again meanwhile, and asked again after that.
      if (!String(e?.message ?? e).includes("stale")) throw e;
      return null;
    }
  },

  open({ link, file }) {
    if (link) window.open(link, "_blank");
    else if (file) openIncluded(file);
  },

  labels: () => labelsIn(view.state),
  onCell: () => onCursorMoved(),
};

// The same for the page editor, which has the text shown on the pages.
const pageHost = {
  ...visualHost,
  panels: document.getElementById("page-panels"),
  edited: (update) => pageEditor.edited(update),
  noted: () => pageEditor.noted(),
  hasFocus: () => pageEditor.hasFocus(),
};

/** Opens a file that the open one includes. */
async function openIncluded(file) {
  if (project.kind !== "folder") return;
  const from = file.startsWith("/") ? project.root : dirName(activePath);
  const parts = [];
  for (const part of `${from}/${file}`.split(/[\\/]+/)) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  const same = (f) => f.path.split(/[\\/]+/).join("/") === parts.join("/");
  const known = project.files.find(same);
  if (known) await loadFileIntoView(known.path);
}

const language = createLanguage({
  invoke,
  caughtUp: engineCaughtUp,
  path: () => activePath,
  hovers: () => settings.hoverInfo,
  hints: () => settings.parameterHints,
  picture(state, pos) {
    const { from, to, file } = leadsTo(state, pos) ?? {};
    if (!file || !IMAGE_FILE.test(file.path)) return null;
    return { from, to, url: assetThumbUrl(file.path, 480, file.modified), name: file.rel_path };
  },
});

/** The settings as the editor has them now: focus mode leaves some things out. */
const editorSettings = () =>
  focusMode
    ? {
        ...settings,
        ...{ lineNumbers: false, folding: false, activeLine: false, dimOthers: settings.focusDim },
      }
    : settings;

function editorOptions() {
  return {
    settings: editorSettings(),
    visual: isVisual() && !isPage() ? visualHost : null,
    page: isPage() ? pageHost : null,
    complete: [completeHere, snippetSource(() => settings.snippets)],
    completions: hooks.completions,
    extensions: hooks.editorExtensions,
    typstExtensions: [language.hover, language.signature.extension, ctrlClick, noteCopied],
    touch: isPhone,
    onCursor(update) {
      onCursorMoved();
      cursorMoved();
      hooks.cursorMoved?.(update);
    },
    domHandlers: {
      dragover: onEditorDragOver,
      drop: onEditorDrop,
      paste: onEditorPaste,
      keydown: notePlainPaste,
      keyup: notePlainPaste,
    },
    proseExtensions: [spelling.extension, spellingTheme],
  };
}

// The phone has its own for what's after an @.
const completeHere = (context) =>
  hooks.completions && context.matchBefore(/@[\p{L}\p{N}_:.-]*/u)
    ? null
    : language.complete(context);

// What was last copied or cut in the editor, which is Typst whatever it looks like.
let copiedHere = null;
const noteCopied = EditorView.clipboardOutputFilter.of((text) => (copiedHere = text));

// Ctrl+click on a name goes to where it's defined, and on an address or a path to what
// it leads to. Elsewhere it puts another cursor there, as CodeMirror has it.
const ctrlClick = EditorView.domEventHandlers({
  mousedown(e, editor) {
    if (e.button !== 0 || !(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return false;
    const pos = editor.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos == null || !(isName(editor.state, pos) || leadsTo(editor.state, pos))) return false;
    e.preventDefault();
    goToDefinition(pos);
    return true;
  },
});

const spelling = createSpelling({ misspelled, onMenu: showSpellingMenu });

/** An editor state with the text of the file at `path` (null: the untitled document). */
function newEditorState(text, path = null) {
  const plain = path !== null && !isTypst(path);
  const undo = path && hooks.undoOf?.(path, text);
  return createEditorState(text, handleEdit, { ...editorOptions(), plain, undo });
}

// The editor starts out as another kind, as the page editor needs it to be there.
const startMode = settings.editorMode;
if (startMode === "page") settings.editorMode = "visual";
const view = createEditor(document.getElementById("editor"), "", handleEdit, editorOptions());

const pageEditor = createPageEditor({
  view,
  previewEl,
  scrollEl: previewScrollEl,
  connect: connectLive,
  letters: (font, chars) => invoke("letters", { font, chars }),
  width: () => pageImageWidth(),
  compile: () => scheduleCompile(),
  loaded: () => loadPageImages(),
  isImage: (event) => arrange.isOver(event),
  onPaste: (event) => !event.clipboardData.getData("text/plain") && pasteImage(event),
  popupExtensions: cellExtensions,
  scrolled: () => cancelCursorSync(),
  panels: document.getElementById("page-panels"),
  menu: editMenu,
  covered: () => (errorBoxEl.hidden ? 0 : errorBoxEl.offsetHeight + 28),
});

// While the text is on the pages, so is the keyboard.
const focusText = view.focus.bind(view);
view.focus = () => (isPage() ? pageEditor.focus() : focusText());

// A buffer's state keeps the settings it was created with; bring it up to date
// when it's shown.
function applyEditorSettings() {
  applyPreferences(view, editorOptions());
  scheduleToolbar();
  if (!settings.vimKeys || vimLoaded()) return;
  loadVim({
    write: { short: "w", run: () => commands.run("file.save") },
    wall: { short: "wa", run: () => saveAll() },
  }).then(applyEditorSettings, (err) => alertError("Vim keys couldn't be loaded", err));
}

/* =====================================================================
   Settings → DOM
   --------------------------------------------------------------------- */

const lightSystem = matchMedia("(prefers-color-scheme: light)");

/** The setting that says which theme shows now. */
const themeKey = () =>
  isPhone
    ? settings.followSystem && lightSystem.matches
      ? "lightTheme"
      : "theme"
    : !settings.matchSystem
      ? "theme"
      : lightSystem.matches
        ? "lightTheme"
        : "darkTheme";

const panes = createPanes({
  split: splitEl,
  editor: document.querySelector(".editor-pane"),
  line: document.getElementById("resizer"),
  side: () => settings.previewSide,
  changed: saveProjectState,
});

function applySettings() {
  const root = document.documentElement;
  root.style.setProperty("--ed-font", settings.fontFamily);
  const { ligatures, fontFamily } = settings;
  const joined = ligatures === "auto" ? !/^'?JetBrains Mono/.test(fontFamily) : ligatures === "on";
  root.style.setProperty("--ed-ligatures", joined ? "normal" : "none");
  root.style.setProperty("--ed-size", `${settings.fontSize}px`);
  root.style.setProperty("--ed-weight", { light: 300, medium: 500 }[settings.fontWeight] ?? 400);
  root.style.setProperty("--ed-line", (settings.lineHeight / 10).toFixed(2));
  const width = settings.wordWrap && (focusMode ? settings.focusWidth : settings.textWidth);
  root.style.setProperty("--ed-width", width ? `${width}ch` : "none");
  sidebarEl.style.setProperty("--sidebar-w", `${settings.sidebarWidth}px`);
  panes.apply();
  setWindowZoom(settings.uiScale / 100);

  for (const key of ["theme", "lightTheme", "darkTheme"]) {
    if (!Object.hasOwn(THEMES, settings[key])) settings[key] = DEFAULT_SETTINGS[key];
  }
  const theme = settings[themeKey()];
  for (const t of Object.keys(THEMES)) document.body.classList.toggle(`theme-${t}`, t === theme);
  applyColors(settings.themeColors[theme]);
  applyAccent(settings.accent);
  document.body.classList.toggle("no-format-bar", !settings.formatBar);
  const dark =
    settings.pageColors === "dark" && getComputedStyle(document.body).colorScheme === "dark";
  document.body.classList.toggle("dark-pages", dark || settings.pageColors === "always");
}

applySettings();
lightSystem.addEventListener("change", applySettings);

const settingsMenu = createSettingsMenu({
  settings,
  defaults: DEFAULT_SETTINGS,
  git: gitCall,
  askIdentity,
  shortcuts: () => commands,
  actions: { exportSettings, importSettings, clearVersions },
  project: {
    project: () =>
      project.id && {
        name: projectName(),
        options: project.options,
        goal: project.goal,
        spelling: project.spelling,
      },
    setSpelling(patch) {
      project.spelling = { ...project.spelling, ...patch };
      saveProjectState();
      applySpelling();
    },
    setGoal(words) {
      project.goal = words;
      saveProjectState();
      scheduleCounts();
    },
    pickFolder: () => open({ multiple: false, directory: true }),
    change(options) {
      project.options = options;
      saveProjectState();
      scheduleCompile();
    },
  },
  onChange(key) {
    settingsChanged();
    if (key === "gitAutoFetch") git.refreshSoon();
    hooks.settingChanged?.(key);
    if (key !== "autosave") return;
    // Turning autosave on saves what's unsaved already.
    if (!settings.autosave) cancelAutosave();
    else if (dirty) scheduleAutosave();
  },
});

/* =====================================================================
   Spelling
   --------------------------------------------------------------------- */

let dictionary; // the language spelling is checked in, "" for the system's; null while it isn't
let hasDictionary = true;

/** The language to check spelling in, "" for the system's, or null for not at all. */
function spellingLanguage() {
  if (!settings.spelling) return null;
  const chosen = project.spelling.language || settings.spellingLanguage;
  if (chosen) return chosen;
  // What it says comes with the first compile. Until then no dictionary is needed.
  return project.language === undefined ? null : (project.language ?? "");
}

/** Checks spelling as the settings and the project say, once there's a dictionary for it. */
async function applySpelling() {
  spelling.setWords(view, wordList(`${settings.spellingWords} ${project.spelling.words}`));
  const wanted = spellingLanguage();
  if (wanted === dictionary) return;
  dictionary = wanted;
  try {
    const on = wanted !== null;
    const { available, language } = await invoke("use_dictionary", { on, language: wanted ?? "" });
    if (wanted !== dictionary) return; // changed again since
    setLanguages(available);
    settingsMenu.refresh();
    // On a Mac the system knows what there is.
    hasDictionary = !on || language !== null || !available.length;
    spelling.turn(view, on && hasDictionary);
  } catch (e) {
    if (wanted !== dictionary) return;
    spelling.turn(view, false);
    alertError("Spelling can't be checked.", e);
  }
}

/** The document says it's in this language, or doesn't say (null). */
function noteLanguage(language) {
  if (language === project.language) return;
  project.language = language;
  saveProjectState();
  applySpelling();
}

const withWord = (words, word) => [...wordList(words), word].join(" ");

/** Takes `word` as right from now on. */
function learnWord(word) {
  settings.spellingWords = withWord(settings.spellingWords, word);
  settingsChanged();
}

/** Takes it as right in the project that's open. */
function learnWordHere(word) {
  project.spelling = { ...project.spelling, words: withWord(project.spelling.words, word) };
  saveProjectState();
  applySpelling();
}

function showSpellingMenu(event, editor, { word, from, to }) {
  const fix = (text) => () => {
    editor.dispatch({ changes: { from, to, insert: text }, userEvent: "input.spelling" });
    editor.focus();
  };
  const better = spellings(word).slice(0, 6);
  showContextMenu(event, [
    ...better.map((text) => ({ label: text, action: fix(text) })),
    ...(better.length ? [] : [{ label: "Nothing like it is known", disabled: true }]),
    "-",
    { label: `“${word}” Is Right`, action: () => learnWord(word) },
    ...(project.id
      ? [{ label: "It’s Right in This Project", action: () => learnWordHere(word) }]
      : []),
  ]);
}

/** Goes from one misspelled word to the next, offering what they might be. */
async function checkSpelling() {
  if (!settings.spelling) {
    const sure = await ask({
      message: "Check spelling as you write?",
      detail:
        "A dictionary is downloaded from Google the first time. What you write stays on this computer.",
      confirm: "Check Spelling",
      cancel: "Cancel",
    });
    if (!sure) return;
    settings.spelling = true;
    settingsChanged();
    return;
  }
  if (activePath && !isTypst(activePath)) return flashStatus("Only Typst files are checked.");
  if (!hasDictionary) {
    return flashStatus(`There's no dictionary for ${languageName(dictionary)}.`);
  }
  let pos = view.state.selection.main.from;
  let first = null; // where it started, and stops after going round
  let round = false;
  for (;;) {
    const wrong = spelling.next(view.state, pos);
    if (!wrong || (round && wrong.from >= first)) {
      if (round) return flashStatus("No other word is misspelled.");
      round = true;
      first ??= pos;
      pos = 0;
      continue;
    }
    first ??= wrong.from;
    view.dispatch({
      selection: { anchor: wrong.from, head: wrong.to },
      effects: EditorView.scrollIntoView(wrong.from, { y: "center" }),
    });
    const text = view.state.sliceDoc(wrong.from, wrong.to);
    const choice = await quickPick({
      placeholder: `“${text}” isn't in the dictionary`,
      items: [
        ...spellings(wrong.word).map((it) => ({ label: it, value: { text: it } })),
        { label: "Skip it", detail: "go on to the next one", value: {} },
        {
          label: `“${text}” is right`,
          detail: "add it to your words",
          value: { learn: learnWord },
        },
        ...(project.id
          ? [
              {
                label: "It's right in this project",
                detail: "add it to the project's words",
                value: { learn: learnWordHere },
              },
            ]
          : []),
      ],
    });
    view.focus();
    if (!choice) return;
    pos = wrong.to;
    choice.learn?.(wrong.word);
    if (choice.text) {
      const changes = { from: wrong.from, to: wrong.to, insert: choice.text };
      view.dispatch({ changes, userEvent: "input.spelling" });
      pos = wrong.from + choice.text.length;
      if (round) first += choice.text.length - text.length;
    }
  }
}

applySpelling();

/** Brings everything in line with the settings, and keeps them. */
function settingsChanged() {
  applySettings();
  applySpelling();
  switchEditor();
  applyStatusLine();
  followOutline();
  renderFileTree();
  saveSettings(settings);
  // What was waiting for a pause or a save may not have to any more.
  if (previewBehind) compileEdit();
}

const SETTINGS_FILES = [{ name: "Galley settings", extensions: ["json"] }];

async function clearVersions() {
  const sure = await ask({
    message: "Delete the earlier versions of all files?",
    detail: "The files themselves stay as they are, and so do Git's versions.",
    confirm: "Delete Them",
  });
  if (sure) await projects.clearVersions();
}

async function exportSettings() {
  const path = await save({ defaultPath: "galley-settings.json", filters: SETTINGS_FILES });
  if (!path) return;
  try {
    await invoke("write_file_text", { path, content: settingsFile(settings) });
  } catch (e) {
    alertError("Couldn't write the settings.", e);
  }
}

async function importSettings() {
  const path = await open({ multiple: false, filters: SETTINGS_FILES });
  if (!path) return;
  let next;
  try {
    next = readSettingsFile(await invoke("read_file_text", { path }), settings);
  } catch (e) {
    alertError(`Couldn't read ${fileName(path)}.`, e);
    return;
  }
  const sure = await ask({
    message: `Use the settings in ${fileName(path)}?`,
    detail: "They replace the ones you have, shortcuts and snippets included.",
    confirm: "Use Them",
    cancel: "Cancel",
  });
  if (!sure) return;
  commands.replaceKeys(next.shortcuts);
  Object.assign(settings, next, { shortcuts: settings.shortcuts });
  settingsChanged();
  settingsMenu.refresh();
}

function openSettings(page) {
  exporting.toggle(false);
  settingsMenu.open(page);
}

/* =====================================================================
   Filename / status
   --------------------------------------------------------------------- */

function fileName(p) {
  if (!p) return "Untitled";
  return p.split(/[\\/]/).pop();
}

function dirName(p) {
  return p.replace(/[\\/][^\\/]*$/, "") || "/";
}

function isInside(path, dir) {
  return path.startsWith(dir.replace(/[\\/]$/, "") + "/") || path.startsWith(dir + "\\");
}

/** What a project's words are checked by, from what was kept: a language and words of its own. */
function projectSpelling({ language, words } = {}) {
  const text = (value) => (typeof value === "string" ? value : "");
  return { language: text(language), words: text(words) };
}

/** What a project asks of Typst, from what was `stored` for it. */
function projectOptions({ inputs, fontFolders } = {}) {
  return { inputs: inputs ?? {}, fontFolders: fontFolders ?? [] };
}

function projectName() {
  if (project.kind === "folder") return fileName(project.root);
  if (project.kind === "file") return fileName(dirName(project.id));
  if (project.kind === "scratch") return "Scratch";
  return "";
}

// The title bar names the project and file; the status shows what's
// happening (saving, exporting) or the last compile.
let lastCompileStatus = "";
let compileFailed = false;

function updateStatus(extra) {
  statusEl.classList.remove("error", "working");
  if (crumbProjectEl) crumbProjectEl.textContent = projectName();
  if (crumbFileEl) crumbFileEl.textContent = project.kind ? fileName(activePath) : "";
  if (crumbsEl.classList.contains("is-dirty") !== dirty) {
    crumbsEl.classList.toggle("is-dirty", dirty);
    renderTabs();
  }
  // A passing message stays for its moment, and then this shows.
  if (extra == null && flashStatus.timer) return;
  statusEl.textContent = extra ?? lastCompileStatus;
  statusEl.classList.toggle("is-passing", extra != null);
  statusEl.classList.toggle("error", extra == null && compileFailed);
}

function setError(message) {
  errorBoxEl.classList.remove("has-diagnostics");
  errorBoxEl.hidden = false;
  errorBoxEl.textContent = message;
  statusEl.textContent = "Error";
  statusEl.classList.add("error");
  hooks.flash?.(message);
}

/** Tells the user something went wrong when the error box isn't on screen. */
function alertError(message, detail) {
  return ask({ type: "warning", message, detail: String(detail ?? ""), buttons: ["OK"] });
}

/* =====================================================================
   Diagnostics
   --------------------------------------------------------------------- */

// The last compile's errors and warnings, by file. Where they point to moves
// along with the edits made since (see noteEdit), so squiggles stay on the right
// words while typing.
let diagnosticsByKey = new Map();

const diagKey = (d) => (d.untitled ? UNTITLED : d.path);

/** Maps an offset in the engine's text of `key` to the buffer's text now. */
const fromEngine = (key, offset) => mapThrough(syncByFile.get(key)?.pending, offset);

function setDiagnostics(list) {
  diagnosticsByKey = new Map();
  for (const d of list) {
    const key = diagKey(d);
    if (!key || d.from == null) continue;
    if (!diagnosticsByKey.has(key)) diagnosticsByKey.set(key, []);
    diagnosticsByKey.get(key).push(d);
  }
  refreshEditorDiagnostics();
  hooks.diagnosticsChanged?.(list);
  const of = (severity) => problems().filter((d) => d.severity === severity).length;
  statusLine.problems(of("error"), of("warning"));
}

/** The last compile's errors and warnings that are somewhere in the project. */
const problems = () =>
  [...diagnosticsByKey].flatMap(([key, list]) => list.map((d) => ({ ...d, key })));

async function chooseProblem() {
  const found = problems();
  if (!found.length) return flashStatus("There are no problems.");
  const problem = await pickProblem(found);
  if (problem) goToDiagnostic(problem);
}

function stepProblem(step) {
  const problem = nextProblem(problems(), syncKey(), view.state.selection.main.head, step);
  if (!problem) return flashStatus("There are no problems.");
  goToDiagnostic(problem);
}

function refreshEditorDiagnostics() {
  const key = syncKey();
  const length = view.state.doc.length;
  const list = (diagnosticsByKey.get(key) ?? []).map((d) => {
    const from = Math.min(d.from, length);
    const to = Math.max(from, Math.min(d.to ?? d.from, length));
    const message = d.message + d.hints.map((hint) => `\nHint: ${hint}`).join("");
    const renderMessage = () => {
      const buttons = fixer.buttons(d, key, () => repositionTooltips(view));
      return h("div", {}, message, buttons);
    };
    return { from, to, severity: d.severity, message, renderMessage };
  });
  showDiagnostics(view, list);
}

const fixer = createFixer({
  complete: (key, offsetUtf16) => {
    const path = key === UNTITLED ? null : key;
    return invoke("complete", { path, offsetUtf16, explicit: true });
  },
  caughtUp: engineCaughtUp,
  textOf: async (key) => openDoc(key) ?? Text.of((await readText(key)).split("\n")),
  isCurrent: (d) => Boolean(diagnosticsByKey.get(diagKey(d))?.includes(d)),
  project: () =>
    project.kind === "folder" ? { files: projectPaths(), nameOf, texts: typstTexts } : null,
  async apply(key, doc, { changes }) {
    // Where the changes go was worked out for this text.
    const now = openDoc(key);
    if (now && !now.eq(doc)) return false;
    await changeFiles(new Map([[key, changes]]), { userEvent: "input.fix" });
    view.focus();
    return true;
  },
  failed: () => flashStatus(TRY_AGAIN),
});

const tables = createTables({
  view,
  button: document.getElementById("btn-table"),
  invoke,
  say: flashStatus,
});

/** The text of a file that's open, as it is now. */
const openDoc = (key) => (key === syncKey() ? view.state : buffers.get(key)?.state)?.doc;

/** The project's files, relative to it. */
const projectPaths = () => project.files.filter((f) => !f.is_dir).map((f) => f.rel_path);

/** What a file of the project is called in it, or null for one that's not in there. */
const nameOf = (key) => project.files.find((f) => f.path === key)?.rel_path ?? null;

/** What's in the project's Typst files, by their paths in it. */
async function typstTexts(most = 500) {
  const files = project.files.filter((f) => !f.is_dir && isTypst(f.path)).slice(0, most);
  const read = async ({ path, rel_path }) => {
    const text = openDoc(path)?.toString() ?? (await readText(path).catch(() => ""));
    return [rel_path, text];
  };
  return new Map(await Promise.all(files.map(read)));
}

/** Does something about the problem at the cursor, or goes to the next one. */
async function fixProblem() {
  const key = syncKey();
  const { head } = view.state.selection.main;
  const line = view.state.doc.lineAt(head);
  const apart = (d) => Math.max(d.from - head, head - (d.to ?? d.from), 0);
  const here = (diagnosticsByKey.get(key) ?? [])
    .filter((d) => d.from <= line.to && (d.to ?? d.from) >= line.from)
    .sort((a, b) => apart(a) - apart(b));
  if (!here.length) return stepProblem(1);
  for (const problem of here) {
    const fixes = await fixer.fixesOf(problem, key);
    if (!fixes.length) continue;
    const items = fixes.map((fix) => ({ label: fix.title, value: fix }));
    const fix =
      fixes.length > 1 ? await quickPick({ placeholder: problem.message, items }) : fixes[0];
    if (fix && (await fix.run())) flashStatus(fix.title);
    return;
  }
  const isBusy = !(await engineCaughtUp(0));
  flashStatus(
    isBusy ? "Galley is still busy with the text." : "There's no quick fix for this one.",
  );
}

function renderErrorBox(list) {
  const errors = list.filter((d) => d.severity === "error");
  errorBoxEl.classList.add("has-diagnostics");
  errorBoxEl.replaceChildren(
    ...errors.map((d) => {
      const item = document.createElement("div");
      item.className = "diag-item";
      const where = document.createElement("span");
      where.className = "diag-where";
      where.textContent = d.file ? `${d.file}${d.line ? `:${d.line}:${d.column}` : ""}` : "—";
      const message = document.createElement("div");
      message.className = "diag-message";
      message.textContent = d.message;
      item.append(where, message);
      for (const hint of d.hints) {
        const h = document.createElement("div");
        h.className = "diag-hint";
        h.textContent = `Hint: ${hint}`;
        item.appendChild(h);
      }
      if (diagKey(d) && d.from != null) {
        item.append(fixer.buttons(d, diagKey(d)));
        item.classList.add("is-link");
        item.title = "Go to the error";
        item.addEventListener("click", () => goToDiagnostic(d));
      }
      return item;
    }),
  );
  errorBoxEl.hidden = errors.length === 0;
}

/** What the text at `pos` leads to: an address (`url`), or a `file` of the project. */
function leadsTo(state, pos) {
  const link = linkAt(state, pos);
  if (!link || link.url) return link;
  const here = nameOf(activePath);
  const path = here && resolvePath(link.written, here);
  const file = path && project.files.find((f) => !f.is_dir && f.rel_path === path);
  return file ? { ...link, file } : null;
}

async function showFile({ path, name }) {
  if (IMAGE_FILE.test(path)) {
    showSidebarTab("images");
    return resources.show(path);
  }
  if (!isText(path) && !isTypst(path)) return flashStatus(`Galley can't show ${name}.`);
  places.leave();
  await loadFileIntoView(path);
}

/** Goes to what the text at `pos` leads to, or where the name there is defined. */
async function goToDefinition(pos = view.state.selection.main.head) {
  const { url, file } = leadsTo(view.state, pos) ?? {};
  if (url) return followLink(url);
  if (file) return showFile(file);
  const found = await language.definition(pos);
  if (found === undefined) flashStatus(STILL_READING);
  else if (!found) flashStatus("There's no definition to go to here.");
  else if (found.kind === "builtin") flashStatus("That's part of Typst itself.");
  else if (found.kind === "package") flashStatus(`That's defined in ${found.name}.`);
  else
    await goToPlace({ path: found.path, offset: fromEngine(found.path ?? UNTITLED, found.offset) });
}

/** Goes to `offset` of the file at `path` (null for the untitled document). */
async function goToPlace({ path, offset }) {
  places.leave();
  if (path && path !== activePath && !(await loadFileIntoView(path))) return;
  goTo(offset);
}

/** The project file at `path` as it's named in the project. */
const relativePath = (path) =>
  project.files.find((f) => f.path === path)?.rel_path ?? (path ? fileName(path) : "");

// The selections before they grew, to go back through.
let grown = [];

let growing = false; // one at a time, however long the key is held

async function growSelection() {
  if (growing) return;
  growing = true;
  const { state } = view;
  const { selection } = state;
  let ranges;
  try {
    ranges = await invoke("grow_selection", {
      text: state.doc.toString(),
      ranges: selection.ranges.map(({ from, to }) => [from, to]),
    });
  } catch {
    return;
  } finally {
    growing = false;
  }
  if (view.state.doc !== state.doc || !view.state.selection.eq(selection)) return;
  const next = EditorSelection.create(
    ranges.map(([from, to]) => EditorSelection.range(from, to)),
    selection.mainIndex,
  );
  if (next.eq(selection)) return;
  if (!grown.at(-1)?.after.eq(selection) || grown.at(-1).doc !== state.doc) grown = [];
  grown.push({ doc: state.doc, before: selection, after: next });
  view.dispatch({ selection: next, userEvent: "select" });
}

function shrinkSelection() {
  const last = grown.pop();
  if (last?.doc !== view.state.doc || !last.after.eq(view.state.selection))
    return void (grown = []);
  view.dispatch({ selection: last.before, userEvent: "select" });
}

const TRY_AGAIN = "The text changed meanwhile. Try again.";
const STILL_READING = "The document is still being compiled. Try again in a moment.";

/** Lists everywhere the name or label at the cursor is used, to go to one. */
async function findUses() {
  const found = await language.uses(view.state.selection.main.head);
  if (!found) return flashStatus(found === null ? "There's no name or label here." : STILL_READING);
  if (!found.uses.length) return flashStatus(`Nothing in the project defines “${found.name}”.`);
  const use = await pickUse(found, relativePath);
  if (use) goToPlace({ path: use.path, offset: fromEngine(use.path ?? UNTITLED, use.from) });
}

/** Lists what the project's files say is still to be done, this one's first. */
async function chooseTodo() {
  const here = todosIn(getDocText(view)).map((it) => ({ ...it, path: activePath }));
  const texts = project.kind === "folder" ? await typstTexts(5000) : new Map();
  const elsewhere = project.files
    .filter(({ path, rel_path }) => path !== activePath && texts.has(rel_path))
    .flatMap(({ path, rel_path }) => todosIn(texts.get(rel_path)).map((it) => ({ ...it, path })));
  const todos = isTypst(activePath ?? ".typ") ? [...here, ...elsewhere] : elsewhere;
  if (!todos.length) return flashStatus("There's no TODO in a comment here.");
  const todo = await pickTodo(todos, relativePath);
  if (todo) goToPlace({ path: todo.path, offset: todo.from });
}

/** Gives the name or label at the cursor another name, in every file that uses it. */
async function renameUses() {
  const at = view.state.selection.main.head;
  const found = await language.uses(at);
  if (!found) return flashStatus(found === null ? "There's no name or label here." : STILL_READING);
  if (found.fixed) {
    const message = `“${found.name}” can't be renamed.`;
    return ask({ message, detail: found.fixed, buttons: ["OK"] });
  }
  const done = await askNewName(found, async (to) => {
    const changes = await language.rename(at, to);
    return changeFiles(Map.groupBy(changes, ({ path }) => path ?? UNTITLED));
  });
  view.focus();
  const n = new Set(found.uses.map(({ path }) => path)).size;
  if (done) flashStatus(`Renamed ${found.name}${n > 1 ? ` in ${n} files` : ""}`);
}

// Where jumps set off from, to go back to.
const places = createPlaces({
  here: () => project.kind && { path: activePath, offset: view.state.selection.main.head },
  async go({ path, offset }) {
    if (path !== activePath && !(await loadFileIntoView(path))) return;
    goTo(offset);
  },
});

async function goToLine() {
  const { doc, selection } = view.state;
  const at = await askLine({ line: doc.lineAt(selection.main.head).number, lines: doc.lines });
  if (!at) return;
  places.leave();
  const line = view.state.doc.line(Math.min(at.line, view.state.doc.lines));
  goTo(Math.min(line.to, line.from + Math.max(0, at.column - 1)));
}

async function goToDiagnostic(d) {
  places.leave();
  if (!d.untitled && d.path !== activePath) {
    if (!(await loadFileIntoView(d.path))) return;
  }
  // What's wrong is in the source, and often nowhere on a page.
  if (isPage()) setEditorMode("source");
  goTo(d.from);
}

// Live compiling hits half-typed markup constantly, so only surface a compile
// error once it persists. The last good preview stays up in the meantime.
let compileErrorTimer = null;
function showCompileError(diagnostics) {
  clearTimeout(compileErrorTimer);
  compileErrorTimer = setTimeout(
    () => {
      setDiagnostics(diagnostics);
      renderErrorBox(diagnostics);
      const n = diagnostics.filter((d) => d.severity === "error").length;
      lastCompileStatus = n > 1 ? `${n} errors` : "Compile error";
      compileFailed = true;
      statusEl.textContent = lastCompileStatus;
      statusEl.classList.add("error");
      if (isPage()) pageEditor.uncover();
      // On the page it's over what someone is writing, who may just have stopped to
      // think.
    },
    isPage() ? 1000 : 400,
  );
}

function clearError() {
  clearTimeout(compileErrorTimer);
  errorBoxEl.hidden = true;
  errorBoxEl.replaceChildren();
  compileFailed = false;
  statusEl.classList.remove("error");
}

/* =====================================================================
   Compile pipeline
   --------------------------------------------------------------------- */

// Compile as soon as possible rather than after a typing pause, so the preview
// keeps up while typing. Edits that land mid-compile are folded into a single
// follow-up run by triggerCompile(); the short delay batches keystroke bursts.
//
// The phone waits longer while the preview isn't showing, and then for a pause:
// nothing is lost by it, and the battery lasts.
function scheduleCompile() {
  // On the page there's nothing to see until it's compiled.
  if (isPage()) {
    compileNow();
    return;
  }
  const delay = hooks.compileDelay?.() ?? 16;
  if (compileTimer && delay <= 16) return;
  clearTimeout(compileTimer);
  compileTimer = setTimeout(compileNow, delay);
}

function compileNow() {
  clearTimeout(compileTimer);
  compileTimer = null;
  return triggerCompile();
}

async function triggerCompile() {
  if (!project.kind) return;
  if (compiling) {
    needsRecompile = true;
    return;
  }
  clearTimeout(pauseTimer);
  compiling = true;
  previewBehind = false;
  statusEl.classList.add("working");
  try {
    await compile();
  } finally {
    compiling = false;
    statusEl.classList.remove("working");
    scheduleCounts();
    scheduleDocumentOutline();
    // Whoever has a question about the text goes before the next compile,
    // which can take a while in a long document.
    if (textWaiters.size) sendText();
    else if (needsRecompile) {
      needsRecompile = false;
      queueMicrotask(triggerCompile);
    } else if (cursorSyncPending) {
      syncPreviewToCursor();
    }
  }
}

// After typing, the preview follows at once, once there's a pause, or only
// when the file is saved.
const PAUSE = 800;
let pauseTimer = null;

function compileEdit() {
  // On the pages, that's where what's typed shows.
  if (settings.previewUpdate === "typing" || isPage()) return scheduleCompile();
  previewBehind = true;
  clearTimeout(pauseTimer);
  if (settings.previewUpdate === "pause") pauseTimer = setTimeout(scheduleCompile, PAUSE);
  scheduleCounts();
}

// Whether edits are waiting to be compiled on purpose.
let previewBehind = false;

// Those waiting for the engine to have the text as it is in the editor, each a
// function to call with whether it does.
const textWaiters = new Set();

const tellTextWaiters = () => {
  for (const tell of [...textWaiters]) tell(!hasUnsentEdits());
};

/** Gives the engine what's been typed, to compile later. */
async function sendText() {
  if (compiling) return; // once that's done
  compiling = true;
  try {
    // More may be typed while it's on its way. That goes too, as long as anyone
    // is waiting: each of them gives up after a while.
    do {
      if (!hasUnsentEdits()) break;
      previewCurrent = false;
      previewBehind = true;
      await exchange({ textOnly: true });
    } while (textWaiters.size);
  } catch (e) {
    console.warn("sending the text failed:", e);
    for (const sync of syncByFile.values()) sync.hash = null;
  } finally {
    compiling = false;
    tellTextWaiters();
    if (needsRecompile) {
      needsRecompile = false;
      scheduleCompile(); // after what was waited for has been asked
    } else if (cursorSyncPending) syncPreviewToCursor();
  }
}

const compileOptions = () => ({ ...project.options, fonts: project.fonts });

/** The folder imports resolve from: the project's, or the lone file's. */
function compileRoot() {
  if (project.kind === "folder") return project.root;
  if (project.kind === "file" && activePath) return dirName(activePath);
  return null;
}

// In a project, the preview shows the main file, or else the document that the open
// file is part of, with its edits in place; a file that's part of none previews on
// its own.
function previewTarget() {
  if (project.kind !== "folder" || !project.entry) return activePath;
  if (!activePath || activePath === project.entry) return project.entry;
  if (!isTypst(activePath)) {
    return previewSources?.has(activePath) ? previewedPath : project.entry;
  }
  if (partOf.path === activePath && partOf.documents.length) return partOf.documents[0];
  if (entrySources === null || entrySources.has(activePath)) return project.entry;
  return activePath;
}

/** Finds out which documents the open file may be part of. */
async function findDocuments() {
  while (partOf.path !== activePath || partOf.outdated) {
    const started = session;
    const path = activePath;
    partOf.outdated = false;
    const documents = await documentsOf(path);
    if (started !== session) return;
    if (path === activePath) partOf = { path, documents, outdated: partOf.outdated };
  }
}

async function documentsOf(path) {
  const { entry } = project;
  if (project.kind !== "folder" || !path || path === entry || !isTypst(path)) return [];
  // Going from a chapter to the style it's in, the same document stays.
  if (previewSources?.has(path) && previewedPath !== path && nameOf(previewedPath)) {
    return [previewedPath];
  }
  if (entrySources?.has(path)) return [entry];
  const name = nameOf(path);
  if (!name) return [];
  const texts = await typstTexts(5000);
  const pathOf = new Map(project.files.map((f) => [f.rel_path, f.path]));
  const documents = documentsWith(name, texts).map((it) => pathOf.get(it));
  if (documents.includes(entry)) return [entry, ...documents.filter((it) => it !== entry)];
  // It's a document itself, unless one of them includes files by names that can't be told.
  if (!documents.length && ![...texts.values()].some(includesUnknown)) return [path];
  return documents;
}

/** After another file than the open one changed: that may include it now. */
function lookForDocuments() {
  const [document] = partOf.documents;
  if (!document || document === partOf.path || !nameOf(document)) partOf.outdated = true;
}

/** For when files moved, or others are out: what's part of what is to be found out again. */
function forgetDocuments() {
  entrySources = null;
  previewSources = null;
  partOf = { path: null, documents: [], outdated: false };
}

function changeSetToPatches(cs) {
  const out = [];
  cs.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    out.push({ from: fromA, to: toA, insert: inserted.toString() });
  });
  return out;
}

// The open files' edits since the engine last saw them: patches when it has a
// base to apply them to, the full text otherwise.
function collectFileUpdates() {
  const files = [];
  const activeKey = syncKey();
  for (const [key, sync] of syncByFile) {
    const doc = key === activeKey ? view.state.doc : buffers.get(key)?.state.doc;
    if (!doc) continue;
    const path = key === UNTITLED ? null : key;
    if (sync.hash === null) {
      files.push({ path, fullSource: doc.toString() });
    } else if (!sync.pending.empty) {
      files.push({ path, patches: changeSetToPatches(sync.pending), baseHash: sync.hash });
    } else {
      continue;
    }
    sync.pending = ChangeSet.empty(doc.length);
  }
  return files;
}

function applyHashes(result) {
  for (const { path, hash } of result.hashes) {
    const sync = syncByFile.get(path ?? UNTITLED);
    if (sync) sync.hash = hash;
  }
  for (const path of result.resync) {
    const sync = syncByFile.get(path ?? UNTITLED);
    if (sync) sync.hash = null;
  }
}

/**
 * Sends the open files' edits and compiles, or not with `textOnly`. Resolves to
 * the engine's result, or null when another project was opened meanwhile.
 */
async function exchange({ textOnly = false } = {}) {
  const started = session;
  let result;
  // A second time in full, if patches turned out not to fit.
  for (let attempt = 0; attempt < 2; attempt++) {
    const files = collectFileUpdates();
    const edits = trackEdits();
    try {
      const request = {
        session,
        root: compileRoot(),
        entry: previewTarget(),
        files,
        options: compileOptions(),
        fit: hooks.fit?.() ?? null, // on the phone, a screen to lay it out for
        textOnly,
      };
      result =
        isPage() && !textOnly
          ? await pageEditor.compile(request, activePath)
          : await invoke("compile_typst", request);
    } finally {
      edits.stop();
    }
    if (started !== session) return null;
    for (const d of result.diagnostics) {
      if (d.from != null) d.from = edits.at(diagKey(d), d.from);
      if (d.to != null) d.to = edits.at(diagKey(d), d.to);
    }
    applyHashes(result);
    if (!result.resync.length) break;
  }
  return result;
}

async function compile() {
  const started = session;
  await findDocuments();
  if (started !== session) return;
  const path = activePath;
  const target = previewTarget();
  let result;
  try {
    result = await exchange();
    if (!result) return;
  } catch (e) {
    if (started !== session) return;
    // The engine may or may not have taken the edits; start from full text.
    for (const sync of syncByFile.values()) sync.hash = null;
    previewCurrent = false;
    setError(String(e));
    return;
  }
  previewCurrent = result.success && !result.resync.length;
  if (result.resync.length) return; // the next edit tries again
  // Before anything else, as someone is waiting for this.
  if (result.views && isPage()) {
    if (result.success) renderPages(result.pages, false);
    pageEditor.show(result);
  }

  const entryCompiled = project.kind === "folder" && target === project.entry;
  if (result.success) {
    // Where the preview was says nothing about another document.
    const isOther = previewedPath !== undefined && previewedPath !== target;
    if (isOther) {
      cursorSyncPending = true;
      openedPath = path;
    }
    previewedPath = target;
    previewSources = new Set(result.sources);
    if (entryCompiled) entrySources = previewSources;
    // The open file turned out not to be part of that: preview the next document it
    // may be part of, or else the file on its own.
    if (partOf.path === path && partOf.documents[0] === target && !previewSources.has(path)) {
      partOf.documents.shift();
    }
    if (path === activePath && previewTarget() !== target) scheduleCompile();
    noteLanguage(result.language);
    arrange.invalidate();
    drawPagesSoon(result, isOther);
    noteUsedImages(result.sources);
    if (isVisual()) refreshVisual(view);
    clearError();
    setDiagnostics(result.diagnostics);
    const n = result.pages.length;
    if (!result.fitted) pageCount = n;
    const warnings = result.diagnostics.length;
    const t = result.timing;
    if (import.meta.env.DEV && t) {
      console.log(
        `compile: apply=${t.apply_ms}ms compile=${t.compile_ms}ms pages=${t.pages_ms}ms total=${t.total_ms}ms`,
      );
    }
    lastCompileStatus =
      `${n} page${n === 1 ? "" : "s"} · ${t ? t.total_ms : "?"} ms` +
      (warnings ? ` · ${warnings} warning${warnings === 1 ? "" : "s"}` : "");
    if (!flashStatus.timer) statusEl.textContent = lastCompileStatus;
    updatePreviewTarget();
    if (!result.fitted && (entryCompiled || project.kind === "file")) noteThumbnail(result.pages);
  } else {
    noteLanguage(project.language ?? null); // it can't be told
    showCompileError(result.diagnostics);
  }
}

/* =====================================================================
   Preview target
   --------------------------------------------------------------------- */

const previewTargetEl = document.getElementById("preview-target");

function updatePreviewTarget() {
  if (!previewTargetEl) return;
  const other = project.kind === "folder" && previewedPath && previewedPath !== project.entry;
  const standalone = other && (previewedPath === activePath || !previewSources?.has(activePath));
  previewTargetEl.textContent =
    project.kind && previewedPath !== undefined ? fileName(previewedPath) : "";
  previewTargetEl.classList.toggle("is-standalone", Boolean(standalone));
  previewTargetEl.title = standalone
    ? `${fileName(project.entry)} doesn't include this file, so it previews on its own.`
    : project.kind === "folder" && activePath !== previewedPath
      ? `The whole document, from ${fileName(previewedPath ?? project.entry)}, with ${fileName(activePath)} in it.`
      : "";
  popOut.setTitle([previewTargetEl.textContent, "Preview"].filter(Boolean).join(" – "));
}

/* =====================================================================
   Thumbnails for the projects screen
   --------------------------------------------------------------------- */

// The project's first page, saved when it changes, at most every 20 s, and
// once more when the project closes.
const thumb = { latest: null, saved: null, at: 0 };

function noteThumbnail(pages) {
  if (!project.id || !pages.length) return;
  thumb.latest = pages[0].hash;
  if (thumb.latest !== thumb.saved && (thumb.saved === null || Date.now() - thumb.at > 20000)) {
    saveThumbnail();
  }
}

function saveThumbnail() {
  if (!project.id || !thumb.latest || thumb.latest === thumb.saved) return Promise.resolve();
  thumb.saved = thumb.latest;
  thumb.at = Date.now();
  return projects.thumbnail(project.id, thumb.latest).catch((e) => console.warn("thumbnail:", e));
}

/* =====================================================================
   The pages from last time
   --------------------------------------------------------------------- */

/** Keeps what the preview shows, to show it at once when the project opens again. */
async function saveLastPages() {
  const documents = [project.entry ?? activePath, partOf.documents[0]];
  const whole = previewedPath !== undefined && documents.includes(previewedPath);
  if (!project.id || !whole || !previewEl.children.length || !previewScrollEl.clientHeight) return;
  const slots = [...previewEl.children];
  const shown = {
    request: { root: compileRoot(), entry: previewedPath, options: compileOptions() },
    pages: slots.map(({ dataset }) => ({
      hash: dataset.hash,
      width_pt: Number(dataset.vbWidth),
      height_pt: Number(dataset.vbHeight),
    })),
    place: previewPlace(),
    images: slots.filter((slot) => nearPages.has(slot)).map((slot) => wantedImage(slot).split("/").pop()), // prettier-ignore
  };
  await projects.saveLastPages(project.id, shown).catch((e) => console.warn("last pages:", e));
}

/** Shows what `last` was kept of the project, until it's compiled. */
function showLastPages(last) {
  const compiled = previewedPath !== undefined;
  if (!last || compiled || last.request?.entry !== previewTarget()) return;
  renderPages(last.pages);
  returnToPlace(last.place);
}

/* =====================================================================
   Preview pages
   --------------------------------------------------------------------- */

/** The window the preview is in: this one, or its own. */
const previewWindow = () => previewEl.ownerDocument.defaultView;

let pagesToDraw = null; // from the last compile, in the next frame

function drawPagesSoon(result, fromTop) {
  if (!pagesToDraw) previewWindow().requestAnimationFrame(drawPages);
  pagesToDraw = { result, session, fromTop: fromTop || pagesToDraw?.fromTop };
}

function drawPages() {
  const next = pagesToDraw;
  pagesToDraw = null;
  if (next?.session !== session) return;
  hooks.pagesComing?.(next.result);
  renderPages(next.result.pages);
  if (next.fromTop) previewScrollEl.scrollTop = 0;
  arrange.compiled();
  previewFind.refresh();
  hooks.pagesChanged?.();
}

// Pages are shown as PNGs rasterized by the engine (the `galley-page:`
// protocol) at the exact device-pixel width they're displayed at. The browser
// decodes those off its main thread and scrolling just moves pixels; inline or
// <img> SVG instead meant parsing, styling and painting thousands of glyph
// elements on the main thread, which stalled typing and scrolling.
function pageImageWidth() {
  return Math.round(BASE_PAGE_WIDTH * (zoomPercent / 100) * previewWindow().devicePixelRatio);
}

// Only pages on or near screen get an image, a few at a time and nearest
// first. A long document can have hundreds of pages, and an edit that touches
// all of them (a style change, say) would otherwise rasterize every one. Pages
// far off screen let their images go; any page gets its current image once
// it's scrolled to.
const PAGE_LOADS = 4;
const nearPages = new Set();
let pageLoads = 0;

let nearObserver = null;
let keepObserver = null;

// A window's observers report when it draws, so they're made anew when the
// preview goes to another.
function observePages() {
  nearObserver?.disconnect();
  keepObserver?.disconnect();
  const { IntersectionObserver } = previewWindow();
  nearObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) nearPages.add(entry.target);
        else nearPages.delete(entry.target);
      }
      loadPageImages();
    },
    { root: previewScrollEl, rootMargin: "100% 0px" },
  );
  keepObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) if (!entry.isIntersecting) releasePageImage(entry.target);
    },
    { root: previewScrollEl, rootMargin: "400% 0px" },
  );
  for (const slot of previewEl.children) {
    nearObserver.observe(slot);
    keepObserver.observe(slot);
  }
}
observePages();

const wantedImage = (slot) => pageImageUrl(`${slot.dataset.hash}-${pageImageWidth()}.png`);

function needsImage(slot) {
  if (!slot.dataset.hash || slot.dataset.loading) return false;
  const url = wantedImage(slot);
  return slot.dataset.shown !== url && slot.dataset.failed !== url;
}

// Starts on the pages nearest the middle of the preview, up to PAGE_LOADS at once.
function loadPageImages() {
  if (pageLoads >= PAGE_LOADS && !isPage()) return;
  const view = previewScrollEl.getBoundingClientRect();
  const distance = (slot) => {
    const r = slot.getBoundingClientRect();
    return Math.max(0, r.top - view.bottom, view.top - r.bottom);
  };
  const waiting = [...nearPages]
    .filter((slot) => isPage() || needsImage(slot))
    .map((slot) => [distance(slot), slot])
    .sort((a, b) => a[0] - b[0]);
  if (isPage()) return pageEditor.load(waiting.map(([, slot]) => slot));
  for (const [, slot] of waiting.slice(0, PAGE_LOADS - pageLoads)) loadPageImage(slot);
}

function loadPageImage(slot) {
  const url = wantedImage(slot);
  slot.dataset.loading = url;
  pageLoads++;
  const img = previewEl.ownerDocument.createElement("img"); // decoded for that window
  img.alt = "";
  img.draggable = false;
  img.src = url;
  // Swap only once decoded so edits never flash an empty page. On failure (the
  // page was superseded by a newer compile) the current image stays.
  img
    .decode()
    .then(
      () => {
        if (slot.dataset.loading !== url) return; // let go of meanwhile
        slot.querySelector("img")?.remove();
        slot.prepend(img);
        slot.dataset.shown = url;
      },
      () => {
        if (slot.dataset.loading === url) slot.dataset.failed = url;
      },
    )
    .finally(() => {
      if (slot.dataset.loading === url) delete slot.dataset.loading;
      pageLoads--;
      loadPageImages();
    });
}

function releasePageImage(slot) {
  pageEditor.release(slot);
  if (!slot.dataset.shown && !slot.dataset.loading) return;
  slot.querySelector("img")?.remove();
  delete slot.dataset.shown;
  delete slot.dataset.loading;
}

function addPageSlot() {
  const slot = document.createElement("div");
  slot.className = "page";
  previewEl.appendChild(slot);
  nearObserver.observe(slot);
  keepObserver.observe(slot);
}

function removePageSlot(slot) {
  nearObserver.unobserve(slot);
  keepObserver.unobserve(slot);
  nearPages.delete(slot);
  pageEditor.release(slot);
  slot.remove();
}

function clearPreview() {
  arrange.clear();
  previewFind.close();
  for (const slot of [...previewEl.children]) removePageSlot(slot);
  pageHashByIndex = [];
  pageCount = 0;
  pageList.show([]);
}

function renderPages(pages, load = true) {
  while (previewEl.children.length > pages.length) removePageSlot(previewEl.lastChild);
  while (previewEl.children.length < pages.length) addPageSlot();

  for (let i = 0; i < pages.length; i++) {
    const { hash, width_pt, height_pt } = pages[i];
    const slot = previewEl.children[i];
    delete slot.dataset.failed; // there may be an image now
    if (pageHashByIndex[i] === hash) continue;
    pageHashByIndex[i] = hash;
    // Page size in pt, for click-to-jump and to reserve the page's height
    // before its image arrives.
    slot.dataset.vbWidth = width_pt;
    slot.dataset.vbHeight = height_pt;
    slot.style.aspectRatio = `${width_pt} / ${height_pt}`;
    slot.dataset.hash = hash;
  }
  pageHashByIndex.length = pages.length;
  pageList.show(pages);
  if (load) loadPageImages();
  schedulePageNumber();
  presenter.refresh();
}

// The zoom or pixel ratio changed: pages on screen get images at the new size.
// Until they arrive the old ones are scaled by CSS, so zooming stays responsive.
let pageImagesTimer = null;
function refreshPageImages() {
  clearTimeout(pageImagesTimer);
  pageImagesTimer = setTimeout(loadPageImages, 120);
}

// Moving the window to a screen with a different scale changes the pixel
// ratio; re-rasterize so pages stay sharp.
let pixelRatio = null;
function watchPixelRatio() {
  const win = previewWindow();
  pixelRatio?.removeEventListener("change", pixelRatioChanged);
  pixelRatio = win.matchMedia(`(resolution: ${win.devicePixelRatio}dppx)`);
  pixelRatio.addEventListener("change", pixelRatioChanged);
}
function pixelRatioChanged() {
  refreshPageImages();
  watchPixelRatio();
}
watchPixelRatio();

/* =====================================================================
   Preview follows the cursor
   --------------------------------------------------------------------- */

// When the cursor moves (or text is typed) somewhere the preview isn't
// showing, the preview scrolls there. It asks the engine once the compile
// that includes the latest edits is done, so the position is current.
let cursorSyncTimer = null;
let cursorSyncPending = false;
let openedPath = null; // the file that was just opened, until the preview has gone there

let cursorSyncGeneration = 0;

function scheduleCursorSync() {
  clearTimeout(cursorSyncTimer);
  if (!settings.followCursor) return;
  cursorSyncTimer = setTimeout(() => {
    cursorSyncPending = true;
    syncPreviewToCursor();
  }, 120);
}

// Scrolling the preview by hand wins over a sync that hasn't happened yet.
function cancelCursorSync() {
  clearTimeout(cursorSyncTimer);
  cursorSyncPending = false;
  cursorSyncGeneration++;
}
for (const type of ["wheel", "pointerdown", "touchstart", "keydown"]) {
  previewScrollEl.addEventListener(type, cancelCursorSync, { passive: true });
}

async function syncPreviewToCursor() {
  const isShown = isPage() && pageEditor.showsCursor();
  const other = activePath && !isTypst(activePath);
  if (!project.kind || isShown || !previewShown() || other) {
    cursorSyncPending = false;
    return;
  }
  // Retried when the compile in progress (or about to start) finishes.
  if (compiling || compileTimer || previewBehind || !getSyncState().pending.empty) return;
  if (previewedPath !== previewTarget()) return;
  cursorSyncPending = false;
  const path = activePath;
  const justOpened = openedPath === path && path !== previewedPath;
  openedPath = null;
  const generation = cursorSyncGeneration;
  const { head } = view.state.selection.main;
  let positions;
  const cursor = isVisual() ? cursorOffset(view) : head;
  for (const offsetUtf16 of [cursor, ...(hooks.near?.(head) ?? [])]) {
    try {
      positions = await invoke("jump_from_cursor", { path, offsetUtf16 });
    } catch {
      return;
    }
    if (path !== activePath || generation !== cursorSyncGeneration) return;
    if (positions.length) break;
  }
  let mark = !isPage();
  if (!positions.length && justOpened) {
    positions = await firstPlace(path, cursor);
    if (path !== activePath || generation !== cursorSyncGeneration) return;
    mark = false; // that's not where the cursor is
  }
  if (!positions.length) return;
  // After the pages the positions are on, which are shown in a frame of their own.
  requestAnimationFrame(() => {
    if (generation !== cursorSyncGeneration) return;
    revealInPreview(nearestToView(positions), { onlyIfHidden: true, mark });
  });
}

/**
 * Where the text after `cursor` is on the pages. A chapter starts with a comment or its
 * imports, which are on none. What a file of styles defines is no place to go to.
 */
async function firstPlace(path, offsetUtf16) {
  const places = await invoke("places_around", { path, offsetUtf16 }).catch(() => []);
  const next = places.at(-1);
  if (!next || path !== activePath) return [];
  const between = view.state.sliceDoc(offsetUtf16, next.offset_utf16);
  return /^\s*#let\b/m.test(between) ? [] : [{ ...next, x: 0 }]; // only up or down
}

// The occurrence (text in a header repeats on every page) nearest what's on
// screen.
function nearestToView(positions) {
  const mid = previewScrollEl.getBoundingClientRect();
  const centre = mid.top + mid.height / 2;
  const dist = (p) => {
    const slot = previewEl.children[p.page];
    if (!slot) return Infinity;
    const r = slot.getBoundingClientRect();
    return Math.abs(r.top + (p.y / Number(slot.dataset.vbHeight)) * r.height - centre);
  };
  return positions.reduce((a, b) => (dist(b) < dist(a) ? b : a));
}

/**
 * Scrolls the preview to `pos` (`{ page, x, y, size }`, in points, `y` the
 * baseline) and marks it. With `onlyIfHidden`, leaves it alone if it's
 * already in view.
 */
function revealInPreview(pos, { onlyIfHidden = false, mark = true } = {}) {
  const slot = previewEl.children[pos.page];
  const size = pos.size ?? 11;
  const box = [pos.x, pos.y - size, 0, size * 1.3];
  if (!scrollPreviewTo(slot, box, { onlyIfHidden }) || !mark) return;
  const marker = document.createElement("div");
  marker.className = "sync-marker";
  marker.style.left = `${(pos.x / Number(slot.dataset.vbWidth)) * 100}%`;
  marker.style.top = `${(box[1] / Number(slot.dataset.vbHeight)) * 100}%`;
  marker.style.height = `${((size * 1.25) / Number(slot.dataset.vbHeight)) * 100}%`;
  slot.appendChild(marker);
  setTimeout(() => marker.remove(), 1500);
}

/**
 * Scrolls the preview to a part of a page, `[x, y, width, height]` in points. False if
 * there's no such page, or, with `onlyIfHidden`, if it's in view already.
 */
function scrollPreviewTo(slot, [left, y, width, height], { onlyIfHidden = false } = {}) {
  const w = Number(slot?.dataset.vbWidth);
  if (!w) return false;
  const page = slot.getBoundingClientRect();
  const viewport = previewScrollEl.getBoundingClientRect();
  const scale = page.width / w;
  const top = page.top - viewport.top + y * scale;
  const bottom = top + height * scale;
  const x = page.left - viewport.left + left * scale;
  if (hooks.reveal?.({ top, bottom, x })) return false;
  const margin = 24;
  const hidden =
    top < margin ||
    bottom > previewScrollEl.clientHeight - margin ||
    x < 0 ||
    x + width * scale > previewScrollEl.clientWidth;
  if (onlyIfHidden && !hidden) return false;
  previewScrollEl.scrollTop += top - previewScrollEl.clientHeight / 3;
  if (x < 0 || x + width * scale > previewScrollEl.clientWidth) {
    previewScrollEl.scrollLeft += x - previewScrollEl.clientWidth / 2;
  }
  return true;
}

/* ----- Scrolling along with the text ----- */

createScrollAlong({
  view,
  wanted: () =>
    settings.scrollTogether &&
    !isPage() &&
    project.kind &&
    previewShown() &&
    !compiling && // it would have to wait, and be too late
    (!activePath || isTypst(activePath)) &&
    previewedPath === previewTarget(),
  placesAround: (offsetUtf16) => invoke("places_around", { path: activePath, offsetUtf16 }),
  // A title page or an outline comes before the first text.
  atStart() {
    if (activePath !== previewedPath) return false;
    cancelCursorSync();
    previewScrollEl.scrollTop = 0;
    return true;
  },
  show(places, { between, height }) {
    const [top, bottom] = places.map(({ page, y, size }) => {
      const slot = previewEl.children[page];
      const box = slot?.getBoundingClientRect();
      return box && box.top + ((y - size) / Number(slot.dataset.vbHeight)) * box.height;
    });
    if (top === undefined || bottom === undefined) return; // pages that aren't shown yet
    cancelCursorSync();
    const at = previewScrollEl.getBoundingClientRect().top + height * previewScrollEl.clientHeight;
    previewScrollEl.scrollTop += top + (bottom - top) * between - at;
  },
});

/* ----- Finding text on the pages ----- */

const previewFind = createPreviewFind({
  pane: previewPaneEl,
  pages: previewEl,
  find: (query) => invoke("find_in_pages", { query }),
  reveal: (page, box) => scrollPreviewTo(previewEl.children[page], box, { onlyIfHidden: true }),
  // The top of what's in view.
  place() {
    const { top } = previewScrollEl.getBoundingClientRect();
    const page = Math.max(
      0,
      [...previewEl.children].findIndex((it) => it.getBoundingClientRect().bottom > top),
    );
    const slot = previewEl.children[page];
    const rect = slot?.getBoundingClientRect();
    if (!rect?.height) return { page: 0, y: 0 };
    return { page, y: ((top - rect.top) / rect.height) * Number(slot.dataset.vbHeight) };
  },
  onClose() {
    if (viewMode !== "preview" && !popOut.isOut) view.focus();
  },
});

/** Whether finding something is about the pages: they're all there is, or what's in use. */
function usingPreview() {
  if (isPage()) return false; // the pages are the text
  if (popOut.isOut) return previewWindow().document.hasFocus();
  const alone = viewMode === "preview" && !focusMode;
  return alone || previewPaneEl.contains(document.activeElement);
}

function findInPreview() {
  if (isPage()) return openFind(view);
  if (!previewShown()) setViewMode("both");
  if (popOut.isOut) previewWindow().focus();
  previewFind.open();
}

/* =====================================================================
   Projects: opening, closing, recents
   --------------------------------------------------------------------- */

const ENTRY_FILE_CANDIDATES = ["main.typ", "book.typ", "index.typ"];

const home = createHome({
  openProject: (record) => openRecord(record),
  openAt: (record, place) => openAt(record, place),
  openFolder: () => openFolder(),
  openFile: () => openFile(),
  openScratch: () => openScratch(),
  cloneProject: () => cloneProject(),
  goBack: () => goBack(),
  projectMenu: isPhone ? (record) => hooks.projectMenu?.(record) : null,
  settings,
});

/** Opens a recents record; the project that's already open is just shown again. */
function openRecord(record) {
  if (project.kind && record.id === project.id) return goBack();
  return record.kind === "file" ? openLoneFile(record.id) : openFolderProject(record.id);
}

/** Opens a record with something in one of its files pointed out. */
async function openAt(record, { path, offset, found }) {
  await openRecord(record);
  if (project.id !== record.id) return;
  if (path !== activePath && !(await loadFileIntoView(path))) return;
  if (viewMode === "preview") applyViewMode("editor");
  goTo(offset);
  const { length } = view.state.doc; // of the file, which may have changed since
  const to = Math.min(length, offset + found.length);
  view.dispatch({ effects: pointOut({ from: Math.min(length, offset), to }) });
}

// Per-project view state, saved to the project's recents record.
let stateTimer = null;

function saveProjectState() {
  if (!project.id) return;
  clearTimeout(stateTimer);
  stateTimer = setTimeout(flushProjectState, 300);
}

const MAX_CURSORS = 100;

/** Where the cursor is in each open file, and was in the ones opened before. */
function cursorPlaces() {
  const places = new Map(Object.entries(project.cursors));
  for (const [path, buf] of buffers) {
    const { head } = (path === activePath ? view.state : buf.state).selection.main;
    places.delete(path); // to put it last, as the most recent
    if (head) places.set(path, head);
  }
  return Object.fromEntries([...places].slice(-MAX_CURSORS));
}

function flushProjectState() {
  clearTimeout(stateTimer);
  if (!project.id) return;
  projects
    .update(project.id, {
      state: {
        activePath,
        collapsed: Array.from(project.collapsed),
        cursors: cursorPlaces(),
        zoom: zooms.single,
        spreadZoom: zooms.spread,
        pageLayout,
        editorWidth: panes.sizes.width,
        editorHeight: panes.sizes.height,
        viewMode,
        fit: fits.single,
        spreadFit: fits.spread,
        exported: exporting.last,
        options: project.options,
        goal: project.goal,
        spelling: project.spelling,
        language: project.language,
        tabs: project.tabs,
        ...hooks.projectState?.(),
      },
    })
    .catch((e) => console.warn("saving project state failed:", e));
}

function restoreViewState(state = {}) {
  panes.restore({ width: state.editorWidth, height: state.editorHeight });
  const modes = ["editor", "both", "preview"];
  applyViewMode(modes.includes(state.viewMode) ? state.viewMode : isPhone ? "editor" : "both");
  zooms.single = typeof state.zoom === "number" ? state.zoom : 100;
  zooms.spread = typeof state.spreadZoom === "number" ? state.spreadZoom : null;
  fits.single = FITS.includes(state.fit) ? state.fit : null;
  fits.spread = FITS.includes(state.spreadFit) ? state.spreadFit : null;
  exporting.restore(state.exported);
  // Projects saved before there were paired spreads have `spreads: true`.
  const layout = PAGE_LAYOUTS.includes(state.pageLayout)
    ? state.pageLayout
    : state.spreads === true
      ? "spread"
      : "single";
  setPageLayout(layout, { keepPlace: false });
  hooks.stateRestored?.(state);
}

/** Forgets the open project's files and preview, leaving an empty editor. */
function resetWorkspace() {
  cancelAutosave();
  clearTimeout(scratchTimer);
  keeper.reset();
  // What the projects screen shows for the project being left: where it was
  // left off, and its latest first page.
  flushProjectState();
  saveThumbnail();
  hooks.closing?.();
  saveLastPages();
  buffers.clear();
  syncByFile.clear();
  session++;
  diagnosticsByKey = new Map();
  clearError();
  clearPreview();
  forgetDocuments();
  previewedPath = undefined;
  previewCurrent = false;
  previewBehind = false;
  clearTimeout(pauseTimer);
  usedImages = new Set();
  places.clear();
  recentFiles = [];
  searchPanel.clear();
  documentOutline = null;
  statusLine.problems(0, 0);
  statusLine.words();
  statusLine.page(0, 0);
  activePath = null;
  dirty = false;
  lastCompileStatus = "";
  cursorSyncPending = false;
  Object.assign(project, {
    kind: null,
    id: null,
    root: null,
    files: [],
    collapsed: new Set(),
    cursors: {},
    fonts: [],
    options: projectOptions(),
    goal: 0,
    spelling: projectSpelling(),
    language: undefined,
    tabs: [],
    entry: null,
    missingEntry: null,
  });
  Object.assign(thumb, { latest: null, saved: null, at: 0 });
  view.setState(newEditorState(""));
  pageEditor.reset();
  resources.setFiles([], null);
}

/** Shows the workspace (rather than the projects screen) once a project is open. */
function showWorkspace() {
  document.body.classList.remove("booting");
  home.hide();
  renderFileTree();
  showProjectImages();
  updateStatus();
  cursorMoved();
  updatePreviewTarget();
  renderOutline();
  applySpelling();
  triggerCompile();
  git.projectChanged();
  hooks.shown?.("project");
}

function showHome() {
  document.body.classList.remove("booting");
  home.show();
  hooks.shown?.("home");
}

// Picks which file to open first when a folder is loaded. Prefers a few
// well-known top-level names, then any .typ at the root, then any .typ anywhere.
function pickInitialFile(files) {
  for (const candidate of ENTRY_FILE_CANDIDATES) {
    const hit = files.find((f) => !f.is_dir && f.rel_path === candidate);
    if (hit) return hit.path;
  }
  const rootTyp = files.find(
    (f) => !f.is_dir && !f.rel_path.includes("/") && f.rel_path.endsWith(".typ"),
  );
  if (rootTyp) return rootTyp.path;
  const anyTyp = files.find((f) => !f.is_dir && f.rel_path.endsWith(".typ"));
  return anyTyp ? anyTyp.path : null;
}

function setProjectFiles(files) {
  project.files = files;
  const fonts = files.filter((f) => !f.is_dir && /\.(ttf|otf|ttc|otc)$/i.test(f.name));
  project.fonts = fonts.map(({ path, modified }) => ({ path, modified }));
}

async function refreshProjectFiles() {
  if (project.kind !== "folder") return;
  try {
    setProjectFiles(await invoke("list_project_files", { root: project.root }));
  } catch (e) {
    setError("List failed: " + e);
    setProjectFiles([]);
  }
  renderFileTree();
  showProjectImages();
}

async function openFolder() {
  const selected = await open({ multiple: false, directory: true });
  if (selected) await openFolderProject(selected);
}

/**
 * Opens a folder as the project, with `preferredActive` (or the file open
 * when it was last closed) in the editor. Resolves to whether it opened.
 */
async function openFolderProject(root, preferredActive = null, { quiet = false } = {}) {
  const leave = await settleUnsaved();
  if (!leave) return false;
  const last = projects.lastPages(root);
  let files;
  try {
    files = await invoke("list_project_files", { root });
  } catch (e) {
    if (!quiet) alertError(`Couldn't open ${fileName(root)}.`, e);
    return false;
  }
  if (!pickInitialFile(files)) {
    if (quiet) return false;
    const create = await ask({
      message: `${fileName(root)} has no Typst files.`,
      detail: "Create main.typ in it to start a project there?",
      confirm: "Create main.typ",
      cancel: "Cancel",
    });
    if (!create) return false;
    try {
      await invoke("write_file_text", {
        path: `${root.replace(/[\\/]$/, "")}/main.typ`,
        content: "= Untitled\n",
      });
      files = await invoke("list_project_files", { root });
    } catch (e) {
      alertError("Couldn't create main.typ.", e);
      return false;
    }
  }

  const record = await projects.open({ kind: "folder", path: root });
  await leave();
  resetWorkspace();
  const has = (p) => p && files.some((f) => f.path === p && !f.is_dir);
  project.kind = "folder";
  project.id = root;
  project.root = root;
  setProjectFiles(files);
  project.collapsed = new Set(record.state?.collapsed ?? []);
  project.cursors = record.state?.cursors ?? {};
  project.options = projectOptions(record.state?.options);
  project.goal = record.state?.goal || 0;
  project.spelling = projectSpelling(record.state?.spelling);
  project.language = record.state?.language;
  project.entry = has(record.entry) ? record.entry : pickInitialFile(files);
  project.tabs = (record.state?.tabs ?? []).filter(has);
  closedTabs = [];
  unlisted.clear();
  restoreViewState(record.state);
  watch(root);

  const target = [preferredActive, record.state?.activePath].find(has) ?? project.entry;
  await loadFileIntoView(target, { isInitial: true });
  await findDocuments();
  cursorSyncPending = true;
  showWorkspace();
  showLastPages(await last);
  saveProjectState();
  offerUnsaved();
  return true;
}

/** Copies a repository from a server, and opens it. */
async function cloneProject() {
  try {
    const root = await askClone();
    if (typeof root === "string") await openFolderProject(root);
  } catch (e) {
    alertError("Couldn't clone the repository.", e.message ?? e);
  }
}

async function openFile() {
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Typst", extensions: ["typ"] }],
  });
  if (selected) await openLoneFile(selected);
}

/** Opens one .typ file on its own (its imports resolve from its folder). */
async function openLoneFile(path, { quiet = false } = {}) {
  const leave = await settleUnsaved();
  if (!leave) return false;
  let content;
  try {
    content = await invoke("read_file_text", { path });
  } catch (e) {
    if (!quiet) alertError(`Couldn't open ${fileName(path)}.`, e);
    return false;
  }
  const last = projects.lastPages(path);
  const record = await projects.open({ kind: "file", path });
  await leave();
  resetWorkspace();
  project.kind = "file";
  project.id = path;
  project.cursors = record.state?.cursors ?? {};
  project.options = projectOptions(record.state?.options);
  project.goal = record.state?.goal || 0;
  project.spelling = projectSpelling(record.state?.spelling);
  project.language = record.state?.language;
  const buf = addBuffer(path, content);
  activePath = path;
  view.setState(buf.state);
  pageEditor.reset();
  switchEditor();
  view.dispatch({ effects: scrollToCursor(buf.state) });
  restoreViewState(record.state);
  hooks.fileShown?.(path);
  // A lone file's imports resolve from its folder, so that's what to watch.
  watch(dirName(path));
  cursorSyncPending = true;
  showWorkspace();
  showLastPages(await last);
  offerUnsaved();
  return true;
}

/* ----- Text that wasn't saved when Galley was last there ----- */

/** The text of an open file as it is now. */
const openText = (path) => (path === activePath ? view : buffers.get(path)).state.doc;

const keeper = createKeeper({
  unsaved: () =>
    unsavedFiles().map((path) => ({
      path,
      text: openText(path),
      crlf: buffers.get(path)?.crlf,
    })),
  store: {
    keep: (path, text, crlf) => projects.keepUnsaved(path, text, { crlf, project: project.id }),
    drop: projects.dropUnsaved,
  },
});

/** Offers what was written in the project but not saved, before a crash. */
async function offerUnsaved() {
  const started = session;
  const lost = [];
  for (const copy of await projects.lostText(project.id).catch(() => [])) {
    const now = copy.exists ? await readText(copy.path).catch(() => null) : null;
    if (now === copy.text) projects.forgetLost([copy.id]);
    else lost.push({ ...copy, unreadable: copy.exists && now === null });
  }
  if (session !== started || !lost.length) return;
  const state = ({ exists, changed, unreadable }) => {
    if (!exists) return ", and the file is gone";
    if (unreadable) return ", and the file can't be read as text now";
    return changed ? ", and the file was changed since" : "";
  };
  const choice = await ask({
    message: `Galley closed before ${
      lost.length === 1 ? `${fileName(lost[0].path)} was` : `${lost.length} files were`
    } saved.`,
    detail: [
      ...lost.map((each) => `${fileName(each.path)}: written ${timeAgo(each.at)}${state(each)}`),
      "",
      "The text was kept. If you restore it, you can still undo that.",
    ].join("\n"),
    buttons: ["Restore", "Discard"],
    cancelId: 0,
  });
  // Unanswered, it's asked again the next time.
  if (session !== started) return;
  if (choice === 1) return projects.forgetLost(lost.map(({ id }) => id));
  const restored = [];
  for (const copy of lost) {
    if (await restoreText(copy)) restored.push(copy.id);
    if (session !== started) return;
  }
  if (lost.some(({ exists }) => !exists)) await refreshProjectFiles();
  // What's in the editor now isn't saved either: there's a copy of that first.
  if (await keeper.look()) projects.forgetLost(restored);
}

/** Puts text that was lost back in its file, to be saved as usual; whether it's there. */
async function restoreText({ path, text, crlf, exists }) {
  const content = asOnDisk({ crlf }, text);
  try {
    if (exists) {
      await ensureBuffer(path);
      const changes = textChanges(openText(path).toString(), text);
      return await changeFiles(new Map([[path, changes]]), { userEvent: "input.restore" });
    }
    await invoke("create_file", { path, content });
    return true;
  } catch (e) {
    console.warn("restoring in place failed:", e);
  }
  // It can't be read, or it came back in the meantime.
  const beside = path.replace(/(\.[^./\\]+)?$/, " (restored)$1");
  try {
    await invoke("create_file", { path: beside, content });
    await refreshProjectFiles();
    flashStatus(`The text is in ${fileName(beside)}`);
    return true;
  } catch (e) {
    const detail = `${e.message ?? e}\n\nIt's still kept, and offered again the next time.`;
    alertError(`Couldn't restore ${fileName(path)}.`, detail);
    return false;
  }
}

// The scratch document's text is kept here, so it's there again next time.
const SCRATCH_KEY = "galley.scratch.v1";
let scratchTimer = null;

/** Keeps the scratch document as it is now; false if there's no room for it. */
function keepScratch() {
  clearTimeout(scratchTimer);
  try {
    const text = getDocText(view);
    if (text.trim() && text !== DEFAULT_DOC) localStorage.setItem(SCRATCH_KEY, text);
    else localStorage.removeItem(SCRATCH_KEY);
    return true;
  } catch {
    return false;
  }
}

/** An untitled document to try things in; nothing is saved unless asked. */
async function openScratch() {
  const leave = await settleUnsaved();
  if (!leave) return;
  await leave();
  resetWorkspace();
  project.kind = "scratch";
  view.setState(newEditorState(localStorage.getItem(SCRATCH_KEY) ?? DEFAULT_DOC));
  pageEditor.reset();
  switchEditor();
  trackSync(UNTITLED, view.state.doc.length);
  watch(null);
  projects.close();
  restoreViewState({});
  showWorkspace();
}

/**
 * Shows the projects screen over the open project, which stays open (unsaved
 * text, undo history and all) until another one is opened in its place.
 */
async function goHome() {
  if (!project.kind || home.visible) return;
  setFocusMode(false);
  flushProjectState();
  saveLastPages();
  await saveThumbnail();
  const name = project.kind === "file" ? fileName(project.id) : projectName();
  home.show({ open: { id: project.id ?? UNTITLED, name } });
  hooks.shown?.("home");
}

/** Back from the projects screen to the project open underneath. */
function goBack() {
  if (!project.kind || !home.visible) return;
  home.hide();
  if (!isPhone) view.focus(); // there, that brings up the keyboard
  hooks.shown?.("project");
}

function hasUnsaved() {
  if (project.kind === "scratch") return dirty;
  if (dirty) return true;
  for (const [path, buf] of buffers) if (path !== activePath && buf.dirty) return true;
  return false;
}

/**
 * Sees to what isn't saved before the project is left, asking if need be. Null if it
 * isn't to be left; otherwise a function to call right before it is, which lets go of
 * the copies there are (see keep-unsaved.js). Until then they stay: something else may
 * still go wrong.
 */
async function settleUnsaved() {
  const settled = await saveOrAsk();
  if (!settled) return null;
  return async () => {
    // Closed though some couldn't be saved, copies of those stay, with the last of it.
    if (settled !== "discard" && hasUnsaved()) await keeper.look();
    else await keeper.forget();
  };
}

async function saveOrAsk() {
  if (!project.kind || !hasUnsaved()) return true;
  if (project.kind === "scratch") {
    if (keepScratch()) return true;
    const choice = await ask({
      message: "Save the scratch document?",
      detail: "It's too long to be kept without, so its text is lost otherwise.",
      buttons: ["Save As…", "Don't Save", "Cancel"],
    });
    if (choice === 0) return saveFileAs();
    return choice === 1;
  }
  if (!settings.autosave) {
    const unsaved = unsavedFiles();
    const choice = await ask({
      message:
        unsaved.length === 1
          ? `Save changes to ${fileName(unsaved[0])}?`
          : `Save changes to ${unsaved.length} files?`,
      detail: "Your changes are lost if you don't save them.",
      buttons: ["Save", "Don't Save", "Cancel"],
    });
    if (choice !== 0) return choice === 1 && "discard";
  }
  if (await saveAll()) return true;
  return ask({
    message: "Some files couldn't be saved.",
    detail: unsavedFiles().map(fileName).join(", "),
    confirm: "Close Anyway",
    cancel: "Cancel",
  });
}

/** Opens the file at `path`, holding `content`, with the cursor where it was last time. */
function addBuffer(path, content) {
  let state = newEditorState(withoutMark(content), path);
  const cursor = project.cursors[path];
  if (cursor) {
    state = state.update({ selection: { anchor: Math.min(cursor, state.doc.length) } }).state;
  }
  const buf = { state, dirty: false, diskText: content, crlf: hasCrlf(content) };
  buffers.set(path, buf);
  trackSync(path, buf.state.doc.length);
  return buf;
}

function scrollToCursor(state) {
  const { head } = state.selection.main;
  // The margin is for the space above the first line.
  return EditorView.scrollIntoView(head, head ? { y: "center" } : { y: "start", yMargin: 60 });
}

async function ensureBuffer(path) {
  if (buffers.has(path)) return buffers.get(path);
  const content = await invoke("read_file_text", { path });
  if (buffers.has(path)) return buffers.get(path); // loaded meanwhile
  return addBuffer(path, content);
}

let loadToken = 0;

/** Shows `path` in the editor; resolves to whether it did. */
async function loadFileIntoView(path, opts = {}) {
  const token = ++loadToken;
  const previousPath = activePath;
  if (activePath && buffers.has(activePath)) buffers.get(activePath).state = view.state;
  // Flush the debounce timer and persist the previous file before switching —
  // otherwise the pending timer would fire against the new activePath.
  cancelAutosave();
  if (previousPath && dirty) autosaveBuffer(previousPath);
  let buf;
  try {
    buf = await ensureBuffer(path);
  } catch (e) {
    setError("Open failed: " + e);
    return false;
  }
  if (token !== loadToken) return false; // another file was picked meanwhile
  if (activePath && buffers.has(activePath)) {
    Object.assign(buffers.get(activePath), { state: view.state, scroll: view.scrollSnapshot() });
  }
  activePath = path;
  view.setState(buf.state);
  pageEditor.reset();
  switchEditor();
  // Where it was, or else at the cursor: not where the file before it was.
  view.dispatch({ effects: buf.scroll ?? scrollToCursor(buf.state) });
  if (hasTabs()) project.tabs = withTab(project.tabs, path, previousPath);
  if (project.kind === "folder" && !project.files.some((f) => f.path === path)) unlisted.add(path);
  recentFiles = [path, ...recentFiles.filter((other) => other !== path)].slice(0, 30);
  dirty = buf.dirty;
  refreshEditorDiagnostics();
  hooks.fileShown?.(path);
  cursorMoved();
  if (!opts.isInitial) {
    cursorSyncPending = true;
    openedPath = path;
    saveProjectState();
    renderFileTree();
    updateStatus();
    scheduleOutline();
    triggerCompile();
  }
  return true;
}

/* =====================================================================
   Saving
   --------------------------------------------------------------------- */

/** Resolves to whether it saved. */
async function saveFileAs() {
  const path = await save({
    defaultPath:
      activePath || (project.kind === "folder" ? `${project.root}/untitled.typ` : "untitled.typ"),
    filters: [{ name: "Typst", extensions: ["typ"] }],
  });
  if (!path) return false;
  return writeCurrent(path);
}

// Not where what's at the end of a line may mean something, as in Markdown and in a table
// with tabs between its cells.
const canTidy = (path) => isTypst(path) || /\.(?:bib|json|toml|ya?ml|xml|css)$/i.test(path);

async function saveFile() {
  if (!project.kind) return false;
  if (!activePath) return saveFileAs();
  // Something half written can't be formatted, but it can be saved.
  if (settings.formatOnSave && isTypst(activePath)) await formatText().catch(() => {});
  if (settings.tidyOnSave && canTidy(activePath)) tidyLines(view);
  return writeCurrent(activePath);
}

/**
 * Formats the open file, or only what's selected; resolves to whether that
 * changed anything. Rejects if it has syntax errors.
 */
async function formatText({ selected = false } = {}) {
  const state = view.state;
  const { from, to, empty } = state.selection.main;
  const text = state.doc.toString();
  const formatted = await invoke("format_text", {
    text,
    range: selected && !empty ? [from, to] : null,
    width: settings.formatWidth,
    indent: settings.tabSize,
    wrap: settings.formatWrap,
  });
  if (view.state.doc !== state.doc) return false; // written in since
  const before = text.slice(formatted.from, formatted.to);
  const changes = textChanges(before, formatted.text).map((change) => ({
    from: change.from + formatted.from,
    to: change.to + formatted.from,
    insert: change.insert,
  }));
  if (changes.length) {
    view.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "format" });
  }
  return changes.length > 0;
}

async function formatDocument() {
  if (activePath && !isTypst(activePath)) return flashStatus("Only Typst files can be formatted.");
  const selected = !view.state.selection.main.empty;
  try {
    const changed = await formatText({ selected });
    flashStatus(changed ? "Formatted." : "It's formatted already.");
  } catch (e) {
    flashStatus(`It can't be formatted: ${String(e.message ?? e).toLowerCase()}.`);
  }
}

// Saving under a new name moves the open text to that file: its buffer,
// undo history and sync state go along.
function rekeyActive(path, content) {
  const state = view.state;
  buffers.delete(activePath ?? "");
  syncByFile.delete(syncKey());
  buffers.set(path, { state, dirty: false, diskText: content });
  activePath = path;
  dirty = false;
  // The engine still has the old file's text; start the open files over.
  restartSync();
  trackSync(path, state.doc.length);
}

/** Writes the editor's text to `path`; resolves to whether it did. */
async function writeCurrent(path) {
  const content = getDocText(view);
  const isNew = path !== activePath;
  const buf = isNew ? null : buffers.get(path);
  // Recorded before writing, so the watcher never takes this save for an
  // outside edit.
  const previousDiskText = buf?.diskText;
  const written = asOnDisk(buf, content);
  if (buf) buf.diskText = written;
  try {
    await invoke("write_file_text", { path, content: written, keep: settings.fileHistory });
  } catch (e) {
    if (buf) buf.diskText = previousDiskText;
    setError("Save failed: " + e);
    return false;
  }

  if (!isNew) {
    // Only clear dirty if the user hasn't typed since we captured the content —
    // otherwise we'd silently mark unsaved changes as saved.
    if (getDocText(view) === content) {
      dirty = false;
      if (buf) buf.dirty = false;
    }
    keeper.saved();
    renderFileTree();
  } else if (project.kind === "folder" && !isInside(path, project.root)) {
    // Saved outside the project: carry on with it as a lone file.
    if (activePath && buffers.has(activePath)) buffers.get(activePath).dirty = false;
    dirty = false;
    await openLoneFile(path);
    return true;
  } else {
    rekeyActive(path, content);
    keeper.saved();
    if (project.kind === "folder") {
      await refreshProjectFiles();
      saveProjectState();
    } else {
      // A scratch or lone file saved under a new name is now that file.
      if (project.kind === "scratch") localStorage.removeItem(SCRATCH_KEY);
      const record = await projects.open({ kind: "file", path });
      project.kind = "file";
      project.id = record.id;
      thumb.saved = null;
      watch(dirName(path));
      renderFileTree();
    }
  }
  flashStatus(`Saved ${fileName(path)}`);
  triggerCompile();
  exporting.saved();
  return true;
}

/* =====================================================================
   Autosave
   --------------------------------------------------------------------- */

let autosaveTimer = null;
const autosaveInFlight = new Set(); // paths currently being written
const autosaveQueued = new Set(); // paths needing another pass after the current write

function scheduleAutosave() {
  if (!settings.autosave) return;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    autosaveBuffer(activePath);
  }, settings.autosaveDelay);
}

function cancelAutosave() {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
}

async function autosaveBuffer(path) {
  if (!settings.autosave || (await saveBuffer(path))) return true;
  // Said once, and not again until it was saved in between.
  const buf = buffers.get(path);
  if (buf && !buf.toldUnsaved) {
    buf.toldUnsaved = true;
    const detail = `${buf.saveError}\n\nGalley tries again whenever you type or save.`;
    alertError(`${fileName(path)} couldn't be saved.`, detail);
  }
  return false;
}

// Saves `path`'s buffer to disk; resolves to whether it's saved. Reads
// content synchronously up to the `invoke` call so it can be safely called
// fire-and-forget right before switching files — the post-await checks
// re-validate the active state.
async function saveBuffer(path) {
  if (!path) return true;
  const buf = buffers.get(path);
  if (!buf) return true;
  const startedActive = path === activePath;
  // For the active buffer, the editor view holds the latest content; otherwise
  // `loadFileIntoView` has already mirrored view → buf.state on its way out.
  const content = startedActive ? getDocText(view) : buf.state.doc.toString();
  const wasDirty = startedActive ? dirty : buf.dirty;
  if (!wasDirty) return true;
  if (autosaveInFlight.has(path)) {
    autosaveQueued.add(path);
    return true;
  }
  autosaveInFlight.add(path);
  const previousDiskText = buf.diskText;
  buf.diskText = asOnDisk(buf, content); // before writing; see writeCurrent
  try {
    const keep = settings.fileHistory;
    await invoke("write_file_text", { path, content: buf.diskText, keep });
    buf.saveError = null;
    const buf2 = buffers.get(path);
    if (!buf2) return true;
    const nowActive = path === activePath;
    buf2.toldUnsaved = false;
    if (nowActive) {
      if (getDocText(view) === content) {
        dirty = false;
        buf2.dirty = false;
        updateStatus();
        if (previewBehind) triggerCompile();
      }
    } else if (buf2.state.doc.toString() === content) {
      buf2.dirty = false;
    }
    keeper.saved();
    renderFileTree();
    return true;
  } catch (e) {
    buf.diskText = previousDiskText;
    buf.saveError = e;
    return false;
  } finally {
    autosaveInFlight.delete(path);
    if (autosaveQueued.delete(path)) {
      // More edits arrived during the write — kick off another pass.
      saveBuffer(path);
    }
  }
}

/* =====================================================================
   Outside changes
   --------------------------------------------------------------------- */

// Files changed by another editor, git or a script. Open files take the new
// content (after asking, if they have unsaved edits), and the preview
// recompiles since the document may import what changed.

// The smallest single edit turning `a` into `b`, so a reload leaves the cursor
// and undo history alone outside the part that changed. Never splits a
// surrogate pair.
function diffText(a, b) {
  const isLow = (s, i) => (s.charCodeAt(i) & 0xfc00) === 0xdc00;
  let from = 0;
  const max = Math.min(a.length, b.length);
  while (from < max && a.charCodeAt(from) === b.charCodeAt(from)) from++;
  if (from > 0 && (isLow(a, from) || isLow(b, from))) from--;
  let endA = a.length;
  let endB = b.length;
  while (endA > from && endB > from && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  if (endA < a.length && isLow(a, endA)) {
    endA++;
    endB++;
  }
  return { from, to: endA, insert: b.slice(from, endB) };
}

/** A file's text as the editor and the engine have it, so offsets in it hold there. */
async function readText(path) {
  return asEdited(await invoke("read_file_text", { path }));
}

// Some programs on Windows begin a file with this. It's no part of the text, and
// is put back when that's saved.
const BYTE_ORDER_MARK = "\ufeff";
const withoutMark = (text) => (text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text);
const asEdited = (text) => withoutMark(text).replace(/\r\n?/g, "\n");

// A file with Windows' line ends throughout keeps them when it's saved.
const hasCrlf = (text) => text.includes("\r\n") && !/(^|[^\r])\n/.test(text);
const asOnDisk = (buf, text) =>
  (buf?.diskText?.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : "") +
  (buf?.crlf ? text.replaceAll("\n", "\r\n") : text);

/** Makes a template of the project, to start others from (see electron/templates.js). */
async function saveTemplate() {
  const there = await projects.templates();
  await saveAll();
  const saved = await askName({
    title: "Save Project as Template",
    intro: "A copy of its files, for New Project to start from. Its history in Git stays here.",
    value: project.name,
    submit: "Save",
    onSubmit: async (name) => {
      name = name.trim();
      const replace = there.some((it) => it.name === name);
      const sure =
        !replace ||
        (await ask({
          message: `Replace the template "${name}"?`,
          detail: "Projects that were made from it stay as they are.",
          confirm: "Replace",
        }));
      if (!sure) throw new Error("Give it another name then.");
      await projects.addTemplate({ name, entry: project.entry });
      return name;
    },
  });
  if (saved) flashStatus(`New projects can start from "${saved}" now.`);
}

/** Shows what `path` was before, to look at or go back to. */
async function showEarlier(path) {
  const times = await projects.versions(path);
  const buf = buffers.get(path);
  const now = path === activePath ? getDocText(view) : buf?.state.doc.toString();
  const text = now ?? asEdited(await invoke("read_file_text", { path }));
  showHistory({
    name: fileName(path),
    times,
    read: async (at) => asEdited(await projects.versionText(path, at)),
    current: () => text,
    restore: async (earlier, when) => {
      if (path !== activePath) await loadFileIntoView(path);
      if (path !== activePath) return;
      const changes = textChanges(getDocText(view), earlier);
      view.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "input" });
      view.focus(); // so that undoing it works right away
      flashStatus(`${fileName(path)} is as it was on ${when}. Undo to have it back.`);
    },
  });
}

async function reloadBuffer(path) {
  const buf = buffers.get(path);
  if (!buf) return;
  const { diskText } = buf;
  let disk;
  try {
    disk = await invoke("read_file_text", { path });
  } catch {
    return; // Deleted, or caught mid-save; the buffer stays as it is.
  }
  // Our own save, or a touch that changed nothing.
  if (disk === buf.diskText || buffers.get(path) !== buf) return;
  if (buf.diskText !== diskText) return reloadBuffer(path); // saved meanwhile, so that's old
  if (settings.fileHistory) projects.keepReplaced(path, buf.diskText).catch(() => {});
  buf.diskText = disk;
  buf.crlf = hasCrlf(disk);
  const text = asEdited(disk);
  const docText = () => (path === activePath ? getDocText(view) : buf.state.doc.toString());
  if (docText() === text) return;

  if (path === activePath ? dirty : buf.dirty) {
    // Hold autosave while asking, or it would write the edits over the file.
    cancelAutosave();
    const reload = await ask({
      message: `${fileName(path)} changed on disk.`,
      detail: "It also has edits in Galley that aren't saved yet.",
      confirm: "Reload from Disk",
      cancel: "Keep My Edits",
    });
    if (buffers.get(path) !== buf) return;
    if (!reload) {
      // Saving them will replace the file.
      if (path === activePath) scheduleAutosave();
      return;
    }
  }

  const changes = diffText(docText(), text);
  if (path === activePath) {
    view.dispatch({ changes, annotations: fromDisk.of(true) });
    dirty = false;
  } else {
    const tr = buf.state.update({ changes, annotations: fromDisk.of(true) });
    buf.state = tr.state;
    // The engine has this file's previous text; hand it the edit, as if it had
    // been typed.
    noteEdit(path, tr.changes);
    scheduleCompile();
  }
  buf.dirty = false;
  keeper.touch();
  updateStatus();
  renderFileTree();
}

async function applyOutsideChanges({ paths, restructured }) {
  for (const path of paths) await reloadBuffer(path);
  searchPanel.changed(paths);
  if (restructured) await refreshProjectFiles();
  if (paths.some((path) => path !== activePath && isTypst(path))) lookForDocuments();
  // Open files compile from the editor (reloading them already did), but any
  // other file may be something the document imports.
  if (paths.some((p) => !buffers.has(p))) triggerCompile();
  git.refreshSoon();
}

// One batch at a time, so a question about one file can't interleave with the
// next batch.
let outsideChanges = Promise.resolve();
onFilesChanged((change) => {
  outsideChanges = outsideChanges
    .then(() => applyOutsideChanges(change))
    .catch((e) => console.warn("applying outside changes failed:", e));
});

const unsavedFiles = () =>
  [...buffers].filter(([path, buf]) => (path === activePath ? dirty : buf.dirty)).map(([p]) => p);

/** Saves every open file with unsaved edits; resolves to whether all are saved. */
async function saveAll() {
  if (activePath && buffers.has(activePath)) buffers.get(activePath).state = view.state;
  cancelAutosave();
  const until = performance.now() + 15_000; // a network folder may never answer
  for (let attempt = 0; attempt < 3; attempt++) {
    // One that's being written already is written again after that if it needs it.
    while (autosaveInFlight.size) {
      if (performance.now() > until) return false;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const unsaved = unsavedFiles();
    if (!unsaved.length) return true;
    await Promise.all(unsaved.map((path) => saveBuffer(path)));
  }
  return !unsavedFiles().length;
}

/**
 * Runs `fn`, which changes the project's files (switching branches, say), with
 * everything saved before it and the editor held still, so nothing typed in
 * the meantime ends up in the wrong version. Then shows the files as they are.
 */
async function holdProject(fn) {
  const focused = document.activeElement;
  const inert = !splitEl.inert;
  splitEl.inert = previewPaneEl.inert = true;
  try {
    if (!(await saveAll()))
      throw new Error("Some files couldn't be saved, so nothing was changed.");
    return await fn();
  } finally {
    outsideChanges = outsideChanges
      .then(rereadProject)
      .catch((e) => console.warn("rereading the project failed:", e));
    await outsideChanges;
    if (inert) splitEl.inert = previewPaneEl.inert = false;
    if (inert && splitEl.contains(focused) && !dialogOpen()) focused.focus();
  }
}

/**
 * After another program moved the project to another commit or branch: files
 * that were open may not be in this one. (`onFilesChanged` sees to the rest.)
 */
function projectMoved() {
  outsideChanges = outsideChanges
    .then(async () => {
      if (project.kind !== "folder") return;
      await refreshProjectFiles();
      const there = new Set(project.files.map((f) => f.path));
      const missing = (path) => isInside(path, project.root) && !there.has(path);
      if (there.has(project.missingEntry) || [...buffers.keys()].some(missing)) {
        await rereadProject();
      }
    })
    .catch((e) => console.warn("rereading the project failed:", e));
}

/** Brings the open files and the file tree in line with what's on disk. */
async function rereadProject() {
  if (project.kind !== "folder") return;
  await refreshProjectFiles();
  const gone = [];
  for (const path of [...buffers.keys()]) {
    const there = await invoke("read_file_text", { path }).then(
      () => true,
      () => false,
    );
    if (there) await reloadBuffer(path);
    else if (!(path === activePath ? dirty : buffers.get(path)?.dirty)) gone.push(path);
  }

  // The main file may only be on some branches. Another one stands in for it
  // until it's back.
  const has = (path) => path && project.files.some((f) => f.path === path && !f.is_dir);
  let back = false;
  if (project.missingEntry && has(project.missingEntry)) {
    back = activePath === project.entry;
    project.entry = project.missingEntry;
    project.missingEntry = null;
  } else if (project.entry && !has(project.entry)) {
    const other = pickInitialFile(project.files);
    if (other) {
      project.missingEntry ??= project.entry;
      project.entry = other;
    }
  }
  forgetDocuments();

  const next = pickInitialFile(project.files) && project.entry;
  // With no Typst file left at all, the last one stays in the editor.
  if (next) {
    for (const path of gone) {
      buffers.delete(path);
      syncByFile.delete(path);
      if (path === activePath) {
        activePath = null;
        dirty = false;
      }
    }
    if (gone.length) restartSync();
    if (!activePath || back) await loadFileIntoView(next);
  }
  renderFileTree();
  updateStatus();
  scheduleOutline();
  triggerCompile();
}

// The phone's ways to make, move and trash files; the desktop's are in fileActions.

async function newProjectFile() {
  if (project.kind !== "folder") return;
  const path = await save({
    defaultPath: `${project.root}/untitled.typ`,
    filters: [{ name: "Typst", extensions: ["typ"] }],
  });
  if (!path) return;
  try {
    await invoke("write_file_text", { path, content: "" });
    await refreshProjectFiles();
    await loadFileIntoView(path);
  } catch (e) {
    setError("Create failed: " + e);
  }
}

/**
 * Moves a file of the project to `to`, along with its open text and undo history.
 * `move` does the moving on disk.
 */
async function moveFile(path, to, move) {
  if (!(await saveAll())) throw new Error("The file couldn't be saved first.");
  await move(path, to);
  const wasEntry = project.entry === path;
  const buf = buffers.get(path);
  if (buf) {
    buffers.delete(path);
    syncByFile.delete(path);
    buffers.set(to, buf);
    if (activePath === path) activePath = to;
    restartSync();
  }
  await refreshProjectFiles();
  if (wasEntry) setEntry(to);
  forgetDocuments();
  updateStatus();
  if (activePath === to) hooks.fileShown?.(to);
  triggerCompile();
  saveProjectState();
}

/** Moves a file of the project (not the main one) to the trash; resolves to its id there. */
async function trashFile(path) {
  if (activePath === path) await loadFileIntoView(project.entry);
  buffers.delete(path);
  syncByFile.delete(path);
  const id = await invoke("trash_file", { path });
  restartSync();
  await refreshProjectFiles();
  triggerCompile();
  return id;
}

/** Leaves the project for good, and shows the projects screen. */
function closeProject() {
  resetWorkspace();
  watch(null);
  showHome();
}

/** Makes `path` the file the preview compiles, and remembers it for the project. */
function setEntry(path) {
  if (project.kind !== "folder" || path === project.entry) return;
  project.entry = path;
  project.missingEntry = null;
  forgetDocuments();
  projects.update(project.id, { entry: path });
  thumb.saved = null;
  renderFileTree();
  triggerCompile();
}

/* =====================================================================
   Quick switching: files (Ctrl+P) and projects (Ctrl+R)
   --------------------------------------------------------------------- */

async function pickFile() {
  if (project.kind !== "folder") return;
  const files = project.files.filter((f) => !f.is_dir && isVisibleFile(f.name));
  const path = await quickPick({
    placeholder: "Go to file…",
    items: files.map((f) => ({
      label: f.name,
      detail: f.rel_path.includes("/") ? dirName(f.rel_path) : "",
      value: f.path,
    })),
    match: (item) => (item.detail ? `${item.detail}/${item.label}` : item.label),
    empty: "No file matches",
  });
  if (path) loadFileIntoView(path);
}

/** Goes back to a file from before; `held` is the modifier key held down, if any. */
async function pickRecentFile(held) {
  const byPath = new Map(project.files.map((f) => [f.path, f]));
  const files = [...new Set([activePath, ...recentFiles])]
    .map((path) => byPath.get(path))
    .filter(Boolean);
  if (files.length < 2) return flashStatus("No other file was open yet.");
  const path = await quickPick({
    placeholder: "Go to recent file…",
    items: files.map((f) => ({
      label: f.name,
      detail: f.rel_path.includes("/") ? dirName(f.rel_path) : "",
      value: f.path,
    })),
    selected: files[1].path,
    empty: "No file matches",
    held,
  });
  if (path && path !== activePath) loadFileIntoView(path);
}

async function pickProject() {
  let records = [];
  try {
    records = await projects.list();
  } catch {}
  // From the workspace, the open project isn't worth listing; from the
  // projects screen, picking it goes back to it.
  const inWorkspace = project.kind && !home.visible;
  const choice = await quickPick({
    placeholder: "Open a recent project…",
    items: [
      ...records
        .filter((r) => r.exists && !(inWorkspace && r.id === project.id))
        .map((r) => ({ label: r.name, detail: r.location, value: r })),
      ...(inWorkspace ? [{ label: "All projects…", detail: "", value: "home" }] : []),
    ],
    empty: "No recent project matches",
  });
  if (choice === "home") goHome();
  else if (choice) openRecord(choice);
}

/* =====================================================================
   Export
   --------------------------------------------------------------------- */

/** What's exported is the last compile, so everything typed has to be in it. */
async function exportReady() {
  if (previewBehind || hasUnsentEdits()) scheduleCompile();
  const until = performance.now() + 30_000;
  while ((compiling || compileTimer || needsRecompile) && performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const exporting = createExport({
  popover: (options) => makePopover(exportPanel, exportBtn, options),
  pageCount: () => pageHashByIndex.length,
  source: () => previewedPath ?? activePath,
  session: () => session,
  // What's exported then is what the preview shows, from before the error.
  isBehind: () => !previewCurrent,
  ready: exportReady,
  status(text, { working = false } = {}) {
    if (!working) return flashStatus(text);
    clearTimeout(flashStatus.timer);
    updateStatus(text);
    statusEl.classList.add("working");
  },
  failed(message) {
    updateStatus();
    setError(message);
  },
  changed: saveProjectState,
});

/* =====================================================================
   Toolbar actions
   --------------------------------------------------------------------- */

// Each button's action in the visual editor. What it runs is a command (see `formats`
// below, and `data-command` in index.html).
const FORMATS = {
  "btn-text": "text",
  "btn-h1": "h1",
  "btn-h2": "h2",
  "btn-h3": "h3",
  "btn-bold": "bold",
  "btn-italic": "italic",
  "btn-underline": "underline",
  "btn-strike": "strike",
  "btn-highlight": "highlight",
  "btn-super": "super",
  "btn-sub": "sub",
  "btn-smallcaps": "smallcaps",
  "btn-list": "list",
  "btn-numlist": "numlist",
  "btn-quote": "quote",
  "btn-code": "code",
  "btn-link": "link",
};

for (const button of document.querySelectorAll(
  ":is(.format-bar, .format-menu) button[data-command]",
)) {
  // The text keeps the cursor.
  button.addEventListener("mousedown", (e) => e.preventDefault());
  button.addEventListener("click", closeFormatMenus);
}

function setAlignment(side) {
  if (isVisual()) runAction(view, "align", side);
  else if (side) wrapSelection(view, `#align(${side})[`, "]");
}

function setColor(color) {
  if (isVisual()) runAction(view, "color", color);
  else if (color) wrapSelection(view, `#text(fill: ${color})[`, "]");
}

const formatMenus = ["block", "style", "align", "insert"].map((name) => {
  const button = document.getElementById(`btn-menu-${name}`);
  const panel = document.getElementById(`menu-${name}`);
  const toggle = makePopover(panel, button, {
    onOpen() {
      for (const other of formatMenus) if (other.panel !== panel) other.toggle(false);
      // Under its button, inside the pane.
      const pane = panel.offsetParent.getBoundingClientRect();
      const at = button.getBoundingClientRect();
      const left = Math.min(at.left - pane.left, pane.width - panel.offsetWidth - 8);
      panel.style.left = `${Math.max(8, left)}px`;
      panel.style.top = `${at.bottom - pane.top + 6}px`;
    },
  });
  button.addEventListener("mousedown", (e) => e.preventDefault());
  panel.addEventListener("mousedown", (e) => e.preventDefault());
  return { panel, toggle };
});

function closeFormatMenus() {
  for (const { panel, toggle } of formatMenus) if (!panel.hidden) toggle(false);
}

for (const button of document.querySelectorAll("#menu-align [data-align]")) {
  button.addEventListener("click", () => {
    closeFormatMenus();
    setAlignment(button.dataset.align);
  });
}
for (const button of document.querySelectorAll("#menu-style [data-color]")) {
  button.addEventListener("click", () => {
    closeFormatMenus();
    setColor(button.dataset.color || null);
  });
}

let toolbarFrame = null;

/** Shows which styles the selection has, once the page is next drawn. */
function scheduleToolbar() {
  toolbarFrame ??= requestAnimationFrame(() => {
    toolbarFrame = null;
    const states = isVisual() ? actionStates(view) : {};
    for (const [id, action] of Object.entries(FORMATS)) {
      const button = document.getElementById(id);
      button.classList.toggle("is-active", Boolean(states[action]));
      if (action in states) button.setAttribute("aria-pressed", String(Boolean(states[action])));
      else button.removeAttribute("aria-pressed");
    }
    for (const button of document.querySelectorAll("#menu-align [data-align]")) {
      button.classList.toggle("is-active", (states.align || "") === button.dataset.align);
    }
    const inMenu = ["code", "strike", "highlight", "super", "sub", "smallcaps"];
    const styled = inMenu.some((name) => states[name]);
    document.getElementById("btn-menu-style").classList.toggle("is-on", styled);
    // The menu's button shows which kind of paragraph this is.
    const level = [1, 2, 3].find((n) => states[`h${n}`]);
    const kind = document.getElementById(level ? `btn-h${level}` : "btn-text");
    const now = document.querySelector("#btn-menu-block .now");
    if (now.dataset.kind !== kind.id) {
      now.dataset.kind = kind.id;
      now.replaceChildren(kind.querySelector("svg").cloneNode(true));
    }
  });
}

/* ----- Visual or source ----- */

const editorModeSeg = document.getElementById("editor-mode-seg");
const paneTitleEl = document.querySelector(".preview-pane .pane-title");

/** Puts the text where the mode has it: beside the pages, or on them. */
function showEditorMode() {
  splitEl.classList.toggle("is-page", isPage());
  document.body.classList.toggle("is-page-mode", isPage());
  paneTitleEl.textContent = isPage() ? "Pages" : "Preview";
  const other = activePath !== null && !isTypst(activePath); // which only has its text
  for (const button of editorModeSeg.querySelectorAll("button")) {
    const on = button.dataset.mode === (other ? "source" : settings.editorMode);
    button.disabled = other;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-pressed", String(on));
  }
}

/** Brings the editor in line with the mode that the settings have. */
function switchEditor() {
  showEditorMode();
  applyEditorSettings();
  if (isPage() === pageEditor.active) return;
  if (isPage()) {
    popOut.close(); // there's one pane to show
    previewFind.close();
    arrange.clear();
    pageEditor.start();
  } else {
    pageEditor.stop();
    loadPageImages();
  }
}

function setEditorMode(mode) {
  if (mode === settings.editorMode) return;
  const wasPage = isPage();
  // The same text stays in view.
  const top = wasPage
    ? view.state.selection.main.head
    : view.lineBlockAtHeight(view.scrollDOM.scrollTop).from;
  settings.editorMode = mode;
  saveSettings(settings);
  switchEditor();
  if (isPage()) {
    scheduleCursorSync();
  } else {
    view.dispatch({ effects: EditorView.scrollIntoView(top, { y: wasPage ? "center" : "start" }) });
  }
  view.focus();
}

for (const button of editorModeSeg.querySelectorAll("button")) {
  button.addEventListener("click", () => setEditorMode(button.dataset.mode));
}
showEditorMode();

/** Puts the cursor at `offset`, in the middle of the pane; on a phone the keyboard stays as it was. */
function goTo(offset) {
  if (isVisual()) goToVisual(view, offset);
  else gotoSource(view, offset, { focus: !isPhone });
}

/* =====================================================================
   View-mode segmented control
   --------------------------------------------------------------------- */

let viewMode = "both";
let isKeyInPopOut = false; // while a shortcut that was pressed there is looked at

function applyViewMode(mode) {
  viewMode = mode;
  const here = popOut.isOut || focusMode ? "editor" : mode; // what's in this window
  splitEl.classList.remove("view-both", "view-editor", "view-preview");
  splitEl.classList.add(`view-${here}`);
  for (const btn of viewModeSeg.querySelectorAll("button")) {
    btn.classList.toggle("is-active", btn.dataset.mode === here);
  }
  hooks.modeChanged?.(mode);
}

function setViewMode(mode) {
  setFocusMode(false);
  if (popOut.isOut) {
    if (mode === "editor") return; // it is
    popOut.close();
  }
  applyViewMode(mode);
  saveProjectState();
}

let besideText = "right"; // the side the preview had before it was below

/** Has the preview below the text, or beside it again. */
function togglePreviewBelow() {
  const { previewSide } = settings;
  if (previewSide !== "below") besideText = previewSide;
  settings.previewSide = previewSide === "below" ? besideText : "below";
  applySettings();
  saveSettings(settings);
  setViewMode("both");
}

const previewShown = () =>
  hooks.previewShows?.() ?? (isPage() || popOut.isOut || (viewMode !== "editor" && !focusMode));

/** Leaves only the text on screen (what's hidden is in panels.css), or shows all again. */
function setFocusMode(on) {
  if (on === focusMode) return;
  focusMode = on;
  document.body.classList.toggle("is-focused", on);
  applyViewMode(viewMode);
  applySettings();
  applyEditorSettings();
  view.dispatch({ effects: scrollToCursor(view.state) });
  view.focus();
  const keys = shortcutLabel(commands, "view.focus");
  if (on && keys) flashStatus(`${keys} shows everything again.`);
}

/* =====================================================================
   The preview in a window of its own
   --------------------------------------------------------------------- */

const popOut = createPopOut({
  pane: previewPaneEl,
  moving() {
    presenter.end();
    const place = previewPlace();
    cancelCursorSync();
    return (isOut) => {
      // Frames asked of the window before may never come.
      fitFrame = pageNumberFrame = null;
      drawPages();
      observePages();
      observePreviewSize();
      watchPixelRatio();
      applyViewMode(viewMode);
      previewWindowButton.setAttribute("aria-pressed", String(isOut));
      previewWindowButton.dataset.tip = isOut ? "Beside the editor" : "Own window";
      updatePreviewTarget();
      refitPreview();
      returnToPlace(place);
      loadPageImages();
      if (settings.previewWindow === isOut) return;
      settings.previewWindow = isOut;
      saveSettings(settings);
    };
  },
  onKey(e) {
    isKeyInPopOut = true;
    commands.onKeyDown(e);
    isKeyInPopOut = false;
    // What a command asks is asked in the main window.
    if (e.defaultPrevented) setTimeout(() => dialogOpen() && window.focus(), 50);
  },
  onClick: (e) => runCommandOf(e),
});

async function togglePreviewWindow() {
  if (popOut.isOut) return popOut.close();
  if (viewMode !== "both") setViewMode("both"); // the editor would be nowhere
  if (!(await popOut.open())) flashStatus("The preview's window couldn't be opened.");
}

/* =====================================================================
   Preview zoom — buttons + keyboard shortcuts
   --------------------------------------------------------------------- */

const BASE_PAGE_WIDTH = 720;
const MIN_ZOOM = 20;
const MAX_ZOOM = 500;
let zoomPercent = 100;

// Pages one under another ("single"), or as spreads: facing pages side by
// side, with page 1 on its own as a book's cover ("spread") or paired with
// page 2 ("pairs"). Pages and spreads each keep their own zoom (null: fit
// the pane when first shown), since a spread is twice as wide.
const PAGE_LAYOUTS = ["single", "spread", "pairs"];
let pageLayout = "single";
let spreads = false;
const zooms = { single: 100, spread: null };
// Whether that's to fit the pane's "width" or the whole "page", also when the
// pane changes size.
const FITS = ["width", "page"];
const fits = { single: null, spread: null };
const layoutKey = () => (spreads ? "spread" : "single");
const pageLayoutSeg = document.getElementById("page-layout-seg");

function applyZoom() {
  const w = BASE_PAGE_WIDTH * (zoomPercent / 100);
  previewEl.style.setProperty("--page-width", `${w}px`);
  zoomLevelEl.textContent = `${Math.round(zoomPercent)}%`;
  refreshPageImages();
}

/** Zooms the preview, keeping what's at `at` (the middle, unless given) where it is. */
function setZoom(p, at = previewMiddle(), fit = null) {
  const point = pointInPreview(at);
  zoomPercent = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, p));
  zooms[layoutKey()] = zoomPercent;
  fits[layoutKey()] = fit;
  applyZoom();
  if (point) returnToPoint(point, at);
  saveProjectState();
}

/** Zooms so a page, or a spread, fills the preview's width; false while it's hidden. */
function fitZoom() {
  const gap = spreads ? parseFloat(getComputedStyle(previewEl).columnGap) || 0 : 0;
  const { paddingLeft, paddingRight } = getComputedStyle(previewScrollEl);
  const padding = parseFloat(paddingLeft) + parseFloat(paddingRight);
  const avail = previewScrollEl.clientWidth - padding - gap;
  if (avail <= 0) return false;
  setZoom((avail / (BASE_PAGE_WIDTH * (spreads ? 2 : 1))) * 100, undefined, "width");
  return true;
}

/** Zooms so all of the page showing fits; false while the preview is hidden. */
function fitWholePage() {
  if (!fitZoom()) return false;
  const { vbWidth, vbHeight } = previewEl.children[middlePage()]?.dataset ?? {};
  const avail = previewScrollEl.clientHeight - 40;
  const width = vbHeight ? (avail * vbWidth) / vbHeight : Infinity;
  const page = middlePage();
  setZoom(Math.min(zoomPercent, (width / BASE_PAGE_WIDTH) * 100), undefined, "page");
  // Or two halves of pages may show, rather than one whole one.
  const slot = previewEl.children[page]?.getBoundingClientRect();
  const view = previewScrollEl.getBoundingClientRect();
  if (slot) previewScrollEl.scrollTop += (slot.top + slot.bottom - view.top - view.bottom) / 2;
  return true;
}

// What was made to fit goes on fitting when the pane is another size.
let fitFrame = null;
function refitPreview() {
  const fit = previewEl.children.length ? fits[layoutKey()] : null;
  if (fit === "width") fitZoom();
  else if (fit === "page") fitWholePage();
}

let sizeObserver = null;
function observePreviewSize() {
  sizeObserver?.disconnect();
  sizeObserver = new (previewWindow().ResizeObserver)(() => {
    fitFrame ??= previewWindow().requestAnimationFrame(() => {
      fitFrame = null;
      refitPreview();
    });
  });
  sizeObserver.observe(previewScrollEl);
}
observePreviewSize();

// Ctrl and the wheel, or a pinch (which comes as the same, in small steps).
previewScrollEl.addEventListener(
  "wheel",
  (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const pixels = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL;
    const step = pixels && Math.abs(e.deltaY) < 50 ? -e.deltaY / 100 : -Math.sign(e.deltaY) * 0.1;
    setZoom(zoomPercent * Math.exp(step), { x: e.clientX, y: e.clientY });
  },
  { passive: false },
);

function previewMiddle() {
  const { left, top } = previewScrollEl.getBoundingClientRect();
  return { x: left + previewScrollEl.clientWidth / 2, y: top + previewScrollEl.clientHeight / 2 };
}

/** The page at `y` and how far along it the point is, as fractions of its size. */
function pointInPreview({ x, y }) {
  const index = pageAt(y);
  const r = previewEl.children[index]?.getBoundingClientRect();
  return r?.height ? { index, x: (x - r.left) / r.width, y: (y - r.top) / r.height } : null;
}

/** Scrolls so a point from `pointInPreview` is at `at` again. */
function returnToPoint(point, at) {
  const r = previewEl.children[point.index].getBoundingClientRect();
  previewScrollEl.scrollTop += r.top + point.y * r.height - at.y;
  previewScrollEl.scrollLeft += r.left + point.x * r.width - at.x;
}

// The status line says which page is in the middle of the preview.
let pageNumberFrame = null;
function schedulePageNumber() {
  pageNumberFrame ??= previewWindow().requestAnimationFrame(() => {
    pageNumberFrame = null;
    const number = shownPage();
    statusLine.page(number, previewEl.children.length);
    pageList.at(number);
  });
}
previewScrollEl.addEventListener("scroll", schedulePageNumber, { passive: true });

/** The index of the page at `y` in the window, or of the next one down; -1 for none. */
function pageAt(y) {
  const slots = previewEl.children;
  let low = 0;
  let high = slots.length - 1;
  while (low < high) {
    const at = (low + high) >> 1;
    if (slots[at].getBoundingClientRect().bottom >= y) high = at;
    else low = at + 1;
  }
  return high;
}

const middlePage = () => pageAt(previewMiddle().y);
/**
 * The number of the page being looked at. It's the one at a point that goes down
 * the pane as the preview is scrolled, so that the first and last pages have
 * their turn also when several fit.
 */
function shownPage() {
  const { scrollTop, scrollHeight, clientHeight } = previewScrollEl;
  const along = scrollTop / Math.max(1, scrollHeight - clientHeight);
  return pageAt(previewScrollEl.getBoundingClientRect().top + along * clientHeight) + 1;
}

/** Scrolls the preview to a page, by number. */
function showPage(number) {
  const slot = previewEl.children[number - 1];
  if (!slot) return;
  cancelCursorSync();
  if (!previewShown()) setViewMode("both");
  const view = previewScrollEl.getBoundingClientRect();
  previewScrollEl.scrollTop += slot.getBoundingClientRect().top - view.top - 24;
}

const presenter = createPresenter({
  pages: () =>
    [...previewEl.children].map(({ dataset }) => ({
      hash: dataset.hash,
      width: Number(dataset.vbWidth),
      height: Number(dataset.vbHeight),
    })),
  imageUrl: (hash, width) => pageImageUrl(`${hash}-${width}.png`),
  // Where it was asked for: the preview's window may be on the projector.
  where: () => (previewEl.ownerDocument.hasFocus() ? previewEl.ownerDocument : document),
});

async function present(from = shownPage() - 1) {
  if (!previewEl.children.length) return flashStatus("There are no pages to present yet.");
  const last = await presenter.start(from);
  if (previewShown()) showPage(last + 1);
}

async function goToPage() {
  const pages = previewEl.children.length;
  if (!pages) return;
  const page = await askPage({ page: shownPage(), pages });
  if (page) showPage(page);
}

/** The page at the middle of the preview, and where in it, to keep in view. */
function previewPlace() {
  const index = middlePage();
  const r = previewEl.children[index]?.getBoundingClientRect();
  if (!r?.height) return null;
  const view = previewScrollEl.getBoundingClientRect();
  const at = (view.top + view.height / 2 - r.top) / r.height;
  return { index, at: Math.max(0, Math.min(1, at)) };
}

function returnToPlace(place) {
  const slot = place && previewEl.children[place.index];
  if (!slot) return;
  const view = previewScrollEl.getBoundingClientRect();
  const r = slot.getBoundingClientRect();
  previewScrollEl.scrollTop += r.top + place.at * r.height - (view.top + view.height / 2);
  if (r.left < view.left || r.right > view.right) {
    previewScrollEl.scrollLeft += r.left + r.width / 2 - (view.left + view.width / 2);
  }
}

/** Shows pages one under another or as spreads, keeping the page in view. */
function setPageLayout(layout, { keepPlace = true } = {}) {
  const place = keepPlace ? previewPlace() : null;
  const on = layout !== "single";
  pageLayout = layout;
  spreads = on;
  previewEl.classList.toggle("is-spread", on);
  previewEl.classList.toggle("is-paired", layout === "pairs");
  for (const button of pageLayoutSeg.querySelectorAll("button")) {
    const active = button.dataset.layout === layout;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  const saved = zooms[layoutKey()];
  if (saved != null) {
    zoomPercent = saved;
    applyZoom();
  } else if (!fitZoom()) {
    // Hidden for now: the same width as the pages were.
    zoomPercent = on ? Math.max(MIN_ZOOM, zooms.single / 2) : 100;
    applyZoom();
  }
  returnToPlace(place);
  saveProjectState();
}

function choosePageLayout(layout) {
  if (layout !== pageLayout) setPageLayout(layout);
}

/* =====================================================================
   Reverse search (click preview → jump source)
   --------------------------------------------------------------------- */

const AROUND = [0, -9, 9, -18, 18].flatMap((dy) => [0, -12, 12].map((dx) => [dx, dy])); // px
// The main process only lets web and mail addresses through (see electron/main.js).
function followLink(url) {
  if (!/^(https?|mailto):/i.test(url)) return flashStatus(`Can't open ${url}`);
  flashStatus(`Opening ${url}`);
  openExternal(url);
}

previewEl.addEventListener("click", async (e) => {
  const pageEl = e.target.closest(".page");
  if (!pageEl) return;
  if (isPage() && pageEditor.handled) {
    arrange.clear();
    return;
  }
  // An image: selected for arranging, and its call shown in the editor
  // (leaving the keyboard with the image).
  const picked = await arrange.pick(e);
  if (picked === "drag") return;
  if (picked === "image") {
    if (arrange.selected) showSource(arrange.selected, { focus: false });
    return;
  }
  goToSource(pageEl, e);
});

/** Goes to what made the page there, in the editor, or where the link there leads. */
async function goToSource(pageEl, e) {
  const vbWidth = Number(pageEl.dataset.vbWidth);
  const vbHeight = Number(pageEl.dataset.vbHeight);
  if (!vbWidth || !vbHeight) return;

  const rect = pageEl.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  const pageIndex = Array.prototype.indexOf.call(previewEl.children, pageEl);
  if (pageIndex < 0) return;

  let result;
  // A finger may land between two lines: then around it too.
  for (const [dx, dy] of isPhone ? AROUND : [[0, 0]]) {
    const x = ((e.clientX + dx - rect.left) / rect.width) * vbWidth;
    const y = ((e.clientY + dy - rect.top) / rect.height) * vbHeight;
    try {
      result = await invoke("jump_from_click", { pageIndex, x, y });
    } catch (err) {
      console.warn("jump_from_click failed:", err);
      return;
    }
    if (result?.found) break;
  }
  if (!result?.found) return;
  if (result.url) return hooks.openUrl ? hooks.openUrl(result.url) : followLink(result.url);
  // A link to elsewhere in the document.
  if (result.position) {
    revealInPreview(result.position);
    return;
  }
  if (result.offset_utf16 == null) return;
  const jump = async () => {
    places.leave();
    // Possibly another file: the chapter the clicked text came from.
    if (!result.untitled && result.path && result.path !== activePath) {
      if (!(await loadFileIntoView(result.path))) return;
    }
    goTo(fromEngine(syncKey(), result.offset_utf16));
    if (popOut.isOut) window.focus();
  };
  if (hooks.previewTapped) hooks.previewTapped(e, jump);
  else await jump();
}

const COPY_SCALE = 2; // pixels per point, which is 144 dpi

async function copyPage({ hash, vbWidth }) {
  const width = Math.min(Math.round(Number(vbWidth) * COPY_SCALE), 16384);
  try {
    await invoke("copy_page", { image: `${hash}-${width}.png` });
    flashStatus("Copied the page as an image.");
  } catch (e) {
    flashStatus(`Couldn't copy the page: ${String(e.message ?? e)}`);
  }
}

async function copyPageText(pageIndex) {
  try {
    const text = await invoke("page_text", { pageIndex });
    await previewWindow().navigator.clipboard.writeText(text);
    flashStatus("Copied the page's text.");
  } catch (e) {
    flashStatus(`Couldn't copy the text: ${String(e.message ?? e)}`);
  }
}

previewEl.addEventListener("contextmenu", (e) => {
  const pageEl = e.target.closest(".page");
  // The page editor has a menu of its own, and the phone has other ways.
  if (!pageEl || isPhone || e.defaultPrevented) return;
  const { clientX, clientY } = e;
  const number = [...previewEl.children].indexOf(pageEl) + 1;
  showContextMenu(e, [
    { label: "Go to Source", action: () => goToSource(pageEl, { clientX, clientY }) },
    "-",
    ...pageActions(number),
  ]);
});

/** What can be done with a page, by its number. */
const pageActions = (number) => [
  { label: "Copy Page as Image", action: () => copyPage(previewEl.children[number - 1].dataset) },
  { label: "Copy the Page's Text", action: () => copyPageText(number - 1) },
  {
    label: `Export Page ${number}…`,
    action() {
      if (popOut.isOut) window.focus();
      setFocusMode(false);
      exporting.page(number);
    },
  },
  { label: "Present from Here", action: () => present(number - 1) },
];

const pageList = createPageList({
  panel: document.getElementById("pages-panel"),
  image: (hash, width) => pageImageUrl(`${hash}-${width}.png`),
  go: showPage,
  menu: (e, number) => showContextMenu(e, pageActions(number)),
});

/* =====================================================================
   File tree
   --------------------------------------------------------------------- */

const fileTreeEl = document.getElementById("file-tree");
const fileTreeEmptyEl = document.getElementById("file-tree-empty");
const projectNameEl = document.getElementById("project-name");
const newFileBtn = document.getElementById("btn-new-file");

/** Whether the tree shows a file: those with text in them, not images and such. */
const isVisibleFile = (name) => isTypst(name) || (settings.showTextFiles && isText(name));

const fileTree = createFileTree(fileTreeEl, {
  drawn: (row) => hooks.fileRow?.(row),
  open({ path }) {
    if (path !== activePath) loadFileIntoView(path);
    hooks.leavePanel?.();
  },
  toggle({ rel }) {
    if (project.collapsed.has(rel)) project.collapsed.delete(rel);
    else project.collapsed.add(rel);
    renderFileTree();
    saveProjectState();
  },
  menu: showFileMenu,
  rename: ({ path }) => fileActions.rename(path),
  remove: ({ path }) => fileActions.remove(path),
});

/* ----- Tabs for the open files, if the settings ask for them ----- */

const fileTabsEl = document.getElementById("file-tabs");
let closedTabs = []; // the last one last

let closingTab = Promise.resolve();
// Files that are open but not in the file tree, like ones in a folder it leaves out.
const unlisted = new Set();

const hasTabs = () => settings.fileTabs && project.kind === "folder";

/** The tabs there are now. One whose file is away, say on another branch, comes back with it. */
function shownTabs() {
  const there = new Set(project.files.map((f) => f.path));
  for (const path of unlisted) if (there.has(path)) unlisted.delete(path);
  return project.tabs.filter(
    (path) =>
      path === activePath ||
      !there.size ||
      there.has(path) ||
      unlisted.has(path) ||
      buffers.get(path)?.dirty,
  );
}

const fileTabs = createFileTabs(fileTabsEl, {
  async open(path, isPointer) {
    if (path !== activePath) await loadFileIntoView(path);
    if (isPointer) view.focus();
  },
  async close(path, isPointer) {
    await closeTab(path);
    if (isPointer) view.focus();
  },
  move(path, target) {
    project.tabs = movedTab(project.tabs, path, target);
    saveProjectState();
    renderTabs();
  },
  menu(event, path) {
    const tabs = shownTabs();
    const others = tabs.filter((it) => it !== path);
    const after = tabs.slice(tabs.indexOf(path) + 1);
    showContextMenu(event, [
      { label: "Close", action: () => closeTab(path), disabled: !others.length },
      { label: "Close Others", action: () => closeTabs(others, path), disabled: !others.length },
      {
        label: "Close to the Right",
        action: () => closeTabs(after, path),
        disabled: !after.length,
      },
      "-",
      ...pathItems(path),
    ]);
  },
});

function renderTabs() {
  fileTabsEl.hidden = !hasTabs();
  if (fileTabsEl.hidden) return;
  const there = new Map(project.files.map((f) => [f.path, f.rel_path]));
  // One that was open before there were tabs, or that's new, has none yet.
  if (activePath) project.tabs = withTab(project.tabs, activePath);
  const tabs = shownTabs();
  const paths = tabs.map((path) => there.get(path) ?? fileName(path));
  const names = tabNames(paths);
  fileTabs.show(
    tabs.map((path, i) => ({
      path,
      ...names[i],
      title: paths[i],
      active: path === activePath,
      dirty: Boolean(path === activePath ? dirty : buffers.get(path)?.dirty),
    })),
  );
}

/** Closes tabs; `next` is the file to show if the one that's open is among them. */
async function closeTabs(paths, next) {
  if (paths.includes(activePath) && !(await loadFileIntoView(next))) return;
  // With autosave, they're on their way.
  const unsaved = settings.autosave ? [] : paths.filter((path) => buffers.get(path)?.dirty);
  project.tabs = project.tabs.filter((path) => !paths.includes(path));
  closedTabs = [...closedTabs.filter((path) => !paths.includes(path)), ...paths].slice(-30);
  saveProjectState();
  renderTabs();
  // What's written there stays, and the file tree shows it too.
  if (unsaved.length) {
    const [first] = unsaved;
    const what = unsaved.length > 1 ? `${unsaved.length} files have` : `${fileName(first)} has`;
    flashStatus(`${what} changes that aren't saved yet.`);
  }
}

/** Closes the tab for `path`, or else the one that's open once those before it are closed. */
function closeTab(path) {
  const close = () => {
    const tabs = shownTabs();
    const it = path ?? activePath;
    // There's always a file in the editor.
    if (tabs.length > 1 && tabs.includes(it)) return closeTabs([it], neighbor(tabs, it));
  };
  closingTab = closingTab.then(close).catch((e) => console.warn("closing a tab failed:", e));
  return closingTab;
}

/** After files were moved to the trash: their tabs go, and the next one shows. */
async function filesRemoved(paths) {
  const gone = new Set(paths);
  const tabs = shownTabs();
  if (hasTabs() && gone.has(activePath) && !dirty) {
    const at = tabs.indexOf(activePath);
    const next = [...tabs.slice(at + 1), ...tabs.slice(0, at).reverse()].find(
      (it) => !gone.has(it),
    );
    if (next) await loadFileIntoView(next);
  }
  project.tabs = project.tabs.filter((it) => it === activePath || !gone.has(it));
}

function reopenTab() {
  const path = closedTabs.findLast((it) => project.files.some((f) => f.path === it));
  if (!path) return flashStatus("No tab was closed.");
  closedTabs = closedTabs.filter((it) => it !== path);
  loadFileIntoView(path);
}

function stepTab(step) {
  const tabs = shownTabs();
  const path = tabs.at((tabs.indexOf(activePath) + step) % tabs.length);
  if (path !== activePath) loadFileIntoView(path);
}

function renderFileTree() {
  renderTabs();
  newFileBtn.hidden = project.kind !== "folder";
  fileTreeEmptyEl.hidden = project.kind === "folder" || project.kind === "file";
  let rows = [];
  if (project.kind === "folder") {
    projectNameEl.textContent = fileName(project.root) || project.root;
    rows = treeRows(project.files, { visible: isVisibleFile, collapsed: project.collapsed });
  } else if (project.kind === "file") {
    // A lone file: just that file.
    projectNameEl.textContent = fileName(dirName(project.id));
    const name = fileName(activePath);
    rows = [{ path: activePath, rel: name, name, folder: false, depth: 0 }];
  } else {
    projectNameEl.textContent = project.kind === "scratch" ? "Scratch" : "No project";
  }
  fileTree.show(
    rows.map((row) => {
      if (row.folder) return row;
      const active = row.path === activePath;
      return {
        ...row,
        active,
        dirty: Boolean(active ? dirty : buffers.get(row.path)?.dirty),
        main: project.kind === "folder" && row.path === project.entry,
        git: git.kindOf(row.path) || null,
      };
    }),
  );
}

/** For the menus of files: where `path` is, for elsewhere. */
const pathItems = (path) => [
  {
    label: "Copy Path",
    async action() {
      await navigator.clipboard.writeText(path);
      flashStatus("Copied the path.");
    },
  },
  { label: "Show in File Manager", action: () => reveal(path) },
];

function showFileMenu(e, { path, rel, folder }) {
  if (hooks.fileMenu) {
    e.preventDefault();
    if (!folder) hooks.fileMenu(path);
    return;
  }
  const earlier = { label: "Earlier Versions…", action: () => showEarlier(path) };
  if (project.kind !== "folder") return showContextMenu(e, [earlier, ...pathItems(path)]);
  const change = [
    "-",
    { label: "Rename or Move…", action: () => fileActions.rename(path) },
    ...(folder ? [] : [{ label: "Duplicate", action: () => fileActions.duplicate(path) }]),
    { label: "Move to Trash…", action: () => fileActions.remove(path) },
    "-",
    ...pathItems(path),
  ];
  if (folder) {
    return showContextMenu(e, [
      { label: "New File Here…", action: () => fileActions.create(rel) },
      ...change,
    ]);
  }
  const isEntry = path === project.entry;
  showContextMenu(e, [
    { label: "Open", action: () => loadFileIntoView(path), disabled: path === activePath },
    {
      label: "Insert at Cursor",
      action: () => fileActions.insert(path, activePath),
      disabled: path === activePath || !isTypst(activePath ?? "") || !markupFor(rel),
    },
    {
      label: isEntry ? "Main File" : "Set as Main File",
      action: () => setEntry(path),
      disabled: isEntry || !isTypst(path),
    },
    earlier,
    {
      label: "Versions in Git…",
      action: () => git.fileVersions(path),
      disabled: !git.tracked,
    },
    ...change,
  ]);
}

/** After a file or folder moved (both relative to the project), files that are open go along. */
async function filesMoved(from, to) {
  const relOf = new Map(project.files.map((f) => [f.path, f.rel_path]));
  await refreshProjectFiles();
  const pathOf = new Map(project.files.map((f) => [f.rel_path, f.path]));
  const now = (path) => pathOf.get(movedPath(relOf.get(path) ?? "", from, to)) ?? path;
  if (activePath && buffers.has(activePath)) buffers.get(activePath).state = view.state;
  for (const [path, buf] of [...buffers]) {
    const next = now(path);
    if (next === path) continue;
    buffers.delete(path);
    syncByFile.delete(path);
    buffers.set(next, buf);
    trackSync(next, buf.state.doc.length);
  }
  activePath &&= now(activePath);
  recentFiles = recentFiles.map(now);
  project.tabs = project.tabs.map(now);
  closedTabs = closedTabs.map(now);
  keeper.touch();
  if (project.entry && now(project.entry) !== project.entry) {
    project.entry = now(project.entry);
    projects.update(project.id, { entry: project.entry });
  }
  project.collapsed = new Set([...project.collapsed].map((rel) => movedPath(rel, from, to)));
  forgetDocuments();
  previewedPath = undefined;
  diagnosticsByKey = new Map();
  places.clear();
  restartSync();
  saveProjectState();
  return now;
}

const fileActions = createFileActions({
  invoke,
  project: () => (project.kind === "folder" ? project : null),
  hold: holdProject,
  read: readText,
  moved: filesMoved,
  removed: filesRemoved,
  async edit(byPath) {
    if (!(await changeFiles(byPath))) return;
    await Promise.all([...byPath.keys()].map((path) => saveBuffer(path)));
  },
  uses: (path) => Boolean(entrySources?.has(path) || previewSources?.has(path)),
  refresh: refreshProjectFiles,
  saveAll,
  open: loadFileIntoView,
  insert: (markup) => insertSnippet(view, `${markup}\n`),
  flash: flashStatus,
});

/* =====================================================================
   Outline sidebar
   --------------------------------------------------------------------- */

const sidebarListEl = document.getElementById("sidebar-list");
const sidebarEmptyEl = document.getElementById("sidebar-empty");
const sidebarToggleBtn = document.getElementById("btn-sidebar");

const outlineScopeEl = document.getElementById("outline-scope");

// The headings of the whole document, as of the last compile that worked.
let documentOutline = null;
let outlineTimer = null;
let documentOutlineTimer = null;

const outline = createOutline(sidebarListEl, sidebarEmptyEl, {
  go: goToHeading,
  menu: (e, item) => isPhone || sectionMenu(e, item), // there it has its own
  grab: grabSection,
  step: (item, by) => sectionOf(item).then((section) => moveSectionBy(section, by)),
});

/** Whether the document in the preview is made of more than one file. */
const hasParts = () => {
  const isPart = (path) => path !== previewedPath && isTypst(path) && isInside(path, project.root);
  return project.kind === "folder" && previewSources !== null && [...previewSources].some(isPart);
};

function renderOutline() {
  const parts = hasParts();
  outlineScopeEl.hidden = !parts;
  const whole = parts && settings.outlineScope === "document";
  for (const button of outlineScopeEl.children) {
    const on = (button.dataset.scope === "document") === whole;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-pressed", String(on));
  }
  const typst = project.kind && (!activePath || isTypst(activePath));
  if (whole && documentOutline) outline.show(documentOutline);
  else outline.show(typst ? fileOutline(view.state.doc.iterLines()) : []);
  followOutline();
}

function followOutline() {
  const whole = outline.items === documentOutline;
  const heading = outline.follow(whole ? activePath : null, view.state.selection.main.head);
  const text = (settings.sectionInTitle && heading?.text) || "";
  if (crumbSectionEl.textContent === text) return;
  crumbSectionEl.textContent = text;
  crumbSectionEl.hidden = !text;
}

function scheduleOutline() {
  if (outlineTimer) clearTimeout(outlineTimer);
  outlineTimer = setTimeout(renderOutline, 120);
}

/** The document's headings, as items like those of `fileOutline`. */
async function readDocumentOutline() {
  const edits = trackFromEngine();
  const headings = await invoke("document_outline").catch(() => null);
  edits.stop();
  return headings?.map(({ level, number, text, page, place }) => ({
    type: "heading",
    level,
    number,
    text,
    page,
    ...(place && { path: place.path, offset: edits.at(place.path ?? UNTITLED, place.offset) }),
  }));
}

// Read again after a compile, if it's showing.
function scheduleDocumentOutline() {
  clearTimeout(documentOutlineTimer);
  const showing = settings.sidebarVisible && settings.sidebarTab === "outline";
  if (!showing || settings.outlineScope !== "document") return scheduleOutline();
  documentOutlineTimer = setTimeout(async () => {
    const started = session;
    const headings = await readDocumentOutline();
    if (started !== session) return;
    documentOutline = headings ?? documentOutline;
    renderOutline();
  }, 200);
}

/** Goes to an item of the outline, in the file it's written in. */
async function goToHeading(item) {
  hooks.leavePanel?.();
  if (item.offset == null) {
    // Made by a function or a package: there's only the page it's on.
    if (item.page != null) showPage(item.page + 1);
  } else if (item.path === undefined) {
    places.leave();
    goTo(item.offset);
  } else {
    await goToPlace(item);
  }
}

/* ----- Moving sections ----- */

/** The section an item of the outline (or the cursor, without one) is about. */
async function sectionOf(item) {
  const key = item?.path === undefined ? syncKey() : (item.path ?? UNTITLED);
  if (key !== syncKey() && key !== UNTITLED) await ensureBuffer(key);
  const { doc } = key === syncKey() ? view.state : buffers.get(key).state;
  const sections = sectionsOf(doc);
  const at = Math.min(item ? item.offset : view.state.selection.main.head, doc.length);
  const start = doc.lineAt(at).from;
  const index = item
    ? sections.findIndex(({ from }) => from === start)
    : sectionAt(sections, doc.lineAt(at).to);
  return index < 0 ? null : { key, doc, sections, index };
}

/** Moves a section to `at`, and the cursor with it if it's in there. Resolves to where it is. */
async function moveSectionTo({ key, doc, sections, index }, at) {
  const moved = moveSection(doc, sections, index, at);
  const { from, to } = sections[index];
  const { head } = view.state.selection.main;
  const inside = key === syncKey() && head >= from && (head < to || to === doc.length);
  const length = ChangeSet.of(moved.changes, doc.length).newLength;
  const selection = inside ? { anchor: Math.min(moved.from + head - from, length) } : null;
  const changes = new Map([[key, moved.changes]]);
  // To the outline it was cut and pasted, with all the headings in it where it was.
  const within = (documentOutline ?? [])
    .filter((it) => (it.path ?? UNTITLED) === key && it.offset >= from && it.offset < to)
    .map((it) => [it, it.offset - from]);
  if (!(await changeFiles(changes, { userEvent: "move.section", selection }))) return null;
  for (const [it, at] of within) it.offset = moved.from + at;
  return moved.from;
}

const NO_SECTION = "The cursor isn't in a section.";

/** Moves a section up or down by one; resolves to where it is then, or null if it stays. */
async function moveSectionBy(section, by) {
  const at = section && placeBeside(section.sections, section.index, by);
  if (at != null) return moveSectionTo(section, at);
  flashStatus(section ? `There's no section to go ${by < 0 ? "before" : "after"}.` : NO_SECTION);
  return null;
}

async function changeSectionLevel(section, by) {
  if (!section) return flashStatus(NO_SECTION);
  const changes = changeLevel(section.doc, section.sections, section.index, by);
  if (!changes) return flashStatus(by < 0 ? "It's at the top level." : "That's as low as it goes.");
  await changeFiles(new Map([[section.key, changes]]), { userEvent: "input.format" });
}

/** Moves a section to a new file, and includes that in its place. */
async function moveSectionOut(section) {
  if (!section) return flashStatus(NO_SECTION);
  if (project.kind !== "folder") return flashStatus("Open a folder to have more than one file.");
  const { key, doc, sections, index } = section;
  const { from, to } = ownText(doc, sections[index]);
  if (!(await engineCaughtUp(5000))) return flashStatus(STILL_READING);
  const changed = () => (key === syncKey() ? view.state : buffers.get(key)?.state)?.doc !== doc;
  const ties = await invoke("find_ties", { path: key, from, to }).catch(() => null);
  if (!ties || changed()) return flashStatus(TRY_AGAIN);
  const own = doc.sliceString(from, to);
  const file = relativePath(key);
  const files = projectPaths();
  const paths = loosePaths(own, file, files);
  const broken = whatBreaks({ ...ties, paths }, fileName(key));
  if (broken) {
    const message = "Move this section to another file?";
    const buttons = { confirm: "Move Anyway", cancel: "Cancel" };
    if (!(await ask({ type: "warning", message, detail: broken, ...buttons }))) return;
  }
  const [heading] = fileOutline([doc.lineAt(from).text]);
  await fileActions.createPart({
    title: "Move the section to a file of its own",
    value: pathForSection(heading?.text ?? "", doc.toString(), file, files),
    text(rel) {
      if (changed()) throw new Error(TRY_AGAIN);
      const imports = ties.imports.map(([start, end]) => doc.sliceString(start, end));
      return sectionFile({ section: own, imports, file, to: rel, files });
    },
    async made(rel) {
      const insert = `#include "${writePath(rel, file)}"`;
      const { head } = view.state.selection.main;
      const inside = key === syncKey() && head >= from && head <= to;
      const selection = inside ? { anchor: from + insert.length } : null;
      const changes = new Map([[key, [{ from, to, insert, expect: own }]]]);
      if (await changeFiles(changes, { userEvent: "move.section", selection })) {
        flashStatus(`Moved to ${rel}`);
      }
    },
  });
}

async function sectionMenu(event, item) {
  event.preventDefault();
  const { clientX, clientY } = event;
  const section = await sectionOf(item);
  if (!section) return;
  const { sections, index, doc } = section;
  const beside = (by) => placeBeside(sections, index, by) === null;
  showContextMenu({ clientX, clientY, preventDefault() {} }, [
    { label: "Move Up", action: () => moveSectionBy(section, -1), disabled: beside(-1) },
    { label: "Move Down", action: () => moveSectionBy(section, 1), disabled: beside(1) },
    "-",
    {
      label: "Raise a Level",
      action: () => changeSectionLevel(section, -1),
      disabled: !changeLevel(doc, sections, index, -1),
    },
    {
      label: "Lower a Level",
      action: () => changeSectionLevel(section, 1),
      disabled: !changeLevel(doc, sections, index, 1),
    },
    "-",
    {
      label: "Move to a File of Its Own…",
      action: () => moveSectionOut(section),
      disabled: project.kind !== "folder",
    },
  ]);
}

/** Where in the outline a heading's section can be dropped. */
async function grabSection(item) {
  const section = await sectionOf(item);
  if (!section) return [];
  const { doc, sections, index } = section;
  const { from, to } = sections[index];
  const { items } = outline;
  const here = (other) => other.offset != null && other.path === item.path;
  const placeOf = (at) => {
    if (at === doc.length) return items.findLastIndex(here) + 1;
    return items.findIndex(
      (other) => other.type === "heading" && here(other) && doc.lineAt(other.offset).from === at,
    );
  };
  const places = placesFor(sections, index, doc.length).map((at) => ({
    index: placeOf(at),
    drop: () => moveSectionTo(section, at),
  }));
  // Beside where it is, it stays.
  places.push({ index: placeOf(from) }, { index: placeOf(to) });
  return places.filter((place) => place.index >= 0);
}

async function chooseHeading() {
  const whole = hasParts();
  const items = (whole && (await readDocumentOutline())) || fileOutline(view.state.doc.iterLines());
  const { head } = view.state.selection.main;
  const item = await pickHeading(items, {
    selected: items[headingAt(items, whole ? activePath : null, head)],
    fileName: whole ? fileName : null,
  });
  if (item) goToHeading(item);
}

outlineScopeEl.addEventListener("click", (e) => {
  const scope = e.target.closest("[data-scope]")?.dataset.scope;
  if (!scope) return;
  settings.outlineScope = scope;
  saveSettings(settings);
  renderOutline();
  scheduleDocumentOutline();
});

/* =====================================================================
   Status line
   --------------------------------------------------------------------- */

const statusLineEl = document.getElementById("status-line");
const statusLine = createStatusLine(statusLineEl, { run: (command) => commands.run(command) });

function applyStatusLine() {
  statusLineEl.hidden = !settings.statusLine;
  scheduleCounts();
}

let countTimer = null;
let hadSelection = false;

/** The cursor is somewhere else, or in another file. */
function cursorMoved() {
  const { doc, selection } = view.state;
  const { head, empty } = selection.main;
  const line = doc.lineAt(head);
  if (project.kind) statusLine.cursor(line.number, head - line.from + 1);
  followOutline();
  if (!empty || hadSelection) scheduleCounts();
  hadSelection = !empty;
}

// Counted by the engine, which knows prose from code, once it has the text.
function scheduleCounts() {
  clearTimeout(countTimer);
  if (settings.statusLine) countTimer = setTimeout(countWords, 350);
}

async function countWords() {
  if (!project.kind) return;
  const path = activePath;
  if (path && !isTypst(path)) return statusLine.words();
  if (!(await engineCaughtUp(3000)) || path !== activePath) return;
  const { from, to } = view.state.selection.main;
  const selection = from === to ? null : [from, to];
  const counts = await invoke("count_words", { path, selection }).catch(() => undefined);
  if (path === activePath) statusLine.words(counts, project.goal);
}

/** Lists how much is written in each section, to go to one. */
async function showWords() {
  await engineCaughtUp(3000);
  const sections = await invoke("count_sections").catch(() => null);
  if (!sections) return flashStatus("The document has to compile once for that.");
  const section = await pickSection(sections, project.goal);
  if (section) goToPlace(section.place ?? { path: previewTarget(), offset: 0 });
}

function applySidebarVisibility() {
  document.body.classList.toggle("sidebar-hidden", !settings.sidebarVisible);
  sidebarToggleBtn.classList.toggle("is-active", settings.sidebarVisible);
}

// Dragging the sidebar's edge makes it wider or narrower; a double click puts
// it back.
const sidebarResizerEl = document.getElementById("sidebar-resizer");
sidebarResizerEl.addEventListener("pointerdown", (e) => {
  const start = settings.sidebarWidth - e.clientX;
  const [least, most] = LIMITS.sidebarWidth;
  const drag = new AbortController();
  const end = () => {
    drag.abort();
    sidebarResizerEl.classList.remove("dragging");
    saveSettings(settings);
  };
  const move = ({ clientX }) => {
    settings.sidebarWidth = Math.round(Math.min(most, Math.max(least, start + clientX)));
    applySettings();
  };
  sidebarResizerEl.setPointerCapture(e.pointerId);
  sidebarResizerEl.classList.add("dragging");
  sidebarResizerEl.addEventListener("pointermove", move, { signal: drag.signal });
  sidebarResizerEl.addEventListener("lostpointercapture", end, { signal: drag.signal });
});
sidebarResizerEl.addEventListener("dblclick", () => {
  settings.sidebarWidth = DEFAULT_SETTINGS.sidebarWidth;
  applySettings();
  saveSettings(settings);
});

function toggleSidebar(on = focusMode || !settings.sidebarVisible) {
  setFocusMode(false);
  settings.sidebarVisible = on;
  applySidebarVisibility();
  saveSettings(settings);
}

applySidebarVisibility();

/* =====================================================================
   Images: the sidebar's images panel, and arranging them in the preview
   --------------------------------------------------------------------- */

// The sidebar's lower section shows the outline, the project's images, or Git.
const sidebarTabsEl = document.querySelector(".sidebar-tabs");
const outlinePanelEl = document.getElementById("outline-panel");
const resourcesPanelEl = document.getElementById("resources-panel");
const gitPanelEl = document.getElementById("git-panel");
const filesPanelEl = fileTreeEl.closest("section"); // above them, on the desktop
const searchPanelEl = document.getElementById("search-panel");
const pagesPanelEl = document.getElementById("pages-panel");
const SIDEBAR_TABS = ["outline", ...(isPhone ? ["files"] : []), "pages", "search", "images", "git"];

function applySidebarTab() {
  const tab = SIDEBAR_TABS.includes(settings.sidebarTab) ? settings.sidebarTab : "outline";
  for (const button of sidebarTabsEl.querySelectorAll(".sidebar-tab")) {
    const on = button.dataset.tab === tab;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
    // In a narrow sidebar they don't all fit.
    if (on) button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  outlinePanelEl.hidden = tab !== "outline";
  pagesPanelEl.hidden = tab !== "pages";
  searchPanelEl.hidden = tab !== "search";
  resourcesPanelEl.hidden = tab !== "images";
  gitPanelEl.hidden = tab !== "git";
  if (isPhone) filesPanelEl.hidden = tab !== "files";
}

function setSidebarTab(tab) {
  settings.sidebarTab = tab;
  applySidebarTab();
  saveSettings(settings);
  if (tab === "outline") scheduleDocumentOutline();
}

sidebarTabsEl.addEventListener("click", (e) => {
  const button = e.target.closest(".sidebar-tab");
  if (button) setSidebarTab(button.dataset.tab);
});
sidebarTabsEl.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  const step = e.key === "ArrowRight" ? 1 : SIDEBAR_TABS.length - 1;
  const at = Math.max(0, SIDEBAR_TABS.indexOf(settings.sidebarTab));
  setSidebarTab(SIDEBAR_TABS[(at + step) % SIDEBAR_TABS.length]);
  sidebarTabsEl.querySelector(".sidebar-tab.is-active")?.focus();
});

applySidebarTab();

/** Shows a passing message in the status bar. */
function flashStatus(message) {
  hooks.flash?.(message);
  updateStatus(message);
  clearTimeout(flashStatus.timer);
  flashStatus.timer = setTimeout(() => {
    flashStatus.timer = null;
    updateStatus();
  }, 3000);
}

// Images the document showed when it last compiled.
let usedImages = new Set();

function noteUsedImages(sources) {
  usedImages = new Set(sources.filter((p) => IMAGE_FILE.test(p)));
  resources.setUsed(usedImages);
}

function showProjectImages() {
  if (project.kind === "folder") resources.setFiles(project.files, project.root);
  else resources.setFiles([], null);
  resources.setUsed(usedImages);
}

/**
 * Where new images go, relative to the project: the top-level folder that
 * already has the most of them, or `images`.
 */
function imageFolder() {
  const counts = new Map();
  for (const f of project.files) {
    if (f.is_dir || !IMAGE_FILE.test(f.name)) continue;
    const slash = f.rel_path.indexOf("/");
    if (slash > 0) {
      const top = f.rel_path.slice(0, slash);
      counts.set(top, (counts.get(top) ?? 0) + 1);
    }
  }
  let best = "images";
  let most = 0;
  for (const [folder, n] of counts) {
    if (n > most) [best, most] = [folder, n];
  }
  return best;
}

/** Adds image files (paths) to the project; resolves to their paths in it. */
async function addImagePaths(paths) {
  if (project.kind !== "folder") {
    flashStatus("Open a folder to add images to it.");
    return [];
  }
  const images = paths.filter((p) => p && IMAGE_FILE.test(p));
  if (!images.length) {
    flashStatus("Only PNG, JPEG, GIF, WebP, SVG and PDF images can go in a document.");
    return [];
  }
  let added;
  try {
    added = await invoke("import_assets", {
      root: project.root,
      folder: imageFolder(),
      paths: images,
    });
  } catch (e) {
    alertError("Couldn't add the images.", e);
    return [];
  }
  await refreshProjectFiles();
  for (const path of added) resources.highlight(path);
  return added;
}

const addImageFiles = (files) => addImagePaths(files.map((f) => pathForFile(f)));

async function chooseImages() {
  if (project.kind !== "folder") return [];
  const picked = await open({
    title: "Add images",
    multiple: true,
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "pdf"] }],
  });
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  return paths.length ? addImagePaths(paths) : [];
}

/** Picks images and puts them where the cursor is. */
async function chooseAndInsertImages() {
  if (project.kind !== "folder") {
    flashStatus("Open a folder to put images in a document.");
    return;
  }
  const paths = await chooseImages();
  if (paths?.length) insertImagesInEditor(paths, "figure");
}

/** A pasted image, saved into the project; resolves to its path. */
async function savePastedImage(file) {
  if (project.kind !== "folder") {
    flashStatus("Open a folder to paste images into it.");
    return null;
  }
  const ext = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
  }[file.type];
  if (!ext) {
    flashStatus("That kind of image can't go in a document.");
    return null;
  }
  // Copied images are all called image.png; name them for when they came.
  const d = new Date();
  const two = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  const named = file.name && file.name !== "image.png" && IMAGE_FILE.test(file.name);
  const name = named ? file.name : `pasted-${stamp}.${ext}`;
  try {
    const path = await invoke("write_asset", {
      root: project.root,
      folder: imageFolder(),
      name,
      data: new Uint8Array(await file.arrayBuffer()),
    });
    await refreshProjectFiles();
    resources.highlight(path);
    return path;
  } catch (e) {
    alertError("Couldn't save the pasted image.", e);
    return null;
  }
}

/* ----- Typst for new images ----- */

const fmtNumber = (n, digits) => String(Number(n.toFixed(digits)));
const cm = (pt) => `${fmtNumber((pt / 72) * 2.54, 2)}cm`;

/**
 * The markup for images at `paths`, laid out as `style` ("inline", "figure",
 * "page" or "free"), `pct` percent of the column wide; "free" places them
 * `dx`, `dy` (points) from the top left of the text. `selectAt` is where the
 * (first) image's call starts in it.
 */
function blockFor(paths, style, { pct = 60, dx = 0, dy = 0 } = {}) {
  const root = compileRoot();
  const image = (path, args) => `image(${typstString(typstPath(path, root))}${args})`;
  const width = `, width: ${fmtNumber(pct, 1)}%`;
  const one = (path) => {
    switch (style) {
      case "figure":
        return `#figure(\n  ${image(path, width)},\n  caption: [Caption],\n)`;
      case "page":
        return `#page(margin: 0pt, header: none, footer: none, ${image(path, ', width: 100%, height: 100%, fit: "cover"')})`;
      case "free":
        return `#place(top + left, dx: ${cm(dx)}, dy: ${cm(dy)}, ${image(path, width)})`;
      default:
        return `#${image(path, width)}`;
    }
  };
  const text = paths.map(one).join("\n\n");
  return { text, selectAt: text.indexOf("image(") };
}

/**
 * Puts images in the editor as a block of their own: on `pos`'s line if it's
 * blank, otherwise after that line, with blank lines around.
 */
function insertImagesInEditor(paths, style, pos = view.state.selection.main.head) {
  if (!paths.length) return;
  const ratio = paths.length === 1 ? resources.asset(paths[0])?.ratio : null;
  const block = blockFor(paths, style, { pct: style === "page" ? 100 : defaultWidth(ratio) });
  if (isVisual()) {
    placeBlock(view, block.text, pos);
    return;
  }
  const { doc } = view.state;
  const line = doc.lineAt(Math.min(pos, doc.length));
  const indent = /^\s*/.exec(line.text)[0];
  const text = block.text.replace(/\n/g, `\n${indent}`);
  const selectAt =
    block.selectAt + (block.text.slice(0, block.selectAt).split("\n").length - 1) * indent.length;
  const hasText = (n) => n >= 1 && n <= doc.lines && doc.line(n).text.trim() !== "";
  let from;
  let to;
  let before;
  if (line.text.trim() === "") {
    [from, to] = [line.from, line.to];
    before = hasText(line.number - 1) ? `\n${indent}` : indent;
  } else {
    from = to = line.to;
    before = `\n\n${indent}`;
  }
  const after = hasText(line.number + 1) ? "\n" : "";
  view.dispatch({
    changes: { from, to, insert: before + text + after },
    selection: { anchor: from + before.length + selectAt },
    scrollIntoView: true,
    userEvent: "input.drop",
  });
  view.focus();
}

/* ----- Dropping and pasting into the editor ----- */

const IMAGE_TYPE = /^image\/|^application\/pdf$/;

function isImageDrag(dataTransfer) {
  if (!dataTransfer) return false;
  if ([...dataTransfer.types].includes(ASSET_MIME)) return true;
  return [...dataTransfer.items].some((item) => item.kind === "file" && IMAGE_TYPE.test(item.type));
}

function onEditorDragOver(e) {
  if (!isImageDrag(e.dataTransfer)) return false;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  return false; // the drop cursor shows where it goes
}

function onEditorDrop(e, editor) {
  if (!isImageDrag(e.dataTransfer)) return false;
  e.preventDefault();
  const pos =
    editor.posAtCoords({ x: e.clientX, y: e.clientY }) ?? editor.state.selection.main.head;
  const dragged = e.dataTransfer.getData(ASSET_MIME);
  const files = [...e.dataTransfer.files];
  const place = keepPlace(pos);
  (async () => {
    const paths = dragged ? [dragged] : await addImageFiles(files);
    insertAt(place(), paths);
  })();
  return true;
}

/** Pastes `html` as Typst, where that's what is being written; false if it has nothing to it. */
function pasteFormatted(e, html) {
  if (!html || !settings.pasteFormatted || !isTypst(activePath ?? ".typ")) return false;
  const { main, ranges } = view.state.selection;
  if (ranges.length > 1 || modeForInsert(view.state, main.from) !== "markup") return false;
  const text = !hasTex(html) && htmlToTypst(html);
  if (!text) return false;
  e.preventDefault();
  view.dispatch(view.state.replaceSelection(text), {
    userEvent: "input.paste",
    scrollIntoView: true,
  });
  return true;
}

/** An address pasted over text makes it a link, unless it's pasted as plain text. */
function pasteLink(e, url) {
  if (pastingPlain || !settings.pasteFormatted || !isTypst(activePath ?? ".typ")) return false;
  const { state } = view;
  const links = state.selection.ranges.map(({ from, to }) =>
    modeForInsert(state, from) === "markup" && modeForInsert(state, to) === "markup"
      ? linkOn(url, state.sliceDoc(from, to))
      : null,
  );
  if (links.includes(null)) return false;
  e.preventDefault();
  let i = 0;
  view.dispatch(
    state.changeByRange(({ from, to }) => {
      const insert = links[i++];
      return {
        changes: { from, to, insert },
        range: EditorSelection.cursor(from + insert.length),
      };
    }),
    { userEvent: "input.paste", scrollIntoView: true },
  );
  return true;
}

const LANGUAGES = { markdown: "Markdown", latex: "LaTeX", math: "LaTeX", html: "the formulas" };

/** What `convert` is to make Typst of when `text` is pasted: `[source, from]`, or null. */
function toConvert(text, html) {
  if (pastingPlain || !settings.pasteFormatted || !isTypst(activePath ?? ".typ")) return null;
  const { main, ranges } = view.state.selection;
  if (ranges.length > 1) return null;
  const mode = modeForInsert(view.state, main.from);
  if (mode === "math") return isTexMath(text) ? [text, "math"] : null;
  if (mode !== "markup") return null;
  if (html && hasTex(html)) return [html, "html"];
  if (text.replace(/\r\n?/g, "\n") === copiedHere) return null;
  const from = languageOf(text);
  return from && [text, from];
}

/** Pastes Markdown and LaTeX as Typst, so that undoing it leaves the text as it came. */
function pasteConverted(e, text, html) {
  const wanted = toConvert(text, html);
  if (!wanted) return false;
  e.preventDefault();
  const { from, to } = view.state.selection.main;
  const [start, end] = [keepPlace(from), keepPlace(to)];
  convert(...wanted)
    .catch((error) => console.warn("converting failed:", error))
    .then((result) => {
      const at = { from: start(), to: end() };
      if (at.from === null) return;
      const { doc } = view.state;
      replaceAlone(at.from, at.to, text);
      if (!result?.text) return;
      const pasted = view.state.doc.length - doc.length + (at.to - at.from);
      replaceAlone(at.from, at.from + pasted, result.text);
      tellConverted(`Pasted ${LANGUAGES[wanted[1]]} as Typst`, result);
    });
  return true;
}

/** Replaces some text in a step of its own to undo, and puts the cursor behind it. */
function replaceAlone(from, to, text) {
  const insert = view.state.toText(text);
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + insert.length),
    annotations: isolateHistory.of("full"),
    userEvent: "input.paste",
    scrollIntoView: true,
  });
}

function tellConverted(what, { failed }) {
  const formulas = failed === 1 ? "one formula" : `${failed} formulas`;
  const problem = failed ? `, but ${formulas} couldn't be read` : "";
  flashStatus(`${what}${problem}. Undo to have it as it was.`);
}

/** Makes Typst of what's selected, or of the whole file, if it's Markdown or LaTeX. */
async function convertSelection() {
  const { state } = view;
  const { from, to, empty } = state.selection.main;
  const range = empty ? { from: 0, to: state.doc.length } : { from, to };
  const text = state.sliceDoc(range.from, range.to);
  const isMath = !empty && modeForInsert(state, from) === "math" && isTexMath(text);
  const language = isMath ? "math" : languageOf(text);
  if (!language) return flashStatus("That doesn't look like Markdown or LaTeX.");
  const result = await convert(text, language).catch(() => null);
  if (!result?.text) return flashStatus("That couldn't be converted.");
  if (view.state.doc !== state.doc) return; // it's something else by now
  replaceAlone(range.from, range.to, result.text);
  tellConverted(`Converted ${LANGUAGES[language]}`, result);
}

// Whether the paste that's coming is Ctrl+Shift+V's.
let pastingPlain = false;

function notePlainPaste({ type, shiftKey, code, key }) {
  const isV = code === "KeyV" || key?.toLowerCase() === "v";
  if (type === "keydown" || isV) pastingPlain = type === "keydown" && isV && shiftKey;
}

function onEditorPaste(e) {
  try {
    return pasteIntoEditor(e);
  } finally {
    pastingPlain = false; // the key may be let go of somewhere else
  }
}

function pasteIntoEditor(e) {
  const data = e.clipboardData;
  if (!data) return false;
  const text = data.getData("text/plain");
  if (text) {
    const html = data.getData("text/html");
    return pasteLink(e, text) || pasteFormatted(e, html) || pasteConverted(e, text, html);
  }
  return pasteImage(e);
}

/** Takes a pasted picture; false if there's none. */
function pasteImage(e) {
  const file = [...e.clipboardData.files].find((f) => IMAGE_TYPE.test(f.type));
  if (!file) return false;
  e.preventDefault();
  const place = keepPlace(view.state.selection.main.head);
  savePastedImage(file).then((path) => insertAt(place(), path ? [path] : []));
  return true;
}

/** Puts images that took a while to get at `pos`, unless another file shows by now. */
function insertAt(pos, paths) {
  if (!paths.length) return;
  if (pos !== null) return insertImagesInEditor(paths, "inline", pos);
  flashStatus("The image is in the project, but not in the text: another file is open now.");
}

/* ----- Edits from the engine ----- */

const hasUnsentEdits = () =>
  [...syncByFile.values()].some((sync) => sync.hash === null || !sync.pending.empty);

/**
 * Waits up to `patience` ms for the engine to have the text the editor shows,
 * whether or not it's compiled. Resolves to whether it does.
 */
function engineCaughtUp(patience) {
  if (!project.kind) return Promise.resolve(false);
  if (!compiling && !hasUnsentEdits()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const tell = (has) => {
      clearTimeout(timer);
      textWaiters.delete(tell);
      resolve(has && Boolean(project.kind));
    };
    const timer = setTimeout(tell, patience, false);
    textWaiters.add(tell);
    sendText();
  });
}

/** Whether the engine has compiled exactly what the editor shows. */
function engineInSync() {
  if (!project.kind || compiling || compileTimer || needsRecompile || !previewCurrent) return false;
  if (pageEditor.hasGhost) return false;
  return !hasUnsentEdits() && previewedPath === previewTarget();
}

/**
 * Waits for the engine to catch up with the editor, so the positions it gives
 * are current. Resolves to whether it did.
 */
async function engineReady(timeout = 4000) {
  const until = performance.now() + timeout;
  while (!engineInSync()) {
    const idle = !compiling && !compileTimer && !needsRecompile;
    if (idle && !hasUnsentEdits() && !previewCurrent && !previewBehind) {
      flashStatus("Fix the compile error first, then try again.");
      return false;
    }
    if (compileTimer) compileNow();
    else if (idle) scheduleCompile();
    if (performance.now() > until || !project.kind) {
      flashStatus("The preview is still catching up. Try again in a moment.");
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

/**
 * Makes edits in files (path, or UNTITLED, to `{ from, to, insert }`s in their
 * text as it is now), like typing, so each file can undo its own. Files that
 * aren't open are opened for it. Resolves to whether they were made.
 */
async function changeFiles(byFile, { userEvent = "input.replace", selection } = {}) {
  try {
    for (const key of byFile.keys()) if (key !== UNTITLED) await ensureBuffer(key);
  } catch (e) {
    alertError("Couldn't open the file to change it.", e);
    return false;
  }
  // Where they go was worked out before now, perhaps from what's on disk.
  for (const [key, changes] of byFile) {
    const doc = key === syncKey() ? view.state.doc : buffers.get(key)?.state.doc;
    const fits = ({ from, to = from, expect }) =>
      to <= doc.length && (expect === undefined || doc.sliceString(from, to) === expect);
    if (!doc || !changes.every(fits)) {
      flashStatus(TRY_AGAIN);
      return false;
    }
  }
  for (const [key, changes] of byFile) {
    // Worked out in the source, so there's nothing for the visual editor to put right.
    const annotations = [isolateHistory.of("full"), planned.of(true)];
    if (key === syncKey()) {
      const spec = { changes, annotations, userEvent };
      view.dispatch(selection == null ? spec : { ...spec, selection, scrollIntoView: true });
      continue;
    }
    // Another open file: like an edit typed there.
    const buf = buffers.get(key);
    const tr = buf.state.update({ changes, annotations, userEvent });
    buf.state = tr.state;
    buf.dirty = true;
    noteEdit(key, tr.changes);
    keeper.touch();
    autosaveBuffer(key);
  }
  renderFileTree();
  scheduleCompile();
  return true;
}

/**
 * Makes edits the engine worked out (`{ path, from, to, insert, expect }`) in
 * the editor, like typing, so they can be undone and are saved as usual. The
 * file the edited image is in (`select`) is shown, with the cursor on it.
 * Resolves to whether they were made.
 */
async function applyEngineEdits(edits, select) {
  if (!edits.length) return true;
  const keyOf = (path) => path ?? UNTITLED;
  const byFile = Map.groupBy(edits, ({ path }) => keyOf(path));
  try {
    for (const key of byFile.keys()) if (key !== UNTITLED) await ensureBuffer(key);
  } catch (e) {
    alertError("Couldn't open the file to change it.", e);
    return false;
  }
  const focus = keyOf(select ? select.path : edits[0].path);
  if (focus !== syncKey() && !(await loadFileIntoView(focus))) return false;
  const made = await changeFiles(byFile, {
    userEvent: "input.preview",
    selection: select && keyOf(select.path) === syncKey() ? { anchor: select.from } : null,
  });
  // The preview is where the edit was made; it shouldn't scroll to the cursor.
  cancelCursorSync();
  return made;
}

/**
 * Asks the engine for an edit (`command` with `args`) and makes it. Resolves
 * to where the image is afterwards, null when there's none, or undefined
 * when nothing changed.
 */
async function engineEdit(command, args) {
  if (!(await engineReady())) return undefined;
  let result;
  try {
    result = await invoke(command, args);
  } catch (e) {
    flashStatus(String(e));
    return undefined;
  }
  if (!(await applyEngineEdits(result.edits, result.select))) return undefined;
  return result.select ?? null;
}

const editImage = (target, edit) => engineEdit("edit_image", { target, edit });

const insertBlock = (anchor, text, selectAt) =>
  engineEdit("insert_block", {
    path: anchor.path,
    offset: anchor.offset,
    container: anchor.container,
    text,
    selectAt,
  });

/** Shows an image's call (`{ path, from }`, as the engine counts) in the editor. */
async function showSource(target, { focus = true } = {}) {
  if (target.path && target.path !== activePath) {
    if (!(await loadFileIntoView(target.path))) return;
  }
  const at = Math.min(fromEngine(syncKey(), target.from), view.state.doc.length);
  view.dispatch({
    selection: { anchor: at },
    effects: EditorView.scrollIntoView(at, { y: "center" }),
  });
  cancelCursorSync(); // the image is on screen already
  if (focus) view.focus();
}

/** Undoes or redoes in the editor; resolves to where the cursor is then. */
function historyStep(command) {
  command(view);
  return { path: activePath, from: view.state.selection.main.head };
}

const arrange = createArrange({
  previewEl,
  paneEl: previewPaneEl,
  invoke,
  ready: () => engineReady(),
  inSync: () => engineInSync(),
  editImage,
  insertBlock,
  importFiles: addImageFiles,
  blockFor,
  jumpTo: (target) => showSource(target),
  undo: () => historyStep(undo),
  redo: () => historyStep(redo),
  status: flashStatus,
});

/* ----- The images panel ----- */

// Clicking an image again shows its next use.
const findState = { path: null, index: 0 };

async function showImageUses(asset) {
  let uses = [];
  try {
    await hooks.asPrinted?.();
    uses = await invoke("asset_uses", { file: asset.path });
  } catch {}
  if (!uses.length) {
    flashStatus(`${asset.name} isn't in the document. Drag it onto a page to place it.`);
    return;
  }
  findState.index = findState.path === asset.path ? (findState.index + 1) % uses.length : 0;
  findState.path = asset.path;
  const use = uses[findState.index];
  await arrange.show(use);
  showSource(use, { focus: false });
  if (uses.length > 1) flashStatus(`${asset.name}: ${findState.index + 1} of ${uses.length}`);
}

async function trashImage(asset) {
  const used = usedImages.has(asset.path);
  const ok = await ask({
    message: `Move ${asset.name} to the trash?`,
    detail: used
      ? "The document shows it, so it won't compile until those images are taken out too."
      : "You can get it back from the trash.",
    confirm: "Move to Trash",
    cancel: "Cancel",
  });
  if (!ok) return;
  try {
    await invoke("trash_file", { path: asset.path });
  } catch (e) {
    alertError(`Couldn't move ${asset.name} to the trash.`, e);
    return;
  }
  await refreshProjectFiles();
  triggerCompile();
}

const resources = createResources(resourcesPanelEl, {
  onInsert: (asset, style) => {
    if (project.kind === "folder" && asset) insertImagesInEditor([asset.path], style);
  },
  onFind: (asset) => asset && showImageUses(asset),
  onReveal: (path) => reveal(path),
  onTrash: (asset) => asset && trashImage(asset),
  onImport: (files) => addImageFiles(files),
  onAdd: () => chooseImages(),
  size: settings.thumbSize,
  onSize: (size) => {
    settings.thumbSize = size;
    saveSettings(settings);
  },
});

/* =====================================================================
   Git
   --------------------------------------------------------------------- */

/** Brings up a panel of the sidebar (see SIDEBAR_TABS). */
function showSidebarTab(tab) {
  if (hooks.showPanel) return hooks.showPanel(tab);
  toggleSidebar(true);
  setSidebarTab(tab);
}

const showGit = () => showSidebarTab("git");

const searchPanel = createSearchPanel(searchPanelEl, {
  files() {
    if (project.kind === "file") return [{ path: activePath, rel: fileName(activePath) }];
    const listed = project.files.filter((f) => !f.is_dir && isVisibleFile(f.name));
    return listed.map((f) => ({ path: f.path, rel: f.rel_path, size: f.size }));
  },
  text(path) {
    if (path === activePath) return getDocText(view);
    return buffers.get(path)?.state.doc.toString() ?? null;
  },
  read: readText,
  async open(path, from, to) {
    places.leave();
    if (path !== activePath && !(await loadFileIntoView(path))) return;
    const { length } = view.state.doc;
    view.dispatch({
      selection: { anchor: Math.min(from, length), head: Math.min(to, length) },
      effects: EditorView.scrollIntoView(Math.min(from, length), { y: "center" }),
    });
  },
  replace: (byPath) => changeFiles(byPath),
  leave: () => view.focus(),
});

function findInFiles() {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  showSidebarTab("search");
  searchPanel.focus(selected.includes("\n") ? "" : selected);
}

const git = createGit({
  panelEl: gitPanelEl,
  chipEl: document.getElementById("git-chip"),
  badgeEl: document.getElementById("git-badge"),
  project: () =>
    project.kind === "folder"
      ? { root: project.root, name: fileName(project.root), files: project.files }
      : null,
  saveAll,
  hold: holdProject,
  openFile: (path) => loadFileIntoView(path),
  flash: flashStatus,
  show: showGit,
  changed: renderFileTree,
  moved: projectMoved,
  isMedia: (name) => IMAGE_FILE.test(name),
  settings,
});

/* =====================================================================
   Commands: the keyboard, the toolbar and the command palette
   --------------------------------------------------------------------- */

const commandOf = ({ key }) => `setting.${key}`;

const commands = createCommands({
  more: SWITCHES.map((row) => ({
    id: commandOf(row),
    title: row.title,
    group: "Settings, on or off",
    where: "app",
    keys: [],
  })),
  overrides: settings.shortcuts,
  mac: isMac,
  changed() {
    saveSettings(settings);
    showShortcuts(commands);
  },
  available(where) {
    if (where === "anywhere") return true;
    if (dialogOpen()) return false;
    if (where === "tabs" && (!hasTabs() || viewMode === "preview" || isKeyInPopOut)) return false;
    return where === "app" || Boolean(project.kind && !home.visible);
  },
  // A text field other than the editor has the keyboard.
  typing() {
    const { activeElement } = document;
    if (activeElement?.matches("input, textarea, select, .tree-row, .outline-item")) return true;
    // Another small editor, but for a table's cells, which are part of the text.
    const editor = activeElement?.closest(".cm-editor");
    return Boolean(editor && editor !== view.dom && !editor.closest(".cm-v-table"));
  },
  taken: (event) => isForPick(event) || isForVim(event, view),
});

// The commands run last, which the palette lists first.
let recentCommands = [];

async function pickCommand() {
  const isListed = ({ id }) =>
    id !== "app.commands" && !id.startsWith("setting.") && commands.canRun(id);
  const list = commands.all().filter(isListed);
  const recency = ({ id }) => {
    const at = recentCommands.indexOf(id);
    return at < 0 ? recentCommands.length : at;
  };
  const items = list
    .sort((a, b) => recency(a) - recency(b))
    .map((c) => ({
      label: c.title,
      detail: c.group,
      keys: shortcutLabel(commands, c.id),
      value: c.id,
    }));
  const id = await quickPick({
    placeholder: "Type a command or a setting…",
    items: [...items, ...settingItems()],
    score: commandScore,
    empty: "No command or setting matches",
  });
  if (!id) return;
  if (id.key) return changeSetting(id);
  recentCommands = [id, ...recentCommands.filter((x) => x !== id)].slice(0, 5);
  commands.run(id);
}

/** The settings, which the palette has after the commands. */
const settingItems = () =>
  settingsMenu.list().map((row) => ({
    label: row.title,
    detail: ["Setting", row.place[0], row.value].filter(Boolean).join(" · "),
    keys: row.control === "switch" ? shortcutLabel(commands, commandOf(row)) : "",
    value: row,
  }));

// What has the words typed in it comes first, commands before settings. Then come the
// commands that only have the letters; settings have to be asked for by their words.
function commandScore(query, { label, detail, value }) {
  const isSetting = Boolean(value.key);
  const text = isSetting ? `setting ${value.place.join(" ")} ${label}` : `${detail} ${label}`;
  const words = query.toLowerCase().split(/\s+/);
  const isIn = query && words.every((word) => text.toLowerCase().includes(word));
  if (isSetting && !isIn) return -1;
  const score = Math.max(fuzzyScore(query, label), fuzzyScore(query, text));
  return isIn ? 100 + score - (isSetting ? 4 : 0) : score;
}

/** Changes the setting of a row right away if it's a matter of choosing, or shows it. */
async function changeSetting({ key, title, control, options, page }) {
  if (control === "switch") {
    settingsMenu.change(key, !settings[key]);
    return flashStatus(`${title}: ${settings[key] ? "on" : "off"}`);
  }
  if (control !== "select") return settingsMenu.open(page, key);
  const value = await quickPick({
    placeholder: title,
    items: Object.entries(options).map(([value, label]) => ({ label, value })),
    selected: settings[key],
  });
  if (value !== undefined) settingsMenu.change(key, value);
}

async function pickTheme() {
  const key = themeKey();
  const before = settings[key];
  const show = (theme) => {
    settings[key] = theme;
    applySettings();
  };
  const theme = await quickPick({
    placeholder: "Choose a theme…",
    items: Object.entries(THEMES).map(([value, label]) => ({ label, value })),
    selected: before,
    onSelect: (value) => value && show(value),
  });
  show(theme ?? before);
  saveSettings(settings);
}

let symbols = null; // the engine's list, once it was needed

async function insertSymbol() {
  symbols ??= await invoke("list_symbols");
  const symbol = await pickSymbol(symbols);
  if (!symbol) return;
  const { from } = view.state.selection.main;
  const mode = isTypst(activePath ?? ".typ") ? modeForInsert(view.state, from) : "string";
  const text = symbolMarkup(symbol, mode);
  // Next to a letter, a name in math would be part of a longer one.
  const joined = mode === "math" && /[\p{L}\p{N}]$/u.test(view.state.sliceDoc(from - 1, from));
  insertSnippet(view, joined ? ` ${text}` : text);
}

/** Puts one of the user's snippets in, around what's selected if it has a place for that. */
async function chooseSnippet() {
  const snippets = settings.snippets.filter(({ name, text }) => name && text);
  if (!snippets.length) return settingsMenu.open("snippets");
  const text = await pickSnippet(snippets);
  if (text) insertOwnSnippet(view, text);
}

/** The packages in Typst Universe, or null if they can't be had (having said why). */
async function listPackages() {
  flashStatus("Getting the list of packages…");
  try {
    const packages = await invoke("list_packages");
    updateStatus();
    return somethingOpen() ? null : packages; // something else is being done by now
  } catch (e) {
    alertError("Couldn't get the list of packages.", e);
    return null;
  }
}

/** The change that puts a reference to `target` where the cursor is. */
function referenceHere(target) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);
  const insert = referenceTo(target, {
    mode: modeForInsert(state, from),
    before: state.sliceDoc(state.doc.lineAt(from).from, from),
    after: state.sliceDoc(to, Math.min(to + 20, state.doc.lineAt(to).to)),
    // The DOI that a source was added by makes way for it. Other text stays.
    selected: target.kind === "source" && isJustDoi(selected) ? "" : selected,
  });
  return { from, to, insert };
}

/**
 * The document that a source is added to, and what it has already: `main`, its main file;
 * `all` the project's files of sources and `used` those it reads; `hasOne`, whether it
 * has a #bibliography; and `entries`, `{ key, doi, path }` of all the files.
 */
async function bibliography() {
  const { files, root } = project;
  const all = files.filter((f) => /\.bib$/i.test(f.name)).map((f) => f.path);
  const read = async (path) => (buffers.has(path) ? openText(path).toString() : readText(path));
  const rel = (path) => relativePath(path);
  const full = (path) => files.find((f) => f.rel_path === path)?.path;
  const partsOf = (path) =>
    documentParts(rel(path), (it) => (full(it) ? read(full(it)) : Promise.resolve("")));

  let main = previewTarget();
  let used = main === previewedPath ? all.filter((path) => previewSources?.has(path)) : [];
  let parts = null;
  if (!used.length) {
    parts = await partsOf(main);
    // Until that compiles, it's only assumed that the open one is part of it.
    if (
      isTypst(activePath) &&
      !parts.files.has(rel(activePath)) &&
      !(main === previewedPath && previewSources?.has(activePath))
    ) {
      parts = await partsOf((main = activePath));
    }
    used = all.filter((path) => parts.named.has(rel(path)));
  }
  const entries = await Promise.all(
    all.map(async (path) => entriesIn(await read(path)).map((entry) => ({ ...entry, path }))),
  );
  // It may name one that isn't there yet.
  const missing = [...(parts?.named ?? [])].find((path) => !full(path) && /\.bib$/i.test(path));
  return {
    ...{ main, all, used, hasOne: used.length > 0 || parts.hasOne, entries: entries.flat() },
    missing: missing && `${root.replace(/[\\/]$/, "")}/${missing}`,
  };
}

/** Looks up a publication by its DOI, adds it to the project's sources and cites it. */
async function addSource() {
  if (project.kind !== "folder") return flashStatus("Open a folder to keep sources in it.");
  if (!isTypst(previewTarget())) return flashStatus("Open a Typst file first.");
  const key = syncKey();
  const { from, to } = view.state.selection.main;
  const doi = field(
    "DOI or address",
    { value: findDoi(view.state.sliceDoc(from, Math.min(to, from + 500))) ?? "" },
    "Like 10.1002/j.1538-7305.1948.tb01338.x, or a paper's page on arXiv. It's looked up at doi.org.",
  );
  // What to cite it by, the file it's in or goes in, and its entry if that's to be added.
  let source = null;
  let sources;
  const ok = await showDialog({
    title: "Add a source",
    body: [doi],
    submit: "Add",
    async onSubmit() {
      const wanted = findDoi(doi.input.value);
      if (!wanted) throw new Error("There's no DOI in that. They begin with “10.” and a number.");
      sources = await bibliography();
      const { main, all, used, hasOne, missing, entries } = sources;
      const same = entries.filter((it) => it.doi && sameDoi(it.doi, wanted));
      // One in a file that the document doesn't read is no use, unless it can read that.
      const known = same.find(({ path }) => used.includes(path)) ?? (hasOne ? null : same[0]);
      if (known) return void (source = { label: known.key, path: known.path });
      const entry = readEntry(await invoke("look_up_doi", { doi: wanted }));
      if (!entry) throw new Error("What doi.org says about it can't be read.");
      const label = sourceKey(
        entry,
        entries.map((it) => it.key),
      );
      const text = writeEntry(entry, label);
      const wrong = await invoke("check_sources", { text });
      // It would take all the other sources in the file with it.
      if (wrong) throw new Error(`Typst can't read what doi.org says about it: ${wrong}`);
      const path = used[0] ?? missing ?? all[0] ?? `${dirName(main)}/refs.bib`;
      source = { label, path, entry: text };
    },
  });
  if (!ok || key !== syncKey()) return;

  const { main, all, used, hasOne, missing } = sources;
  const { label, path, entry } = source;
  const isNew = !all.includes(path);
  const changes = new Map();
  const add = (file, change) => changes.set(file, [...(changes.get(file) ?? []), change]);
  const append = async (file, text) => {
    const doc = file === key ? view.state.doc : (await ensureBuffer(file)).state.doc;
    const cited = changes.get(file)?.some(({ to }) => to === doc.length);
    const breaks =
      (cited || doc.line(doc.lines).length ? "\n" : "") + (cited || doc.length ? "\n" : "");
    add(file, { from: doc.length, insert: breaks + text });
  };
  let selection = null;
  try {
    if (isTypst(activePath)) {
      const cite = referenceHere({ kind: "source", label });
      add(key, cite);
      selection = { anchor: cite.from + cite.insert.length };
    }
    if (entry && isNew) await invoke("create_file", { path, content: entry });
    else if (entry) await append(path, entry);
    if (!hasOne) {
      const from = path.slice(project.root.length).replaceAll("\\", "/").replace(/^\/+/, "");
      await append(main, `#bibliography("${writePath(from, relativePath(main))}")\n`);
    }
  } catch (e) {
    return alertError("Couldn't add the source.", e);
  }
  if (!(await changeFiles(changes, { userEvent: "input", selection }))) return;
  if (entry && isNew) await refreshProjectFiles();
  view.focus();
  const where = fileName(path);
  if (hasOne && !used.includes(path) && path !== missing) {
    // Which files it reads is worked out by code, so where to add this is up to them.
    const message = `The source is in ${where}, as “${label}”.`;
    const detail = "The document's #bibliography has to read that file too.";
    return ask({ message, detail, buttons: ["OK"] });
  }
  flashStatus(entry ? `Added to ${where} as ${label}` : `It's in ${where} already, as ${label}`);
}

/** Refers to something in the document, or a source, giving it a label if need be. */
async function insertReference() {
  const key = syncKey();
  if (!isTypst(activePath ?? ".typ") || !(await engineReady())) return;
  const targets = await invoke("list_references");
  const picked = await pickReference(targets);
  if (!picked || key !== syncKey()) return;
  const changes = new Map();
  let target = picked;
  if (!picked.label) {
    target = { ...picked, label: newLabel(picked, targets) };
    const { place, before } = picked;
    const file = place.untitled ? UNTITLED : place.path;
    const from = place.offset - before.length;
    const label = ` <${target.label}>`;
    // The text may have changed since, so what comes before the place is checked.
    if (file !== key) {
      const insert = before + label;
      changes.set(file, [{ from, to: place.offset, insert, expect: before }]);
    } else {
      if (view.state.sliceDoc(from, place.offset) !== before) return flashStatus(TRY_AGAIN);
      changes.set(file, [{ from: place.offset, insert: label }]);
    }
  }
  const { from, to, insert } = referenceHere(target);
  const here = [...(changes.get(key) ?? []), { from, to, insert }];
  const [label] = here;
  const moved = here.length > 1 && label.from <= from ? label.insert.length : 0;
  await changeFiles(changes.set(key, here), {
    userEvent: "input",
    selection: { anchor: from + moved + insert.length },
  });
  view.focus();
}

async function insertPackage() {
  const packages = await listPackages();
  const chosen = packages && (await pickPackage(packages));
  if (!chosen) return;
  const text = getDocText(view);
  const there = packagesIn(text).find(({ name }) => name === chosen.name);
  if (there) {
    flashStatus(`${chosen.name} is imported already.`);
    places.leave();
    return goTo(there.from);
  }
  const at = importPlace(text);
  const start = at > 0 && text[at - 1] !== "\n" ? "\n" : "";
  const line = `${start}#import "@preview/${chosen.name}:${chosen.version}": *`;
  const end = at + line.length;
  // The * is selected, to be replaced by names.
  await changeFiles(new Map([[syncKey(), [{ from: at, to: at, insert: `${line}\n` }]]]), {
    userEvent: "input",
    selection: { anchor: end - 1, head: end },
  });
  view.focus();
}

/** The text of the project's Typst files as they are in the editor, by path. */
async function projectTexts() {
  if (project.kind !== "folder") return new Map([[syncKey(), getDocText(view)]]);
  const paths = project.files.filter((f) => !f.is_dir && isTypst(f.name)).map((f) => f.path);
  const texts = await Promise.all(
    paths.map((path) =>
      path === activePath
        ? getDocText(view)
        : (buffers.get(path)?.state.doc.toString() ?? readText(path).catch(() => "")),
    ),
  );
  return new Map(paths.map((path, i) => [path, texts[i]]));
}

async function updatePackages() {
  const packages = await listPackages();
  if (!packages) return;
  const newest = new Map(packages.map(({ name, version }) => [name, version]));
  const { changes, packages: outdated } = packageUpdates(await projectTexts(), newest);
  if (!outdated.length) return flashStatus("The packages in use are the newest there are.");
  const sure = await ask({
    message: `Update ${outdated.length === 1 ? outdated[0].name : `${outdated.length} packages`}?`,
    detail: [
      ...outdated.map(({ name, from, to }) => `${name} ${from} → ${to}`),
      "",
      "The document may need changes for a newer version. You can undo it in each file.",
    ].join("\n"),
    confirm: "Update",
    cancel: "Cancel",
  });
  if (sure) await changeFiles(changes);
}

const inFolder = () => project.kind === "folder";

/** The folder the open file is in, relative to the project ("" at its top). */
function folderOfActive() {
  const rel = project.files.find((f) => f.path === activePath)?.rel_path ?? "";
  return rel.split("/").slice(0, -1).join("/");
}

const isInUse = ({ key }) => settingsMenu.list().some((row) => row.key === key);
commands.bind(
  Object.fromEntries(
    SWITCHES.map((row) => [
      commandOf(row),
      { run: () => changeSetting(row), enabled: () => isInUse(row) },
    ]),
  ),
);

/** A command that does the visual editor's `action` there, and `source` to the source. */
const formatting = (action, source) => () => (isVisual() ? runAction(view, action) : source());

/** A command that's only for the source. */
const inSource = (run) => ({ run, enabled: () => !isVisual() });

/** Has the line at the cursor be text rather than a heading. */
function makePlain() {
  const { doc, selection } = view.state;
  const marks = /^\s*(=+)\s/.exec(doc.lineAt(selection.main.from).text)?.[1];
  if (marks) setHeading(view, marks.length);
}

/** Moves the lines at the cursor, or what they are: a paragraph or an item. */
function moveLines(step) {
  if (!isVisual()) return step < 0 ? moveLineUp(view) : moveLineDown(view);
  const editor = activeView(view);
  const spec = moveBlocks(editor.state, step);
  if (spec) editor.dispatch(spec);
}

const EDITOR_MODES = ["visual", "page", "source"];

commands.bind({
  "app.commands": pickCommand,
  "app.settings": () => (settingsMenu.visible ? settingsMenu.close() : openSettings()),
  "app.shortcuts": () => openSettings("keyboard"),
  "app.projects": goHome,
  "app.recent": pickProject,
  "app.theme": pickTheme,

  "file.newProject": () => home.newProject(),
  "file.open": openFile,
  "file.openFolder": openFolder,
  "file.goTo": { run: pickFile, enabled: inFolder },
  "file.closeTab": () => closeTab(),
  "file.reopenTab": reopenTab,
  "file.nextTab": () => stepTab(1),
  "file.previousTab": () => stepTab(-1),
  "file.recent": { run: () => pickRecentFile(heldModifier), enabled: inFolder },
  "file.new": { run: () => fileActions.create(folderOfActive()), enabled: inFolder },
  "file.rename": { run: () => fileActions.rename(activePath), enabled: inFolder },
  "file.duplicate": { run: () => fileActions.duplicate(activePath), enabled: inFolder },
  "file.history": { run: () => showEarlier(activePath), enabled: () => Boolean(activePath) },
  "file.save": saveFile,
  "file.saveAs": saveFileAs,
  "file.saveTemplate": { run: saveTemplate, enabled: inFolder },
  "file.export": () => exporting.toggle(),
  "file.exportAgain": { run: exporting.again },
  "file.print": { run: exporting.print },

  "edit.undo": () => undo(view),
  "edit.redo": () => redo(view),
  "edit.find": () => (usingPreview() ? findInPreview() : openFind(view)),
  "edit.findInFiles": { run: findInFiles, enabled: () => project.kind !== "scratch" },
  "edit.definition": () => goToDefinition(),
  "edit.uses": findUses,
  "edit.parameters": () => language.signature.show(view),
  "edit.rename": renameUses,
  "edit.goToHeading": chooseHeading,
  "edit.sectionUp": () => sectionOf().then((section) => moveSectionBy(section, -1)),
  "edit.sectionDown": () => sectionOf().then((section) => moveSectionBy(section, 1)),
  "edit.sectionOut": () => sectionOf().then(moveSectionOut),
  "edit.promote": () => sectionOf().then((section) => changeSectionLevel(section, -1)),
  "edit.demote": () => sectionOf().then((section) => changeSectionLevel(section, 1)),
  "edit.goToLine": goToLine,
  "edit.problems": chooseProblem,
  "edit.todos": chooseTodo,
  "edit.nextProblem": () => stepProblem(1),
  "edit.fix": fixProblem,
  "edit.spelling": checkSpelling,
  "edit.format": formatDocument,
  "edit.previousProblem": () => stepProblem(-1),
  "view.goToPage": goToPage,
  "view.find": findInPreview,
  "edit.back": { run: () => places.back(), enabled: () => places.canGoBack() },
  "edit.forward": { run: () => places.forward(), enabled: () => places.canGoForward() },
  "edit.comment": () => toggleComment(activeView(view)),
  "edit.nextMatch": () => selectNextOccurrence(activeView(view)),
  "edit.allMatches": () => {
    if (view.state.selection.main.empty) selectNextOccurrence(view); // the word there
    selectSelectionMatches(view);
  },
  "edit.cursorUp": () => addCursorAbove(view),
  "edit.cursorDown": () => addCursorBelow(view),
  "edit.grow": growSelection,
  "edit.shrink": shrinkSelection,
  "edit.lineUp": () => moveLines(-1),
  "edit.lineDown": () => moveLines(1),
  "edit.copyLine": () => copyLineDown(activeView(view)),
  "edit.deleteLine": () => deleteLine(activeView(view)),
  "edit.joinLines": () => joinSelected(view),
  "edit.sortLines": () => sortSelected(view),
  "edit.upper": () => setCase(view, "upper"),
  "edit.lower": () => setCase(view, "lower"),
  "edit.title": () => setCase(view, "title"),
  "edit.convert": convertSelection,
  "edit.fold": inSource(() => foldHere(view)),
  "edit.unfold": inSource(() => unfoldCode(view)),
  "edit.foldAll": inSource(() => foldAll(view)),
  "edit.unfoldAll": inSource(() => unfoldAll(view)),

  "format.text": formatting("text", () => makePlain()),
  "format.bold": formatting("bold", () => wrapSelection(view, "*", "*")),
  "format.italic": formatting("italic", () => wrapSelection(view, "_", "_")),
  "format.underline": formatting("underline", () => wrapSelection(view, "#underline[", "]")),
  "format.strike": formatting("strike", () => wrapSelection(view, "#strike[", "]")),
  "format.highlight": formatting("highlight", () => wrapSelection(view, "#highlight[", "]")),
  "format.super": formatting("super", () => wrapSelection(view, "#super[", "]")),
  "format.sub": formatting("sub", () => wrapSelection(view, "#sub[", "]")),
  "format.smallcaps": formatting("smallcaps", () => wrapSelection(view, "#smallcaps[", "]")),
  "format.h1": formatting("h1", () => setHeading(view, 1)),
  "format.h2": formatting("h2", () => setHeading(view, 2)),
  "format.h3": formatting("h3", () => setHeading(view, 3)),
  "format.list": formatting("list", () => setList(view, "-")),
  "format.numbered": formatting("numlist", () => setList(view, "+")),
  "format.quote": formatting("quote", () => wrapSelection(view, "#quote(block: true)[", "]")),
  "format.code": formatting("code", () => wrapSelection(view, "`", "`")),
  "format.codeBlock": formatting("codeBlock", () => insertSnippet(view, "\n```\n$|\n```\n")),
  "format.math": formatting("mathInline", () => wrapSelection(view, "$", "$")),
  "format.mathBlock": formatting("mathBlock", () => insertSnippet(view, "\n$ $| $\n")),
  "format.link": formatting("link", () => wrapSelection(view, '#link("https://")[', "]")),
  "format.image": () =>
    isVisual() ? chooseAndInsertImages() : insertSnippet(view, '#image("$|")'),
  "format.table": formatting("table", () => tables.open()),
  "format.rule": formatting("rule", () => insertSnippet(view, "\n#line(length: 100%)\n")),
  "format.footnote": formatting("footnote", () => insertSnippet(view, "#footnote[$|]")),
  "format.pageBreak": formatting("pagebreak", () => insertSnippet(view, "\n#pagebreak()\n")),
  "format.outline": formatting("outline", () => insertSnippet(view, "\n#outline()\n")),
  "format.comment": formatting("comment", () => insertSnippet(view, "\n// $|\n")),

  "table.rowAbove": inSource(() => tables.change("rowAbove")),
  "table.rowBelow": inSource(() => tables.change("rowBelow")),
  "table.columnLeft": inSource(() => tables.change("columnLeft")),
  "table.columnRight": inSource(() => tables.change("columnRight")),
  "table.moveUp": inSource(() => tables.change("moveUp")),
  "table.moveDown": inSource(() => tables.change("moveDown")),
  "table.moveLeft": inSource(() => tables.change("moveLeft")),
  "table.moveRight": inSource(() => tables.change("moveRight")),
  "table.deleteRow": inSource(() => tables.change("deleteRow")),
  "table.deleteColumn": inSource(() => tables.change("deleteColumn")),

  "insert.reference": formatting("reference", insertReference),
  "insert.source": addSource,
  "insert.symbol": insertSymbol,
  "insert.package": insertPackage,
  "insert.snippet": chooseSnippet,
  "insert.updatePackages": updatePackages,

  "view.sidebar": () => toggleSidebar(),
  "view.outline": () => showSidebarTab("outline"),
  "view.words": showWords,
  "view.pages": () => showSidebarTab("pages"),
  "view.images": () => showSidebarTab("images"),
  "view.git": () => {
    showGit();
    git.focus();
  },
  "view.editor": () => setViewMode("editor"),
  "view.both": () => setViewMode("both"),
  "view.preview": () => setViewMode("preview"),
  "view.below": togglePreviewBelow,
  "view.focus": () => setFocusMode(!focusMode),
  "view.window": { run: togglePreviewWindow, enabled: () => !isPage() },
  "view.nextMode": () =>
    setEditorMode(EDITOR_MODES[(EDITOR_MODES.indexOf(settings.editorMode) + 1) % 3]),
  "view.asVisual": () => setEditorMode("visual"),
  "view.asPage": () => setEditorMode("page"),
  "view.asSource": () => setEditorMode("source"),
  "view.zoomIn": () => setZoom(zoomPercent + 10),
  "view.zoomOut": () => setZoom(zoomPercent - 10),
  "view.zoomReset": () => setZoom(100),
  "view.zoomFit": fitZoom,
  "view.zoomPage": fitWholePage,
  "view.present": () => present(),
  "view.single": () => choosePageLayout("single"),
  "view.spread": () => choosePageLayout("spread"),
  "view.pairs": () => choosePageLayout("pairs"),
});
showShortcuts(commands);

// The modifier key that's down while a command runs that was called with Tab.
let heldModifier = null;
window.addEventListener(
  "keydown",
  (e) => {
    const down = e.ctrlKey ? "Control" : e.metaKey ? "Meta" : e.altKey ? "Alt" : null;
    heldModifier = e.key === "Tab" ? down : null;
    commands.onKeyDown(e);
    heldModifier = null;
  },
  true,
);
function runCommandOf(e) {
  const button = e.target.closest?.("button[data-command]");
  if (button) commands.run(button.dataset.command);
}
document.addEventListener("click", runCommandOf);

/* =====================================================================
   Boot
   --------------------------------------------------------------------- */

applyZoom();
applyStatusLine();
renderFileTree();
if (startMode === "page") {
  settings.editorMode = startMode;
  switchEditor();
}

// Closing the window: save (or ask about) unsaved files first.
let closing = false;
onCloseRequested(async () => {
  if (closing) return;
  closing = true;
  try {
    const leave = await settleUnsaved();
    if (!leave) return stayOpen();
    await leave();
    flushProjectState();
    if (!settings.restoreSession) projects.close();
    await Promise.all([saveThumbnail(), saveLastPages()]);
    closeWindow();
  } finally {
    closing = false;
  }
});

// Before recents, the last project lived in localStorage: carry it over once.
async function migrateLegacyProject() {
  const LEGACY_KEY = "galley.project.v1";
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(LEGACY_KEY) || "null");
    localStorage.removeItem(LEGACY_KEY);
  } catch {}
  if (!saved?.root) return null;
  await projects.open({ kind: "folder", path: saved.root });
  await projects.update(saved.root, {
    state: { activePath: saved.activePath, collapsed: saved.collapsed ?? [] },
  });
  return saved.root;
}

/** Opens what was asked for, or was open last, or the projects screen. */
export async function boot() {
  onOpenRequest(({ root, file }) => openFolderProject(root, file));
  try {
    const launch = await takeLaunchTarget();
    if (launch && (await openFolderProject(launch.root, launch.file))) return;
    const legacy = await migrateLegacyProject();
    const last = legacy ? { kind: "folder", id: legacy } : await projects.session();
    if (last && settings.restoreSession) {
      const opened =
        last.kind === "file"
          ? await openLoneFile(last.id, { quiet: true })
          : await openFolderProject(last.id, null, { quiet: true });
      if (opened) return;
    }
  } catch (e) {
    console.warn("restoring the last session failed:", e);
  }
  showHome();
}

/**
 * What the phone's interface is built on (src/mobile/), which puts its own
 * functions in `hooks`. The Android app calls `boot` once that's in place; see
 * android/web/main.js.
 */
export const workspace = {
  hooks,
  view,
  settings,
  project,
  home,
  git,
  resources,
  settingsMenu,
  get activePath() {
    return activePath;
  },
  get viewMode() {
    return viewMode;
  },
  get pageCount() {
    return pageCount;
  },
  get zoom() {
    return zoomPercent;
  },
  get pageLayout() {
    return pageLayout;
  },
  get previewedPath() {
    return previewedPath;
  },
  setViewMode(mode) {
    if (mode === viewMode) return;
    applyViewMode(mode);
    saveProjectState();
  },
  saveSettings: () => saveSettings(settings),
  applySettings,
  setSidebarTab,
  setZoom,
  setPageLayout,
  openFolderProject,
  loadFileIntoView,
  refreshProjectFiles,
  saveAll,
  saveFileAs,
  saveProjectState,
  flushProjectState,
  saveThumbnail,
  settleUnsaved,
  setEntry,
  moveFile,
  trashFile,
  closeProject,
  trashImage,
  showImageUses,
  showSource,
  newProjectFile,
  chooseImages,
  goHome,
  goBack,
  pickFile,
  openSettings,
  compileNow,
  engineReady,
  addImagePaths,
  insertImagesInEditor,
  blockFor,
  goToDiagnostic,
  syncPreviewToCursor() {
    cursorSyncPending = true;
    return syncPreviewToCursor();
  },
  textOf: (path) =>
    path === activePath ? getDocText(view) : buffers.get(path)?.state.doc.toString(),
  /** The files that are open, as `[path, state]`. */
  openStates: () =>
    [...buffers].map(([path, buf]) => [path, path === activePath ? view.state : buf.state]),
  isCompiling: () => compiling || Boolean(compileTimer),
};

if (!isPhone) boot().then(() => settings.previewWindow && !isPage() && popOut.open());

if (import.meta.env.DEV) import("./bench.js");
