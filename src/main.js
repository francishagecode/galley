import "./fonts.css";
import "./projects.css";
import "./images.css";
import "./settings.css";
import "./git.css";
import "./visual/visual.css";
import "./page/page.css";
import "./chrome.js";
import {
  ask,
  closeWindow,
  connectLive,
  editMenu,
  git as gitCall,
  invoke,
  isPhone,
  onCloseRequested,
  onFilesChanged,
  onOpenRequest,
  open,
  pageImageUrl,
  pathForFile,
  projects,
  reveal,
  save,
  takeLaunchTarget,
  watch,
} from "./platform.js";
import { Annotation, ChangeSet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isolateHistory, redo, undo } from "@codemirror/commands";
import {
  cellExtensions,
  createEditor,
  createEditorState,
  wrapSelection,
  prefixLines,
  insertSnippet,
  getDocText,
  gotoOffset as gotoSource,
  applyOptions,
  openFind,
  showDiagnostics,
} from "./editor.js";
import { dialogOpen } from "./dom.js";
import { createGit } from "./git.js";
import { askClone, askIdentity } from "./git-dialogs.js";
import { createHome } from "./home.js";
import { pointOut } from "./marked.js";
import { createSettingsMenu, LIGHT_THEMES, THEMES } from "./settings.js";
import { quickPick, showContextMenu } from "./ui.js";
import { createResources, IMAGE_FILE, ASSET_MIME, typstPath, typstString } from "./resources.js";
import { createArrange, defaultWidth } from "./arrange.js";
import {
  actionStates,
  cursorOffset,
  goTo as goToVisual,
  labelsIn,
  placeBlock,
  runAction,
} from "./visual/actions.js";
import { refreshVisual } from "./visual/index.js";
import { createPageEditor } from "./page/index.js";
import { PHONE_SETTINGS } from "./mobile/settings.js";

const DEFAULT_DOC = `= Hello, Typst!

This is a scratch document: try things out here. Save it to keep it.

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

const SETTINGS_KEY = "galley.settings.v2";
// Bumped by UI changes that migrate saved settings. 2: Carbon replaced Mariana
// as the default theme. 3: Midnight replaced Carbon, and JetBrains Mono the
// system's monospace font.
const UI_VERSION = 3;
const DEFAULT_SETTINGS = {
  fontFamily: "'JetBrains Mono', ui-monospace, monospace",
  fontSize: 14, // px
  lineHeight: 16, // tenths -> 1.6
  tabSize: 2,
  theme: "midnight",
  darkPages: false, // the preview's pages too, in a dark theme
  lineNumbers: true,
  editorMode: "visual", // or "page", on the pages, or "source", the Typst as it's written
  sidebarVisible: true,
  autosave: true,
  autosaveDelay: 1000, // ms of idle before autosave fires
  sidebarTab: "outline", // the sidebar's lower section: "outline", "images" or "git"
  thumbSize: "m", // the images' thumbnails: "s", "m" or "l"
  gitNewProjects: true, // track new projects with Git
  gitMedia: "git", // how they keep media: "git", "lfs" or "local"
  gitAutoFetch: true, // look for new commits on the server now and then
  uiVersion: UI_VERSION,
  ...(isPhone && PHONE_SETTINGS),
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const stored = JSON.parse(raw);
    const s = { ...DEFAULT_SETTINGS, ...stored };
    // Move settings still at an old default to the new one, once; picking the
    // old one again afterwards sticks.
    if (!(stored.uiVersion >= UI_VERSION)) {
      if (s.theme === "carbon" || (s.theme === "mariana" && !(stored.uiVersion >= 2))) {
        s.theme = DEFAULT_SETTINGS.theme;
      }
      if (s.fontFamily === "ui-monospace, 'SF Mono', Menlo, monospace") {
        s.fontFamily = DEFAULT_SETTINGS.fontFamily;
      }
      s.uiVersion = UI_VERSION;
      saveSettings(s);
    }
    return s;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(s) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {}
}

const settings = loadSettings();

// The phone has an editor of its own, for the source.
/** Whether the text is shown the way it reads, rather than its source. */
const isVisual = () => !isPhone && settings.editorMode !== "source";
/** Whether that's on the pages themselves. */
const isPage = () => !isPhone && settings.editorMode === "page";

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
  entry: null, // the main file the preview compiles ("folder" only)
  missingEntry: null, // the main file, while the branch that's out hasn't got it
};

// Files the main file read (imports, includes) when it last compiled, or null
// when it hasn't yet. A file outside this set previews on its own.
let entrySources = null;
// What the preview shows: the file compiled last (null: the scratch document).
let previewedPath;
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

/** Sends every open file in full with the next compile, under a new session. */
function restartSync() {
  session++;
  for (const sync of syncByFile.values()) sync.hash = null;
}

const statusEl = document.getElementById("status");
const crumbProjectEl = document.getElementById("crumb-project");
const crumbFileEl = document.getElementById("crumb-file");
const crumbsEl = document.getElementById("crumbs");
const previewEl = document.getElementById("preview");
const errorBoxEl = document.getElementById("error-box");
const splitEl = document.getElementById("split");
const resizerEl = document.getElementById("resizer");
const viewModeSeg = document.getElementById("view-mode-seg");
const zoomLevelEl = document.getElementById("zoom-level");
const previewScrollEl = document.querySelector(".preview-scroll");
const exportBtn = document.getElementById("btn-export");
const exportPanel = document.getElementById("export-panel");

// A toolbar popover: opened by its button, closed by it, by a click outside or
// by Escape.
function makePopover(panel, btn, { onOpen } = {}) {
  function toggle(force) {
    const isOpen = !panel.hidden;
    const next = force !== undefined ? force : !isOpen;
    panel.hidden = !next;
    btn.classList.toggle("is-active", next);
    if (next) onOpen?.();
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
  if (!reload) {
    dirty = true;
    const buf = activePath && buffers.get(activePath);
    if (buf) buf.dirty = true;
  }
  if (update.changes) {
    const s = getSyncState();
    s.pending = s.pending.compose(update.changes);
    arrange.mapChanges(activePath, update.changes);
  }
  updateStatus();
  scheduleCompile();
  scheduleOutline();
  if (!reload) scheduleAutosave();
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

function editorOptions() {
  return {
    lineNumbers: settings.lineNumbers,
    tabSize: settings.tabSize,
    visual: isVisual() && !isPage() ? visualHost : null,
    page: isPage() ? pageHost : null,
    onCursor(update) {
      onCursorMoved();
      hooks.cursorMoved?.(update);
    },
    extensions: hooks.editorExtensions,
    completions: hooks.completions,
    touch: isPhone,
    domHandlers: { dragover: onEditorDragOver, drop: onEditorDrop, paste: onEditorPaste },
  };
}

function newEditorState(text, path = null) {
  const undo = path && hooks.undoOf?.(path, text);
  return createEditorState(text, handleEdit, { ...editorOptions(), undo });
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
  onPaste: (event) => onEditorPaste(event),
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
  applyOptions(view, editorOptions());
  scheduleToolbar();
}

/* =====================================================================
   Settings → DOM
   --------------------------------------------------------------------- */

const lightMode = matchMedia("(prefers-color-scheme: light)");
lightMode.addEventListener("change", applySettings);

function applySettings() {
  const root = document.documentElement;
  root.style.setProperty("--ed-font", settings.fontFamily);
  // JetBrains Mono joins "==" and "===" into one shape, which hides the level
  // of a heading. Other fonts keep the ligatures they're picked for.
  const plain = settings.fontFamily.startsWith("'JetBrains Mono'");
  root.style.setProperty("--ed-ligatures", plain ? "none" : "normal");
  root.style.setProperty("--ed-size", `${settings.fontSize}px`);
  root.style.setProperty("--ed-line", (settings.lineHeight / 10).toFixed(2));

  if (!Object.hasOwn(THEMES, settings.theme)) settings.theme = DEFAULT_SETTINGS.theme;
  for (const t of Object.keys(THEMES)) document.body.classList.remove(`theme-${t}`);
  const light = settings.followSystem && lightMode.matches && settings.lightTheme;
  const theme = light || settings.theme;
  document.body.classList.add(`theme-${theme}`);
  document.body.classList.toggle("dark-pages", settings.darkPages && !LIGHT_THEMES.has(theme));
}

applySettings();

const settingsMenu = createSettingsMenu({
  settings,
  defaults: DEFAULT_SETTINGS,
  git: gitCall,
  askIdentity,
  onChange(key) {
    applySettings();
    switchEditor();
    saveSettings(settings);
    if (key === "gitAutoFetch") git.refreshSoon();
    hooks.settingChanged?.(key);
    if (key !== "autosave") return;
    // Turning autosave on saves what's unsaved already.
    if (!settings.autosave) cancelAutosave();
    else if (dirty) scheduleAutosave();
  },
});

function openSettings() {
  toggleExport(false);
  settingsMenu.open();
}

document.getElementById("btn-settings").addEventListener("click", openSettings);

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

function projectName() {
  if (project.kind === "folder") return fileName(project.root);
  if (project.kind === "file") return fileName(dirName(project.id));
  if (project.kind === "scratch") return "Scratch";
  return "";
}

// The title bar names the project and file; the status shows what's
// happening (saving, exporting) or the last compile.
let lastCompileStatus = "";

function updateStatus(extra) {
  statusEl.classList.remove("error", "working");
  if (crumbProjectEl) crumbProjectEl.textContent = projectName();
  if (crumbFileEl) crumbFileEl.textContent = project.kind ? fileName(activePath) : "";
  crumbsEl?.classList.toggle("is-dirty", dirty);
  statusEl.textContent = extra ?? lastCompileStatus;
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

// The last compile's errors and warnings, by file. Each points into the text
// the engine compiled; the active file's are mapped through the edits made
// since, so squiggles stay on the right words while typing.
let diagnosticsByKey = new Map();

const diagKey = (d) => (d.untitled ? UNTITLED : d.path);

/** Maps an offset in the engine's text of `key` to the buffer's text now. */
function fromEngine(key, offset) {
  const sync = syncByFile.get(key);
  if (!sync || sync.pending.empty) return offset;
  return sync.pending.mapPos(Math.min(offset, sync.pending.length), 1);
}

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
}

function refreshEditorDiagnostics() {
  const key = syncKey();
  const length = view.state.doc.length;
  const list = (diagnosticsByKey.get(key) ?? []).map((d) => {
    const from = Math.min(fromEngine(key, d.from), length);
    const to = Math.max(from, Math.min(fromEngine(key, d.to ?? d.from), length));
    const hints = d.hints.map((h) => `\nHint: ${h}`).join("");
    return { from, to, severity: d.severity, message: d.message + hints };
  });
  showDiagnostics(view, list);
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
        item.classList.add("is-link");
        item.title = "Go to the error";
        item.addEventListener("click", () => goToDiagnostic(d));
      }
      return item;
    }),
  );
  errorBoxEl.hidden = errors.length === 0;
}

async function goToDiagnostic(d) {
  if (!d.untitled && d.path !== activePath) {
    if (!(await loadFileIntoView(d.path))) return;
  }
  const offset = fromEngine(syncKey(), d.from);
  // What's wrong is in the source, and often nowhere on a page.
  if (isPage()) setEditorMode("source");
  goTo(offset);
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
  compiling = true;
  statusEl.classList.add("working");
  try {
    await compile();
  } finally {
    compiling = false;
    statusEl.classList.remove("working");
    if (needsRecompile) {
      needsRecompile = false;
      queueMicrotask(triggerCompile);
    } else if (cursorSyncPending) {
      syncPreviewToCursor();
    }
  }
}

/** The folder imports resolve from: the project's, or the lone file's. */
function compileRoot() {
  if (project.kind === "folder") return project.root;
  if (project.kind === "file" && activePath) return dirName(activePath);
  return null;
}

// In a project, the preview shows the main file, with the open file's edits in
// place; a file the main file doesn't include previews on its own.
function previewTarget() {
  if (project.kind !== "folder" || !project.entry) return activePath;
  if (!activePath || activePath === project.entry) return project.entry;
  if (entrySources === null || entrySources.has(activePath)) return project.entry;
  return activePath;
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

async function compile() {
  const target = previewTarget();
  const started = session;
  const request = () => ({
    session,
    root: compileRoot(),
    entry: target,
    files: collectFileUpdates(),
    fit: hooks.fit?.() ?? null, // on the phone, a screen to lay it out for
  });
  const run = () =>
    isPage() ? pageEditor.compile(request(), activePath) : invoke("compile_typst", request());
  let result;
  try {
    result = await run();
    if (started !== session) return; // a different project opened meanwhile
    applyHashes(result);
    if (result.resync.length) {
      result = await run();
      if (started !== session) return;
      applyHashes(result);
    }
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
  if (entryCompiled && result.success) {
    entrySources = new Set(result.sources);
    // The open file turned out not to be part of the main file: preview it
    // on its own instead.
    if (activePath && !entrySources.has(activePath)) scheduleCompile();
  }

  if (result.success) {
    previewedPath = target;
    arrange.invalidate();
    requestAnimationFrame(() => {
      hooks.pagesComing?.(result);
      renderPages(result.pages);
      arrange.compiled();
      hooks.pagesChanged?.();
    });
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
    // A passing message stays for its moment, and then this shows.
    if (!flashStatus.timer) statusEl.textContent = lastCompileStatus;
    updatePreviewTarget();
    if (!result.fitted && (entryCompiled || project.kind === "file")) noteThumbnail(result.pages);
  } else {
    showCompileError(result.diagnostics);
  }
}

/* =====================================================================
   Preview target
   --------------------------------------------------------------------- */

const previewTargetEl = document.getElementById("preview-target");

function updatePreviewTarget() {
  if (!previewTargetEl) return;
  const standalone = project.kind === "folder" && previewedPath && previewedPath !== project.entry;
  previewTargetEl.textContent =
    project.kind && previewedPath !== undefined ? fileName(previewedPath) : "";
  previewTargetEl.classList.toggle("is-standalone", Boolean(standalone));
  previewTargetEl.title = standalone
    ? `${fileName(project.entry)} doesn't include this file, so it previews on its own.`
    : project.kind === "folder" && activePath !== project.entry
      ? `The whole document, from ${fileName(project.entry)}, with ${fileName(activePath)} in it.`
      : "";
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
   Preview pages
   --------------------------------------------------------------------- */

// Pages are shown as PNGs rasterized by the engine (the `galley-page:`
// protocol) at the exact device-pixel width they're displayed at. The browser
// decodes those off its main thread and scrolling just moves pixels; inline or
// <img> SVG instead meant parsing, styling and painting thousands of glyph
// elements on the main thread, which stalled typing and scrolling.
function pageImageWidth() {
  return Math.round(BASE_PAGE_WIDTH * (zoomPercent / 100) * devicePixelRatio);
}

// Only pages on or near screen get an image, a few at a time and nearest
// first. A long document can have hundreds of pages, and an edit that touches
// all of them (a style change, say) would otherwise rasterize every one. Pages
// far off screen let their images go; any page gets its current image once
// it's scrolled to.
const PAGE_LOADS = 4;
const nearPages = new Set();
let pageLoads = 0;

const nearObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) nearPages.add(entry.target);
      else nearPages.delete(entry.target);
    }
    loadPageImages();
  },
  { root: previewScrollEl, rootMargin: "100% 0px" },
);

const keepObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) if (!entry.isIntersecting) releasePageImage(entry.target);
  },
  { root: previewScrollEl, rootMargin: "400% 0px" },
);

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
  const img = new Image();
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
  for (const slot of [...previewEl.children]) removePageSlot(slot);
  pageHashByIndex = [];
  pageCount = 0;
}

function renderPages(pages, load = true) {
  while (previewEl.children.length > pages.length) removePageSlot(previewEl.lastChild);
  while (previewEl.children.length < pages.length) addPageSlot();

  for (let i = 0; i < pages.length; i++) {
    const { hash, width_pt, height_pt } = pages[i];
    if (pageHashByIndex[i] === hash) continue;
    pageHashByIndex[i] = hash;
    const slot = previewEl.children[i];
    // Page size in pt, for click-to-jump and to reserve the page's height
    // before its image arrives.
    slot.dataset.vbWidth = width_pt;
    slot.dataset.vbHeight = height_pt;
    slot.style.aspectRatio = `${width_pt} / ${height_pt}`;
    slot.dataset.hash = hash;
  }
  pageHashByIndex.length = pages.length;
  if (load) loadPageImages();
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
(function watchPixelRatio() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      refreshPageImages();
      watchPixelRatio();
    },
    { once: true },
  );
})();

/* =====================================================================
   Preview follows the cursor
   --------------------------------------------------------------------- */

// When the cursor moves (or text is typed) somewhere the preview isn't
// showing, the preview scrolls there. It asks the engine once the compile
// that includes the latest edits is done, so the position is current.
let cursorSyncTimer = null;
let cursorSyncPending = false;

let cursorSyncGeneration = 0;

function scheduleCursorSync() {
  clearTimeout(cursorSyncTimer);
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
  const shown = hooks.previewShows?.() ?? (isPage() || !splitEl.classList.contains("view-editor"));
  if (!project.kind || isShown || !shown) {
    cursorSyncPending = false;
    return;
  }
  // Retried when the compile in progress (or about to start) finishes.
  if (compiling || compileTimer || !getSyncState().pending.empty) return;
  if (previewedPath !== previewTarget()) return;
  cursorSyncPending = false;
  const path = activePath;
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
  if (!positions.length) return;
  // After the pages the positions are on, which are shown in a frame of their own.
  requestAnimationFrame(() => {
    if (generation !== cursorSyncGeneration) return;
    revealInPreview(nearestToView(positions), { onlyIfHidden: true, mark: !isPage() });
  });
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
  const w = Number(slot?.dataset.vbWidth);
  const h = Number(slot?.dataset.vbHeight);
  if (!slot || !w || !h) return;
  const size = pos.size ?? 11;
  const page = slot.getBoundingClientRect();
  const viewport = previewScrollEl.getBoundingClientRect();
  const scale = page.width / w;
  const top = page.top - viewport.top + (pos.y - size) * scale;
  const bottom = top + size * 1.3 * scale;
  const x = page.left - viewport.left + pos.x * scale;
  if (hooks.reveal?.({ top, bottom, x })) return;
  const margin = 24;
  const hidden =
    top < margin ||
    bottom > previewScrollEl.clientHeight - margin ||
    x < 0 ||
    x > previewScrollEl.clientWidth;
  if (onlyIfHidden && !hidden) return;
  previewScrollEl.scrollTop += top - previewScrollEl.clientHeight / 3;
  if (x < 0 || x > previewScrollEl.clientWidth) {
    previewScrollEl.scrollLeft += x - previewScrollEl.clientWidth / 2;
  }
  if (!mark) return;
  const marker = document.createElement("div");
  marker.className = "sync-marker";
  marker.style.left = `${(pos.x / w) * 100}%`;
  marker.style.top = `${((pos.y - size) / h) * 100}%`;
  marker.style.height = `${((size * 1.25) / h) * 100}%`;
  slot.appendChild(marker);
  setTimeout(() => marker.remove(), 1500);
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

function flushProjectState() {
  clearTimeout(stateTimer);
  if (!project.id) return;
  projects
    .update(project.id, {
      state: {
        activePath,
        collapsed: Array.from(project.collapsed),
        zoom: zooms.single,
        spreadZoom: zooms.spread,
        pageLayout,
        editorWidth: splitEl.style.getPropertyValue("--editor-w") || null,
        viewMode,
        ...hooks.projectState?.(),
      },
    })
    .catch((e) => console.warn("saving project state failed:", e));
}

function restoreViewState(state = {}) {
  if (state.editorWidth) splitEl.style.setProperty("--editor-w", state.editorWidth);
  else splitEl.style.removeProperty("--editor-w");
  const modes = ["editor", "both", "preview"];
  applyViewMode(modes.includes(state.viewMode) ? state.viewMode : isPhone ? "editor" : "both");
  zooms.single = typeof state.zoom === "number" ? state.zoom : 100;
  zooms.spread = typeof state.spreadZoom === "number" ? state.spreadZoom : null;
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
  // What the projects screen shows for the project being left: where it was
  // left off, and its latest first page.
  flushProjectState();
  saveThumbnail();
  hooks.closing?.();
  buffers.clear();
  syncByFile.clear();
  session++;
  diagnosticsByKey = new Map();
  clearError();
  clearPreview();
  entrySources = null;
  previewedPath = undefined;
  previewCurrent = false;
  usedImages = new Set();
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
  updatePreviewTarget();
  renderOutline();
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

async function refreshProjectFiles() {
  if (project.kind !== "folder") return;
  try {
    project.files = await invoke("list_project_files", { root: project.root });
  } catch (e) {
    setError("List failed: " + e);
    project.files = [];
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
  if (!(await settleUnsaved())) return false;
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
  resetWorkspace();
  const has = (p) => p && files.some((f) => f.path === p && !f.is_dir);
  project.kind = "folder";
  project.id = root;
  project.root = root;
  project.files = files;
  project.collapsed = new Set(record.state?.collapsed ?? []);
  project.entry = has(record.entry) ? record.entry : pickInitialFile(files);
  restoreViewState(record.state);
  watch(root);

  const target = [preferredActive, record.state?.activePath].find(has) ?? project.entry;
  await loadFileIntoView(target, { isInitial: true });
  cursorSyncPending = true;
  showWorkspace();
  saveProjectState();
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
  if (!(await settleUnsaved())) return false;
  let content;
  try {
    content = await invoke("read_file_text", { path });
  } catch (e) {
    if (!quiet) alertError(`Couldn't open ${fileName(path)}.`, e);
    return false;
  }
  const record = await projects.open({ kind: "file", path });
  resetWorkspace();
  project.kind = "file";
  project.id = path;
  const buf = { state: newEditorState(content), dirty: false, diskText: content };
  buffers.set(path, buf);
  trackSync(path, buf.state.doc.length);
  view.setState(buf.state);
  pageEditor.reset();
  applyEditorSettings();
  activePath = path;
  restoreViewState(record.state);
  hooks.fileShown?.(path);
  // A lone file's imports resolve from its folder, so that's what to watch.
  watch(dirName(path));
  cursorSyncPending = true;
  showWorkspace();
  return true;
}

/** An untitled document to try things in; nothing is saved unless asked. */
async function openScratch() {
  if (!(await settleUnsaved())) return;
  resetWorkspace();
  project.kind = "scratch";
  view.setState(newEditorState(DEFAULT_DOC));
  pageEditor.reset();
  applyEditorSettings();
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
  flushProjectState();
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
 * Before closing the project (or the window): saves unsaved files when
 * autosave is on, and asks otherwise. Resolves to whether to go ahead.
 */
async function settleUnsaved() {
  if (!project.kind || !hasUnsaved()) return true;
  if (project.kind === "scratch") {
    const choice = await ask({
      message: "Save the scratch document?",
      detail: "It hasn't been saved anywhere, so its text is lost otherwise.",
      buttons: ["Save As…", "Don't Save", "Cancel"],
    });
    if (choice === 0) return saveFileAs();
    return choice === 1;
  }
  if (activePath && buffers.has(activePath)) buffers.get(activePath).state = view.state;
  const unsaved = [...buffers.keys()].filter((p) =>
    p === activePath ? dirty : buffers.get(p).dirty,
  );
  if (!settings.autosave) {
    const choice = await ask({
      message:
        unsaved.length === 1
          ? `Save changes to ${fileName(unsaved[0])}?`
          : `Save changes to ${unsaved.length} files?`,
      detail: "Your changes are lost if you don't save them.",
      buttons: ["Save", "Don't Save", "Cancel"],
    });
    if (choice !== 0) return choice === 1;
  }
  cancelAutosave();
  const saved = await Promise.all(unsaved.map((p) => saveBuffer(p)));
  if (saved.every(Boolean)) return true;
  return ask({
    message: "Some files couldn't be saved.",
    detail: unsaved
      .filter((_, i) => !saved[i])
      .map(fileName)
      .join(", "),
    confirm: "Close Anyway",
    cancel: "Cancel",
  });
}

async function ensureBuffer(path) {
  if (buffers.has(path)) return buffers.get(path);
  const content = await invoke("read_file_text", { path });
  if (buffers.has(path)) return buffers.get(path); // loaded meanwhile
  const buf = { state: newEditorState(content, path), dirty: false, diskText: content };
  buffers.set(path, buf);
  trackSync(path, buf.state.doc.length);
  return buf;
}

let loadToken = 0;

/** Shows `path` in the editor; resolves to whether it did. */
async function loadFileIntoView(path, opts = {}) {
  const token = ++loadToken;
  const previousPath = activePath;
  if (activePath && buffers.has(activePath)) {
    buffers.get(activePath).state = view.state;
  }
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
  if (activePath && activePath !== previousPath && buffers.has(activePath)) {
    buffers.get(activePath).state = view.state;
  }
  view.setState(buf.state);
  pageEditor.reset();
  applyEditorSettings();
  activePath = path;
  dirty = buf.dirty;
  refreshEditorDiagnostics();
  hooks.fileShown?.(path);
  if (!opts.isInitial) {
    cursorSyncPending = true;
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

async function saveFile() {
  if (!project.kind) return false;
  if (!activePath) return saveFileAs();
  return writeCurrent(activePath);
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
  if (buf) buf.diskText = content;
  try {
    await invoke("write_file_text", { path, content });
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
    renderFileTree();
  } else if (project.kind === "folder" && !isInside(path, project.root)) {
    // Saved outside the project: carry on with it as a lone file.
    if (activePath && buffers.has(activePath)) buffers.get(activePath).dirty = false;
    dirty = false;
    await openLoneFile(path);
    return true;
  } else {
    rekeyActive(path, content);
    if (project.kind === "folder") {
      await refreshProjectFiles();
      saveProjectState();
    } else {
      // A scratch or lone file saved under a new name is now that file.
      const record = await projects.open({ kind: "file", path });
      project.kind = "file";
      project.id = record.id;
      thumb.saved = null;
      watch(dirName(path));
      renderFileTree();
    }
  }
  updateStatus(`Saved ${fileName(path)}`);
  setTimeout(() => updateStatus(), 1500);
  triggerCompile();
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

function autosaveBuffer(path) {
  if (!settings.autosave) return Promise.resolve(true);
  return saveBuffer(path);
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
  buf.diskText = content; // before writing; see writeCurrent
  try {
    await invoke("write_file_text", { path, content });
    const buf2 = buffers.get(path);
    if (!buf2) return true;
    const nowActive = path === activePath;
    if (nowActive) {
      if (getDocText(view) === content) {
        dirty = false;
        buf2.dirty = false;
        updateStatus();
      }
    } else if (buf2.state.doc.toString() === content) {
      buf2.dirty = false;
    }
    renderFileTree();
    return true;
  } catch (e) {
    buf.diskText = previousDiskText;
    console.warn("saving failed:", e);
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

async function reloadBuffer(path) {
  const buf = buffers.get(path);
  if (!buf) return;
  let disk;
  try {
    disk = await invoke("read_file_text", { path });
  } catch {
    return; // Deleted, or caught mid-save; the buffer stays as it is.
  }
  // Our own save, or a touch that changed nothing.
  if (disk === buf.diskText || buffers.get(path) !== buf) return;
  buf.diskText = disk;
  const text = disk.replace(/\r\n?/g, "\n"); // CodeMirror's line breaks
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
    // The engine has this file's previous text; hand it the edit with the
    // next compile, as if it had been typed.
    const sync = syncByFile.get(path);
    if (sync) sync.pending = sync.pending.compose(tr.changes);
  }
  buf.dirty = false;
  updateStatus();
  renderFileTree();
}

async function applyOutsideChanges({ paths, restructured }) {
  for (const path of paths) await reloadBuffer(path);
  if (restructured) await refreshProjectFiles();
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

/** Saves every open file with unsaved edits; resolves to whether all are saved. */
async function saveAll() {
  if (activePath && buffers.has(activePath)) buffers.get(activePath).state = view.state;
  cancelAutosave();
  const isDirty = (path) => (path === activePath ? dirty : buffers.get(path)?.dirty);
  for (let attempt = 0; attempt < 3; attempt++) {
    // One that's being written already is written again after that if it needs it.
    while (autosaveInFlight.size) await new Promise((resolve) => setTimeout(resolve, 10));
    const unsaved = [...buffers.keys()].filter(isDirty);
    if (!unsaved.length) return true;
    await Promise.all(unsaved.map((path) => saveBuffer(path)));
  }
  return ![...buffers.keys()].some(isDirty);
}

/**
 * Runs `fn`, which changes the project's files (switching branches, say), with
 * everything saved before it and the editor held still, so nothing typed in
 * the meantime ends up in the wrong version. Then shows the files as they are.
 */
async function holdProject(fn) {
  const focused = document.activeElement;
  const inert = !splitEl.inert;
  splitEl.inert = true;
  try {
    if (!(await saveAll()))
      throw new Error("Some files couldn't be saved, so nothing was changed.");
    return await fn();
  } finally {
    outsideChanges = outsideChanges
      .then(rereadProject)
      .catch((e) => console.warn("rereading the project failed:", e));
    await outsideChanges;
    if (inert) splitEl.inert = false;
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
  entrySources = null;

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
  entrySources = null;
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
  entrySources = null;
  projects.update(project.id, { entry: path });
  thumb.saved = null;
  renderFileTree();
  triggerCompile();
}

const bindClick = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);

bindClick("btn-open", openFile);
bindClick("btn-save", saveFile);
bindClick("btn-open-folder", openFolder);
bindClick("btn-new-file", newProjectFile);
bindClick("btn-home", goHome);

/* =====================================================================
   Quick switching: files (Ctrl+P) and projects (Ctrl+R)
   --------------------------------------------------------------------- */

async function pickFile() {
  if (project.kind !== "folder") return;
  const files = project.files.filter((f) => !f.is_dir && f.name.endsWith(".typ"));
  const path = await quickPick({
    placeholder: "Go to file…",
    items: files.map((f) => ({
      label: f.name,
      detail: f.rel_path.includes("/") ? dirName(f.rel_path) : "",
      value: f.path,
    })),
    match: (item) => (item.detail ? `${item.detail}/${item.label}` : item.label),
    empty: "No Typst file matches",
  });
  if (path) loadFileIntoView(path);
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

const EXPORT_KEY = "galley.export.v1";
const FORMAT_META = {
  pdf: { ext: "pdf", label: "PDF", perPage: false },
  png: { ext: "png", label: "PNG", perPage: true },
  svg: { ext: "svg", label: "SVG", perPage: true },
  html: { ext: "html", label: "HTML", perPage: false },
  // A folder: the documents and assets the project declares with `document`
  // and `asset`.
  bundle: { ext: "", label: "Bundle", perPage: false },
};

const exportState = (() => {
  try {
    const raw = localStorage.getItem(EXPORT_KEY);
    if (raw) return { format: "pdf", ppi: 144, pdfStandard: "", ...JSON.parse(raw) };
  } catch {}
  return { format: "pdf", ppi: 144, pdfStandard: "" };
})();
if (!FORMAT_META[exportState.format]) exportState.format = "pdf";

const exportFormatEl = document.getElementById("export-format");
const exportPpiRow = document.getElementById("export-ppi-row");
const exportPpiEl = document.getElementById("export-ppi");
const exportPpiVal = document.getElementById("export-ppi-val");
const exportPdfRow = document.getElementById("export-pdf-row");
const exportPdfStandardEl = document.getElementById("export-pdf-standard");
const exportNote = document.getElementById("export-note");
const exportGo = document.getElementById("export-go");

function persistExport() {
  try {
    localStorage.setItem(EXPORT_KEY, JSON.stringify(exportState));
  } catch {}
}

function reflectExport() {
  exportFormatEl.value = exportState.format;
  exportPpiEl.value = exportState.ppi;
  exportPpiVal.textContent = `${exportState.ppi} dpi`;
  const meta = FORMAT_META[exportState.format];
  exportPdfStandardEl.value = exportState.pdfStandard;
  if (exportPdfStandardEl.value !== exportState.pdfStandard) exportPdfStandardEl.value = "";
  exportPpiRow.hidden = exportState.format !== "png" && exportState.format !== "bundle";
  exportPdfRow.hidden = exportState.format !== "pdf" && exportState.format !== "bundle";
  const pageCount = pageHashByIndex.length || 0;
  if (meta.perPage && pageCount > 1) {
    const width = String(pageCount).length;
    const example = "1".padStart(width, "0");
    exportNote.textContent = `${pageCount} pages — files will be numbered (e.g. name-${example}.${meta.ext}).`;
  } else if (exportState.format === "html") {
    exportNote.textContent =
      "Recompiles in HTML mode — paged-only syntax (e.g. #pagebreak) may not work.";
  } else if (exportState.format === "bundle") {
    exportNote.textContent =
      "Writes each #document(…) and #asset(…) the project declares into a new folder.";
  } else {
    exportNote.textContent = "";
  }
}

const toggleExport = makePopover(exportPanel, exportBtn, { onOpen: reflectExport });

exportFormatEl.addEventListener("change", (e) => {
  exportState.format = e.target.value;
  persistExport();
  reflectExport();
});

exportPdfStandardEl.addEventListener("change", (e) => {
  exportState.pdfStandard = e.target.value;
  persistExport();
});

exportPpiEl.addEventListener("input", (e) => {
  exportState.ppi = +e.target.value;
  exportPpiVal.textContent = `${exportState.ppi} dpi`;
  persistExport();
});

// Exports what the preview shows: the main file of a project.
function defaultExportBase() {
  const meta = FORMAT_META[exportState.format];
  const source = previewedPath ?? activePath;
  const ext = meta.ext ? "." + meta.ext : "";
  if (source) return source.replace(/\.typ$/i, "") + ext;
  return `untitled${ext}`;
}

async function runExport() {
  const meta = FORMAT_META[exportState.format];
  let target;
  try {
    target = await save({
      defaultPath: defaultExportBase(),
      filters: meta.ext ? [{ name: meta.label, extensions: [meta.ext] }] : [],
    });
  } catch (e) {
    setError("Export failed: " + e);
    return;
  }
  if (!target) return;
  toggleExport(false);
  updateStatus(`Exporting ${meta.label}…`);
  statusEl.classList.add("working");
  try {
    const result = await invoke("export_document", {
      format: exportState.format,
      path: target,
      ppi: exportState.format === "png" || exportState.format === "bundle" ? exportState.ppi : null,
      pdfStandards: exportState.pdfStandard ? exportState.pdfStandard.split(",") : [],
    });
    statusEl.classList.remove("working");
    const n = result.files.length;
    const summary =
      n === 1 ? fileName(result.files[0]) : `${n} files (${fileName(result.files[0])} …)`;
    updateStatus(`Exported ${meta.label}: ${summary}`);
    setTimeout(() => updateStatus(), 2500);
  } catch (e) {
    statusEl.classList.remove("working");
    setError("Export failed: " + e);
  }
}

exportGo.addEventListener("click", runExport);

/* =====================================================================
   Toolbar actions
   --------------------------------------------------------------------- */

// Each button's action in the visual editor, and what it does to the source.
const FORMATS = {
  "btn-text": ["text", () => {}],
  "btn-h1": ["h1", () => prefixLines(view, "= ")],
  "btn-h2": ["h2", () => prefixLines(view, "== ")],
  "btn-h3": ["h3", () => prefixLines(view, "=== ")],
  "btn-bold": ["bold", () => wrapSelection(view, "*", "*")],
  "btn-italic": ["italic", () => wrapSelection(view, "_", "_")],
  "btn-underline": ["underline", () => wrapSelection(view, "#underline[", "]")],
  "btn-strike": ["strike", () => wrapSelection(view, "#strike[", "]")],
  "btn-highlight": ["highlight", () => wrapSelection(view, "#highlight[", "]")],
  "btn-super": ["super", () => wrapSelection(view, "#super[", "]")],
  "btn-sub": ["sub", () => wrapSelection(view, "#sub[", "]")],
  "btn-smallcaps": ["smallcaps", () => wrapSelection(view, "#smallcaps[", "]")],
  "btn-list": ["list", () => prefixLines(view, "- ")],
  "btn-numlist": ["numlist", () => prefixLines(view, "+ ")],
  "btn-quote": ["quote", () => wrapSelection(view, "#quote(block: true)[", "]")],
  "btn-code": ["code", () => wrapSelection(view, "`", "`")],
  "btn-codeblock": ["codeBlock", () => insertSnippet(view, "\n```\n$|\n```\n")],
  "btn-math-inline": ["mathInline", () => wrapSelection(view, "$", "$")],
  "btn-math-block": ["mathBlock", () => insertSnippet(view, "\n$ $| $\n")],
  "btn-link": ["link", () => wrapSelection(view, '#link("https://")[', "]")],
  "btn-image": ["image", () => insertSnippet(view, '#image("$|")')],
  "btn-table": [
    "table",
    () =>
      insertSnippet(
        view,
        "\n#table(\n  columns: 2,\n  [*Header 1*], [*Header 2*],\n  [$|], [],\n)\n",
      ),
  ],
  "btn-footnote": ["footnote", () => insertSnippet(view, "#footnote[$|]")],
  "btn-ref": ["reference", () => insertSnippet(view, "@")],
  "btn-hr": ["rule", () => insertSnippet(view, "\n#line(length: 100%)\n")],
  "btn-pagebreak": ["pagebreak", () => insertSnippet(view, "\n#pagebreak()\n")],
  "btn-outline": ["outline", () => insertSnippet(view, "\n#outline()\n")],
  "btn-comment": ["comment", () => insertSnippet(view, "\n// $|\n")],
};

function format(id) {
  const [action, source] = FORMATS[id];
  if (isVisual() && action === "image") chooseAndInsertImages();
  else if (isVisual()) runAction(view, action);
  else source();
}

for (const id of Object.keys(FORMATS)) {
  const button = document.getElementById(id);
  // The text keeps the cursor.
  button.addEventListener("mousedown", (e) => e.preventDefault());
  button.addEventListener("click", () => {
    closeFormatMenus();
    format(id);
  });
}

function setAlignment(side) {
  if (isVisual()) runAction(view, "align", side);
  else wrapSelection(view, `#align(${side})[`, "]");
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
    for (const [id, [action]] of Object.entries(FORMATS)) {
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
  for (const button of editorModeSeg.querySelectorAll("button")) {
    const on = button.dataset.mode === settings.editorMode;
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

function applyViewMode(mode) {
  viewMode = mode;
  splitEl.classList.remove("view-both", "view-editor", "view-preview");
  splitEl.classList.add(`view-${mode}`);
  for (const btn of viewModeSeg.querySelectorAll("button")) {
    btn.classList.toggle("is-active", btn.dataset.mode === mode);
  }
  hooks.modeChanged?.(mode);
}

for (const btn of viewModeSeg.querySelectorAll("button")) {
  btn.addEventListener("click", () => {
    applyViewMode(btn.dataset.mode);
    saveProjectState();
  });
}

/* =====================================================================
   Pane resizer
   --------------------------------------------------------------------- */

let resizing = false;
let resizeStartX = 0;
let resizeStartW = 0;
resizerEl.addEventListener("pointerdown", (e) => {
  resizing = true;
  resizeStartX = e.clientX;
  resizeStartW = document.querySelector(".editor-pane").getBoundingClientRect().width;
  resizerEl.classList.add("dragging");
  resizerEl.setPointerCapture(e.pointerId);
});
resizerEl.addEventListener("pointermove", (e) => {
  if (!resizing) return;
  const dx = e.clientX - resizeStartX;
  const splitWidth = splitEl.getBoundingClientRect().width;
  const newW = Math.max(200, Math.min(splitWidth - 200, resizeStartW + dx));
  splitEl.style.setProperty("--editor-w", `${newW}px`);
});
function endResize(e) {
  if (!resizing) return;
  resizing = false;
  resizerEl.classList.remove("dragging");
  try {
    resizerEl.releasePointerCapture(e.pointerId);
  } catch {}
  saveProjectState();
}
resizerEl.addEventListener("pointerup", endResize);
resizerEl.addEventListener("pointercancel", endResize);
resizerEl.addEventListener("dblclick", () => {
  splitEl.style.removeProperty("--editor-w");
  saveProjectState();
});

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
const layoutKey = () => (spreads ? "spread" : "single");
const pageLayoutSeg = document.getElementById("page-layout-seg");

function applyZoom() {
  const w = BASE_PAGE_WIDTH * (zoomPercent / 100);
  previewEl.style.setProperty("--page-width", `${w}px`);
  zoomLevelEl.textContent = `${Math.round(zoomPercent)}%`;
  refreshPageImages();
}

function setZoom(p) {
  zoomPercent = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, p));
  zooms[layoutKey()] = zoomPercent;
  applyZoom();
  saveProjectState();
}

/** Zooms so a page, or a spread, fills the preview's width; false while it's hidden. */
function fitZoom() {
  const gap = spreads ? parseFloat(getComputedStyle(previewEl).columnGap) || 0 : 0;
  const { paddingLeft, paddingRight } = getComputedStyle(previewScrollEl);
  const padding = parseFloat(paddingLeft) + parseFloat(paddingRight);
  const avail = previewScrollEl.clientWidth - padding - gap;
  if (avail <= 0) return false;
  setZoom((avail / (BASE_PAGE_WIDTH * (spreads ? 2 : 1))) * 100);
  return true;
}

/** The page at the middle of the preview, and where in it, to keep in view. */
function previewPlace() {
  const view = previewScrollEl.getBoundingClientRect();
  const middle = view.top + view.height / 2;
  for (const [index, slot] of [...previewEl.children].entries()) {
    const r = slot.getBoundingClientRect();
    if (r.bottom >= middle && r.height) {
      return { index, at: Math.max(0, Math.min(1, (middle - r.top) / r.height)) };
    }
  }
  return null;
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

for (const button of pageLayoutSeg.querySelectorAll("button")) {
  button.addEventListener("click", () => {
    if (button.dataset.layout !== pageLayout) setPageLayout(button.dataset.layout);
  });
}

bindClick("btn-zoom-in", () => setZoom(zoomPercent + 10));
bindClick("btn-zoom-out", () => setZoom(zoomPercent - 10));
bindClick("btn-zoom-reset", () => setZoom(100));
bindClick("btn-zoom-fit", fitZoom);

/* =====================================================================
   Keyboard shortcuts
   --------------------------------------------------------------------- */

const KEY_FORMATS = { b: "btn-bold", i: "btn-italic", u: "btn-underline", k: "btn-link" };
const SHIFT_FORMATS = {
  Digit7: "btn-numlist",
  Digit8: "btn-list",
  Digit9: "btn-quote",
  KeyX: "btn-strike",
  KeyH: "btn-highlight",
  KeyM: "btn-math-inline",
};

window.addEventListener("keydown", (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod || e.defaultPrevented) return;
  const k = e.key.toLowerCase();

  // Available everywhere, the projects screen included.
  if (k === ",") {
    e.preventDefault();
    if (settingsMenu.visible) settingsMenu.close();
    else openSettings();
    return;
  }
  // The rest act on what's behind the settings, or another dialog.
  if (dialogOpen()) return;
  if (k === "o") {
    e.preventDefault();
    if (e.shiftKey) openFolder();
    else openFile();
    return;
  }
  if (k === "n" && !e.shiftKey) {
    e.preventDefault();
    home.newProject();
    return;
  }
  if (k === "r" && !e.shiftKey) {
    e.preventDefault();
    pickProject();
    return;
  }
  if (!project.kind || home.visible) return;

  if (k === "g" && e.shiftKey) {
    e.preventDefault();
    showGit();
    git.focus();
  } else if (k === "p" && !e.shiftKey) {
    e.preventDefault();
    pickFile();
  } else if (k === "s") {
    e.preventDefault();
    if (e.shiftKey) saveFileAs();
    else saveFile();
  } else if (e.altKey && /^Digit[0-3]$/.test(e.code)) {
    e.preventDefault();
    format(e.code === "Digit0" ? "btn-text" : `btn-h${e.code.at(-1)}`);
  } else if (e.shiftKey && e.code in SHIFT_FORMATS) {
    e.preventDefault();
    format(SHIFT_FORMATS[e.code]);
  } else if (k in KEY_FORMATS && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    format(KEY_FORMATS[k]);
  } else if (k === "e" && e.shiftKey) {
    e.preventDefault();
    const modes = ["visual", "page", "source"];
    setEditorMode(modes[(modes.indexOf(settings.editorMode) + 1) % modes.length]);
  } else if (k === "=" || k === "+") {
    e.preventDefault();
    setZoom(zoomPercent + 10);
  } else if (k === "-") {
    e.preventDefault();
    setZoom(zoomPercent - 10);
  } else if (k === "0") {
    e.preventDefault();
    setZoom(100);
  } else if (k === "f" && !e.altKey) {
    e.preventDefault();
    openFind(view);
  } else if (k === "e") {
    e.preventDefault();
    toggleExport();
  }
});

/* =====================================================================
   Reverse search (click preview → jump source)
   --------------------------------------------------------------------- */

const AROUND = [0, -9, 9, -18, 18].flatMap((dy) => [0, -12, 12].map((dx) => [dx, dy])); // px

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
  if (result?.url) hooks.openUrl?.(result.url);
  if (!result?.found || result.url) return;
  // A link to elsewhere in the document.
  if (result.position) {
    revealInPreview(result.position);
    return;
  }
  if (result.offset_utf16 == null) return;
  const jump = async () => {
    // Possibly another file: the chapter the clicked text came from.
    if (!result.untitled && result.path && result.path !== activePath) {
      if (!(await loadFileIntoView(result.path))) return;
    }
    goTo(fromEngine(syncKey(), result.offset_utf16));
  };
  if (hooks.previewTapped) hooks.previewTapped(e, jump);
  else await jump();
});

/* =====================================================================
   File tree
   --------------------------------------------------------------------- */

const fileTreeEl = document.getElementById("file-tree");
const fileTreeEmptyEl = document.getElementById("file-tree-empty");
const projectNameEl = document.getElementById("project-name");
const newFileBtn = document.getElementById("btn-new-file");

// Build a nested tree from the flat list returned by the backend. Walk emits
// entries in pre-order (dirs first within each level, then alphabetical), so
// the children list for each node ends up in the same order.
function buildTreeNodes(files) {
  const root = { rel: "", children: new Map(), entries: [] };
  const dirNodes = new Map();
  dirNodes.set("", root);
  for (const f of files) {
    if (f.rel_path === "") continue;
    const parts = f.rel_path.split("/").filter(Boolean);
    const parentRel = parts.slice(0, -1).join("/");
    const parent = dirNodes.get(parentRel) || root;
    parent.entries.push(f);
    if (f.is_dir) {
      const child = { rel: f.rel_path, children: new Map(), entries: [] };
      parent.children.set(parts[parts.length - 1], child);
      dirNodes.set(f.rel_path, child);
    }
  }
  return root;
}

function isVisibleFile(name) {
  return name.endsWith(".typ");
}

// Returns true if this node has at least one visible file in its subtree.
function nodeHasVisible(node) {
  for (const entry of node.entries) {
    if (!entry.is_dir && isVisibleFile(entry.name)) return true;
    if (entry.is_dir) {
      const child = node.children.get(entry.name);
      if (child && nodeHasVisible(child)) return true;
    }
  }
  return false;
}

function fileRow(path, name, depth) {
  const row = document.createElement("div");
  row.className = "tree-row tree-file";
  row.style.setProperty("--indent", depth);
  row.dataset.path = path;
  if (path === activePath) row.classList.add("is-active");
  const buf = buffers.get(path);
  const isDirty = path === activePath ? dirty : buf?.dirty;
  if (isDirty) row.classList.add("is-dirty");
  const label = document.createElement("span");
  label.className = "tree-name";
  label.textContent = name;
  row.appendChild(label);
  if (project.kind === "folder" && path === project.entry) {
    const badge = document.createElement("span");
    badge.className = "tree-badge";
    badge.textContent = "main";
    badge.title = "The main file: the preview shows the document it makes";
    row.appendChild(badge);
  }
  if (isDirty) {
    const dot = document.createElement("span");
    dot.className = "tree-dot";
    dot.title = "Unsaved changes";
    row.appendChild(dot);
  }
  const kind = git.kindOf(path);
  if (kind) {
    const mark = document.createElement("span");
    mark.className = `git-kind is-${kind}`;
    mark.textContent = { new: "N", conflict: "!" }[kind] ?? "E";
    mark.title =
      { new: "New, not committed yet", conflict: "Changed on both sides" }[kind] ??
      "Changed since the last commit";
    row.appendChild(mark);
  }
  hooks.fileRow?.(row);
  return row;
}

function renderFileTree() {
  newFileBtn.hidden = project.kind !== "folder";
  if (project.kind === "file") {
    // A lone file: just that file.
    fileTreeEmptyEl.hidden = true;
    projectNameEl.textContent = fileName(dirName(project.id));
    fileTreeEl.replaceChildren(fileRow(activePath, fileName(activePath), 0));
    return;
  }
  if (project.kind !== "folder") {
    fileTreeEl.replaceChildren();
    fileTreeEmptyEl.hidden = false;
    projectNameEl.textContent = project.kind === "scratch" ? "Scratch" : "No project";
    return;
  }
  fileTreeEmptyEl.hidden = true;
  projectNameEl.textContent = fileName(project.root) || project.root;

  const tree = buildTreeNodes(project.files);
  const frag = document.createDocumentFragment();

  const renderNode = (node, depth) => {
    for (const entry of node.entries) {
      if (entry.is_dir) {
        const child = node.children.get(entry.name);
        if (!child || !nodeHasVisible(child)) continue;
        const collapsed = project.collapsed.has(entry.rel_path);
        const row = document.createElement("div");
        row.className = "tree-row tree-folder";
        row.classList.toggle("is-collapsed", collapsed);
        row.style.setProperty("--indent", depth);
        row.dataset.relPath = entry.rel_path;
        row.dataset.path = entry.path;
        const chev = document.createElement("span");
        chev.className = "tree-chev";
        chev.textContent = collapsed ? "▸" : "▾";
        const name = document.createElement("span");
        name.className = "tree-name";
        name.textContent = entry.name;
        row.append(chev, name);
        frag.appendChild(row);
        if (!collapsed) renderNode(child, depth + 1);
      } else if (isVisibleFile(entry.name)) {
        frag.appendChild(fileRow(entry.path, entry.name, depth));
      }
    }
  };

  renderNode(tree, 0);
  fileTreeEl.replaceChildren(frag);
}

fileTreeEl.addEventListener("click", (e) => {
  const folder = e.target.closest(".tree-folder");
  if (folder) {
    const rel = folder.dataset.relPath;
    if (project.collapsed.has(rel)) project.collapsed.delete(rel);
    else project.collapsed.add(rel);
    renderFileTree();
    saveProjectState();
    return;
  }
  const file = e.target.closest(".tree-file");
  if (file) {
    const path = file.dataset.path;
    if (path && path !== activePath) loadFileIntoView(path);
    hooks.leavePanel?.();
  }
});

fileTreeEl.addEventListener("contextmenu", (e) => {
  const row = e.target.closest(".tree-row");
  if (!row?.dataset.path) return;
  const path = row.dataset.path;
  if (hooks.fileMenu) {
    e.preventDefault();
    if (row.classList.contains("tree-file")) hooks.fileMenu(path);
    return;
  }
  if (row.classList.contains("tree-folder")) {
    showContextMenu(e, [{ label: "Show in File Manager", action: () => reveal(path) }]);
    return;
  }
  const isEntry = path === project.entry;
  showContextMenu(e, [
    { label: "Open", action: () => loadFileIntoView(path), disabled: path === activePath },
    ...(project.kind === "folder"
      ? [
          {
            label: isEntry ? "Main File" : "Set as Main File",
            action: () => setEntry(path),
            disabled: isEntry,
          },
          {
            label: "Versions of This File…",
            action: () => git.fileVersions(path),
            disabled: !git.tracked,
          },
        ]
      : []),
    "-",
    { label: "Show in File Manager", action: () => reveal(path) },
  ]);
});

/* =====================================================================
   Outline sidebar
   --------------------------------------------------------------------- */

const sidebarListEl = document.getElementById("sidebar-list");
const sidebarEmptyEl = document.getElementById("sidebar-empty");
const sidebarToggleBtn = document.getElementById("btn-sidebar");

let outlineTimer = null;

// Parse the doc into headings (h1-h3) and explicit #pagebreak markers,
// preserving source offsets so each entry can jump the editor.
function buildOutline(text) {
  const items = [];
  const lines = text.split("\n");
  let offset = 0;
  let inRaw = false;
  for (const line of lines) {
    if (line.startsWith("```")) {
      inRaw = !inRaw;
      offset += line.length + 1;
      continue;
    }
    if (!inRaw) {
      const m = line.match(/^(={1,3})(?=\s)\s+(.+?)\s*$/);
      if (m) {
        items.push({
          type: "heading",
          level: m[1].length,
          text: m[2],
          offset,
        });
      }
      const pb = /#pagebreak\b/g;
      let pm;
      while ((pm = pb.exec(line)) !== null) {
        items.push({ type: "pagebreak", offset: offset + pm.index });
      }
    }
    offset += line.length + 1;
  }
  return items;
}

function renderOutline() {
  const items = project.kind ? buildOutline(getDocText(view)) : [];
  sidebarListEl.replaceChildren();
  if (items.length === 0) {
    sidebarEmptyEl.hidden = false;
    return;
  }
  sidebarEmptyEl.hidden = true;
  const frag = document.createDocumentFragment();
  for (const item of items) {
    if (item.type === "heading") {
      const a = document.createElement("a");
      a.className = `outline-item level-${item.level}`;
      a.textContent = item.text;
      a.dataset.offset = item.offset;
      a.title = item.text;
      a.tabIndex = 0;
      a.href = "#";
      frag.appendChild(a);
    } else {
      const hr = document.createElement("div");
      hr.className = "outline-pagebreak";
      hr.dataset.offset = item.offset;
      hr.setAttribute("role", "button");
      hr.setAttribute("aria-label", "Page break");
      hr.title = "Page break";
      hr.tabIndex = 0;
      frag.appendChild(hr);
    }
  }
  sidebarListEl.appendChild(frag);
}

function scheduleOutline() {
  if (outlineTimer) clearTimeout(outlineTimer);
  outlineTimer = setTimeout(renderOutline, 120);
}

sidebarListEl.addEventListener("click", (e) => {
  const target = e.target.closest("[data-offset]");
  if (!target) return;
  e.preventDefault();
  hooks.leavePanel?.();
  goTo(+target.dataset.offset);
});

sidebarListEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const target = e.target.closest("[data-offset]");
  if (!target) return;
  e.preventDefault();
  goTo(+target.dataset.offset);
});

function applySidebarVisibility() {
  document.body.classList.toggle("sidebar-hidden", !settings.sidebarVisible);
  sidebarToggleBtn.classList.toggle("is-active", settings.sidebarVisible);
}

sidebarToggleBtn.addEventListener("click", () => {
  settings.sidebarVisible = !settings.sidebarVisible;
  applySidebarVisibility();
  saveSettings(settings);
});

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
const SIDEBAR_TABS = ["outline", ...(isPhone ? ["files"] : []), "images", "git"];

function applySidebarTab() {
  const tab = SIDEBAR_TABS.includes(settings.sidebarTab) ? settings.sidebarTab : "outline";
  for (const button of sidebarTabsEl.querySelectorAll(".sidebar-tab")) {
    const on = button.dataset.tab === tab;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
  }
  outlinePanelEl.hidden = tab !== "outline";
  resourcesPanelEl.hidden = tab !== "images";
  gitPanelEl.hidden = tab !== "git";
  if (isPhone) filesPanelEl.hidden = tab !== "files";
}

function setSidebarTab(tab) {
  settings.sidebarTab = tab;
  applySidebarTab();
  saveSettings(settings);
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
  (async () => {
    const paths = dragged ? [dragged] : await addImageFiles(files);
    if (paths.length) insertImagesInEditor(paths, "inline", pos);
  })();
  return true;
}

function onEditorPaste(e) {
  const data = e.clipboardData;
  if (!data || data.getData("text/plain")) return false;
  const file = [...data.files].find((f) => IMAGE_TYPE.test(f.type));
  if (!file) return false;
  e.preventDefault();
  const pos = view.state.selection.main.head;
  savePastedImage(file).then((path) => path && insertImagesInEditor([path], "inline", pos));
  return true;
}

/* ----- Edits from the engine ----- */

const hasUnsentEdits = () =>
  [...syncByFile.values()].some((sync) => sync.hash === null || !sync.pending.empty);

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
    if (idle && !hasUnsentEdits() && !previewCurrent) {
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
 * Makes edits the engine worked out (`{ path, from, to, insert, expect }`) in
 * the editor, like typing, so they can be undone and are saved as usual. The
 * file the edited image is in (`select`) is shown, with the cursor on it.
 * Resolves to whether they were made.
 */
async function applyEngineEdits(edits, select) {
  if (!edits.length) return true;
  const keyOf = (path) => path ?? UNTITLED;
  const byFile = new Map();
  for (const edit of edits) {
    const key = keyOf(edit.path);
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push(edit);
  }
  try {
    for (const key of byFile.keys()) if (key !== UNTITLED) await ensureBuffer(key);
  } catch (e) {
    alertError("Couldn't open the file to change it.", e);
    return false;
  }
  const focus = keyOf(select ? select.path : edits[0].path);
  if (focus !== syncKey() && !(await loadFileIntoView(focus))) return false;

  const docOf = (key) => (key === syncKey() ? view.state.doc : buffers.get(key)?.state.doc);
  for (const [key, list] of byFile) {
    const doc = docOf(key);
    const changed = list.some(
      (e) => !doc || e.to > doc.length || doc.sliceString(e.from, e.to) !== e.expect,
    );
    if (changed) {
      flashStatus("The text changed meanwhile. Try again.");
      return false;
    }
  }
  for (const [key, list] of byFile) {
    const changes = list.map(({ from, to, insert }) => ({ from, to, insert }));
    const annotations = isolateHistory.of("full");
    if (key === syncKey()) {
      const spec = { changes, annotations, scrollIntoView: true, userEvent: "input.preview" };
      if (select && keyOf(select.path) === key) spec.selection = { anchor: select.from };
      view.dispatch(spec);
      // The preview is where the edit was made; it shouldn't scroll to the cursor.
      cancelCursorSync();
    } else {
      // Another open file: like an edit typed there.
      const buf = buffers.get(key);
      const tr = buf.state.update({ changes, annotations, userEvent: "input.preview" });
      buf.state = tr.state;
      buf.dirty = true;
      const sync = syncByFile.get(key);
      if (sync) sync.pending = sync.pending.compose(tr.changes);
      arrange.mapChanges(key, tr.changes);
      autosaveBuffer(key);
    }
  }
  renderFileTree();
  scheduleCompile();
  return true;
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
  paneEl: document.querySelector(".preview-pane"),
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

/** Brings up the sidebar's Git panel. */
function showGit() {
  if (hooks.showPanel) return hooks.showPanel("git");
  if (!settings.sidebarVisible) sidebarToggleBtn.click();
  setSidebarTab("git");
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
   Boot
   --------------------------------------------------------------------- */

applyZoom();
renderFileTree();
if (startMode === "page") {
  settings.editorMode = startMode;
  switchEditor();
}

// Closing the window: save (or ask about) unsaved files first.
onCloseRequested(async () => {
  if (!(await settleUnsaved())) return;
  flushProjectState();
  await saveThumbnail();
  closeWindow();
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
    if (last) {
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

if (!isPhone) boot();

if (import.meta.env.DEV) import("./bench.js");
