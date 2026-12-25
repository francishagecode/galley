// Galley's Electron main process: one window running the frontend in src/,
// with the Rust Typst engine (engine/, bound in native/) doing compiles and
// page rendering off the main thread.
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  screen,
  shell,
} from "electron";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isImage } from "../host/assets.js";
import { Backend } from "../host/backend.js";
import { createProjectFolder } from "../host/projects.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(here, "../dist");
const devUrl = process.env.GALLEY_DEV_URL;

// A second launch hands over to the running instance (see "second-instance").
const isPrimary = app.requestSingleInstanceLock();
if (!isPrimary) app.quit();

const { Engine } = createRequire(import.meta.url)("../native/galley.node");
// Cheap to create: the engine starts its own threads, and font discovery runs
// on them.
const engine = isPrimary ? new Engine(`galley/${app.getVersion()}`) : null;

// Thumbnails of recent projects, and of the open project's images.
const THUMB_SCHEME = "galley-thumb";
const ASSET_SCHEME = "galley-asset";

// Everything that isn't about Electron is shared with the Android app.
const backend = isPrimary
  ? new Backend({
      dataDir: app.getPath("userData"),
      engine: {
        async invoke(command, args) {
          return JSON.parse(await engine.invoke(command, JSON.stringify(args)));
        },
        async writePage(name, file) {
          const png = await engine.pagePng(name);
          if (png) await writeFile(file, png);
          return Boolean(png);
        },
      },
      vault: {
        // On some Linux setups there's no keychain, and "encrypted" means with
        // a password that's the same everywhere.
        available: () =>
          safeStorage.isEncryptionAvailable() &&
          (process.platform !== "linux" ||
            safeStorage.getSelectedStorageBackend() !== "basic_text"),
        encrypt: (text) => safeStorage.encryptString(text).toString("base64"),
        decrypt: (text) => safeStorage.decryptString(Buffer.from(text, "base64")),
      },
      trash: (file) => shell.trashItem(file),
      fetch: (url, options) => net.fetch(url, options),
      thumbUrl: (name, version) => `${THUMB_SCHEME}://localhost/${name}?v=${version}`,
      onOpened: (file) => app.addRecentDocument(file),
      onGitProgress(progress) {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send("galley:git-progress", progress);
        }
      },
    })
  : null;

// The built app is served from app://galley/ rather than file:// so it gets a
// stable origin (for localStorage) and a real Content-Security-Policy.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // CodeMirror styles elements inline
  `img-src 'self' data: blob: galley-page: ${THUMB_SCHEME}: ${ASSET_SCHEME}:`,
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: "galley-page", privileges: { standard: true, secure: true } },
  { scheme: THUMB_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true } },
]);

// --- Launch target ----------------------------------------------------------

// `galley <folder>` opens that folder as the project; `galley <file>` opens the
// file within its folder. Flags (Chromium's included) are ignored.
function launchTarget(argv, cwd) {
  const [arg] = argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith("-"));
  if (!arg) return null;
  const target = path.resolve(cwd, arg);
  try {
    const stat = statSync(target);
    if (stat.isDirectory()) return { root: target, file: null };
    if (stat.isFile()) return { root: path.dirname(target), file: target };
  } catch {
    // Not a path we can open; start normally.
  }
  return null;
}

// Handed to the renderer once, so a reload restores the last session instead.
let launch = launchTarget(process.argv, process.cwd());
ipcMain.handle("galley:take-launch-target", () => {
  const target = launch;
  launch = null;
  return target;
});

// --- Thumbnails of images ---------------------------------------------------

// Thumbnails are cached on disk by file, size and modification time, and
// forgotten when they haven't been used for a couple of months.
const thumbCacheDir = path.join(app.getPath("userData"), "asset-thumbnails");
const THUMB_CACHE_DAYS = 60;

async function assetThumbnail(file, size) {
  if (!backend.isOpenFile(file) || !isImage(file)) return null;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return null;
  const key = createHash("sha1")
    .update(`${path.resolve(file)}\0${info.size}\0${info.mtimeMs}\0${size}`)
    .digest("hex");
  const cached = path.join(thumbCacheDir, `${key}.png`);
  const hit = await readFile(cached).catch(() => null);
  if (hit) {
    const now = new Date();
    utimes(cached, now, now).catch(() => {});
    return hit;
  }
  const png = await engine.assetPng(path.resolve(file), size);
  if (png) {
    mkdir(thumbCacheDir, { recursive: true })
      .then(() => writeFile(cached, png))
      .catch(() => {});
  }
  return png;
}

/** A thumbnail of an image as it was in a version (see `GitService.blob`). */
async function versionThumbnail(rev, file, size) {
  if (!backend.openRoot || !isImage(file)) return null;
  const blob = await backend.git.blob(backend.openRoot, rev, file);
  if (!blob) return null;
  const cached = path.join(thumbCacheDir, `git-${blob.id}-${size}.png`);
  const hit = await readFile(cached).catch(() => null);
  if (hit) return hit;
  // The engine reads images from disk.
  const dir = await mkdtemp(path.join(os.tmpdir(), "galley-"));
  try {
    const copy = path.join(dir, `image${path.extname(file).toLowerCase()}`);
    await writeFile(copy, await blob.data());
    const png = await engine.assetPng(copy, size);
    if (png) {
      await mkdir(thumbCacheDir, { recursive: true });
      await writeFile(cached, png).catch(() => {});
    }
    return png;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function pruneThumbnailCache() {
  const before = Date.now() - THUMB_CACHE_DAYS * 86400e3;
  for (const name of await readdir(thumbCacheDir).catch(() => [])) {
    const file = path.join(thumbCacheDir, name);
    const info = await stat(file).catch(() => null);
    if (info && info.mtimeMs < before) await unlink(file).catch(() => {});
  }
}

// --- Commands ---------------------------------------------------------------

// Like ipcMain.handle, but errors come back as { error } rather than a
// rejection, so the renderer gets the plain message instead of Electron's
// "Error invoking remote method" text.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { value: await fn(event, ...args) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });
}

handle("galley:invoke", (_event, command, args) => backend.invoke(command, args));
handle("galley:create-project", (_event, options) => createProjectFolder(options));
handle("galley:projects", (_event, method, ...args) => backend.projects(method, ...args));

ipcMain.handle("galley:git", async (event, method, ...args) => {
  const result = await backend.callGit(method, ...args);
  if (method === "status" && result.value) watchGitDir(event.sender, result.value.gitDir ?? null);
  return result;
});

const editItems = ({ canCut, canCopy, canPaste, isEditable }) => [
  { role: "cut", enabled: canCut, visible: isEditable },
  { role: "copy", enabled: canCopy },
  { role: "paste", enabled: canPaste, visible: isEditable },
];

// The same menu for the page editor, which the browser doesn't know to be text.
ipcMain.on("galley:edit-menu", (event, isSelected) => {
  const flags = { canCut: isSelected, canCopy: isSelected, canPaste: true, isEditable: true };
  const window = BrowserWindow.fromWebContents(event.sender);
  Menu.buildFromTemplate(editItems(flags)).popup({ window });
});

// The page editor's own line to the engine: { id, kind, args } in, { id, data }
// or { id, error } out, with `data` as engine/src/live.rs describes.
const livePorts = new Set(); // one that nothing refers to is collected, and closed
ipcMain.on("galley:live", (event) => {
  const [port] = event.ports;
  livePorts.add(port);
  port.on("close", () => livePorts.delete(port));
  port.on("message", async ({ data: { id, kind, args } }) => {
    try {
      const work = kind === "page" ? engine.pageView(args) : engine.live(args);
      port.postMessage({ id, data: await work });
    } catch (e) {
      port.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
    }
  });
  port.start();
});

// A path, an array of paths with `multiple`, or null when cancelled.
ipcMain.handle("galley:open", async (event, options = {}) => {
  const properties = [options.directory ? "openDirectory" : "openFile"];
  if (options.multiple) properties.push("multiSelections");
  const { canceled, filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
      properties,
    },
  );
  if (canceled || filePaths.length === 0) return null;
  return options.multiple ? filePaths : filePaths[0];
});

ipcMain.handle("galley:save", async (event, options = {}) => {
  const { canceled, filePath } = await dialog.showSaveDialog(
    BrowserWindow.fromWebContents(event.sender),
    { title: options.title, defaultPath: options.defaultPath, filters: options.filters },
  );
  return canceled ? null : filePath;
});

// A question. With `confirm` and `cancel`, true when `confirm` is chosen; with
// `buttons`, the index of the chosen one (the last one cancels).
ipcMain.handle("galley:ask", async (event, options) => {
  const buttons = options.buttons ?? [options.confirm, options.cancel];
  const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
    type: options.type ?? "question",
    message: options.message,
    detail: options.detail,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  });
  return options.buttons ? response : response === 0;
});

ipcMain.handle("galley:reveal", (_event, target) => shell.showItemInFolder(target));

ipcMain.handle("galley:close-window", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.allowClose?.();
});

// Tints the window controls drawn over the title bar to match the theme.
// Not every platform has an overlay to tint (macOS draws its own).
ipcMain.on("galley:title-bar", (event, { color, symbolColor } = {}) => {
  try {
    BrowserWindow.fromWebContents(event.sender)?.setTitleBarOverlay({
      color,
      symbolColor,
      height: 44,
    });
  } catch {}
});

ipcMain.handle("galley:paths", () => ({
  documents: app.getPath("documents"),
  home: os.homedir(),
}));

// Commits, switches and fetches made in another program show up as changes in
// Git's own folder, which the project's watcher skips along with everything
// else hidden.
let gitWatcher = null;
let gitWatched = null;
function watchGitDir(sender, dir) {
  if (dir === gitWatched) return;
  gitWatcher?.close();
  gitWatcher = null;
  gitWatched = dir;
  if (!dir) return;
  let timer = null;
  try {
    gitWatcher = watch(dir, (_type, name) => {
      if (!name || !/^([A-Z_]*HEAD|index|packed-refs|config)$/.test(name)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!sender.isDestroyed()) sender.send("galley:git-changed");
      }, 150);
    });
    gitWatcher.on("error", () => {
      gitWatcher?.close();
      gitWatched = null;
    });
  } catch {
    gitWatched = null;
  }
}

// --- Watching ---------------------------------------------------------------

// Folders the engine's file listing skips, plus hidden files and the leftovers
// other editors make while saving (`.main.typ.swp`, `main.typ~`, Vim's 4913).
const UNWATCHED = new Set(["node_modules", "target", "dist", "build", "__pycache__", "4913"]);
const ignored = (name) => name.startsWith(".") || name.endsWith("~") || UNWATCHED.has(name);
const MAX_WATCH_DEPTH = 8;
const MAX_WATCHED_DIRS = 1000;

// Watches each folder under `root` on its own rather than with Node's recursive
// mode, so skipped folders cost nothing. Calls `onChange(paths, restructured)`
// once a burst of changes settles; `restructured` means files were added,
// removed or renamed.
function watchTree(root, onChange) {
  const watchers = new Map();
  let changed = new Set();
  let restructured = false;
  let timer = null;

  function flush() {
    const paths = [...changed];
    const moved = restructured;
    changed = new Set();
    restructured = false;
    onChange(paths, moved);
  }

  function unwatchDir(dir) {
    for (const [watched, watcher] of watchers) {
      if (watched === dir || watched.startsWith(dir + path.sep)) {
        watcher.close();
        watchers.delete(watched);
      }
    }
  }

  function watchDir(dir, depth) {
    if (depth > MAX_WATCH_DEPTH || watchers.size >= MAX_WATCHED_DIRS) return;
    let watcher;
    try {
      watcher = watch(dir, (type, name) => {
        if (!name || ignored(name)) return;
        const file = path.join(dir, name);
        if (type === "rename") {
          restructured = true;
          // A folder that appeared (or was replaced) needs a fresh watch; one
          // that's gone needs none.
          unwatchDir(file);
          try {
            if (statSync(file).isDirectory()) watchDir(file, depth + 1);
          } catch {}
        }
        changed.add(file);
        clearTimeout(timer);
        timer = setTimeout(flush, 100);
      });
    } catch {
      return;
    }
    watcher.on("error", () => unwatchDir(dir));
    watchers.set(dir, watcher);
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      if (entry.isDirectory() && !ignored(entry.name)) {
        watchDir(path.join(dir, entry.name), depth + 1);
      }
    }
  }

  watchDir(root, 0);
  return {
    close() {
      clearTimeout(timer);
      unwatchDir(root);
    },
  };
}

// The window watches the folder it has open, so edits made outside Galley (in
// another editor, by git, by a script) reach it. Null stops watching.
let projectWatcher = null;
ipcMain.handle("galley:watch", (event, root) => {
  projectWatcher?.close();
  projectWatcher = null;
  backend.openRoot = root ? path.resolve(root) : null;
  if (!root) return;
  const sender = event.sender;
  projectWatcher = watchTree(root, (paths, restructured) => {
    if (!sender.isDestroyed()) sender.send("galley:files-changed", { paths, restructured });
  });
});

// --- Protocols --------------------------------------------------------------

function registerProtocols() {
  // Preview page images, rasterized by the engine on a worker thread.
  protocol.handle("galley-page", async (request) => {
    const png = await engine.pagePng(decodeURIComponent(new URL(request.url).pathname.slice(1)));
    if (!png) return new Response(null, { status: 404 });
    return new Response(png, {
      headers: { "content-type": "image/png", "cache-control": "max-age=31536000, immutable" },
    });
  });

  protocol.handle(THUMB_SCHEME, async (request) => {
    const file = backend.projectStore.thumbPath(new URL(request.url).pathname.slice(1));
    const png = file && (await readFile(file).catch(() => null));
    if (!png) return new Response(null, { status: 404 });
    return new Response(png, {
      headers: { "content-type": "image/png", "cache-control": "max-age=31536000, immutable" },
    });
  });

  // galley-asset://localhost/thumb?path=<file>&size=<px>&v=<modified>
  // galley-asset://localhost/version?rev=<commit>&path=<file>&size=<px>
  protocol.handle(ASSET_SCHEME, async (request) => {
    const url = new URL(request.url);
    const file = url.searchParams.get("path");
    const size = Math.round(
      Math.min(2048, Math.max(16, Number(url.searchParams.get("size")) || 256)),
    );
    const rev = url.pathname === "/version" ? url.searchParams.get("rev") : null;
    const drawn = rev ? versionThumbnail(rev, file ?? "", size) : assetThumbnail(file ?? "", size);
    const png = await drawn.catch(() => null);
    if (!png) return new Response(null, { status: 404 });
    // "HEAD" and the sides of a conflict don't stay the same image.
    const lasting = !rev || /^[0-9a-f]{40,64}$/.test(rev);
    return new Response(png, {
      headers: {
        "content-type": "image/png",
        "cache-control": lasting ? "max-age=31536000, immutable" : "no-store",
      },
    });
  });

  protocol.handle("app", async (request) => {
    const file = path.join(distDir, decodeURIComponent(new URL(request.url).pathname));
    if (path.relative(distDir, file).startsWith("..")) return new Response(null, { status: 403 });
    const response = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(response.headers);
    headers.set("content-security-policy", CSP);
    return new Response(response.body, { status: response.status, headers });
  });
}

// --- Window -----------------------------------------------------------------

const stateFile = path.join(app.getPath("userData"), "window-state.json");

function loadWindowState() {
  try {
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    // Drop the saved position if that part of the desktop no longer exists.
    const visible = screen
      .getAllDisplays()
      .some(
        ({ workArea: a }) =>
          state.x >= a.x && state.y >= a.y && state.x < a.x + a.width && state.y < a.y + a.height,
      );
    return visible ? state : { width: state.width, height: state.height };
  } catch {
    return { width: 1280, height: 820 };
  }
}

function saveWindowState(win) {
  const bounds = win.getNormalBounds();
  try {
    writeFileSync(stateFile, JSON.stringify({ ...bounds, maximized: win.isMaximized() }));
  } catch {
    // Not worth interrupting quit over.
  }
}

function createWindow() {
  const state = loadWindowState();
  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 700,
    minHeight: 500,
    title: "Galley",
    show: false, // shown once the first frame is ready, so it never flashes white
    backgroundColor: "#0b0c0e", // the default theme's background
    // The window controls sit in the app's own title bar (see src/chrome.js),
    // tinted to match the theme through galley:title-bar.
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#0b0c0e", symbolColor: "#a3a4ab", height: 44 },
    // The taskbar icon on Linux; elsewhere it comes from the app bundle.
    icon: process.platform === "linux" ? path.join(here, "../build/icon.png") : undefined,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      // Typst source isn't prose, and Chromium would otherwise download
      // Hunspell dictionaries on Linux.
      spellcheck: false,
    },
  });
  if (state.maximized) win.maximize();
  win.once("ready-to-show", () => win.show());

  // Closing asks the page first, so it can save (or ask about) unsaved
  // edits; it answers with galley:close-window. If it doesn't answer (a hung
  // or broken page), closing again after a moment goes through.
  let closeAllowed = false;
  let closeAskedAt = 0;
  win.on("close", (event) => {
    saveWindowState(win);
    const contents = win.webContents;
    if (closeAllowed || contents.isDestroyed() || contents.isCrashed()) return;
    if (closeAskedAt && Date.now() - closeAskedAt > 3000) return;
    event.preventDefault();
    closeAskedAt = Date.now();
    contents.send("galley:close-requested");
  });
  win.allowClose = () => {
    closeAllowed = true;
    win.close();
  };
  // A reload starts the handshake over.
  win.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) closeAskedAt = 0;
  });

  // Links open in the browser; the window itself never navigates away (e.g. to
  // a file dropped onto it), though reloading is fine.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => {
    if (event.url !== win.webContents.getURL()) event.preventDefault();
  });

  // Chromium has no built-in context menu; offer the usual editing actions.
  win.webContents.on("context-menu", (_event, params) => {
    const { editFlags, isEditable, selectionText } = params;
    if (!isEditable && !selectionText) return;
    Menu.buildFromTemplate([
      ...editItems({ ...editFlags, isEditable }),
      { type: "separator", visible: isEditable },
      { role: "selectAll", enabled: editFlags.canSelectAll, visible: isEditable },
    ]).popup({ window: win });
  });

  if (devUrl) {
    win.webContents.on("before-input-event", (event, input) => {
      const devtools = input.key === "F12" || (input.control && input.shift && input.key === "I");
      if (input.type === "keyDown" && devtools) {
        win.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
    win.loadURL(devUrl);
  } else {
    win.loadURL("app://galley/index.html");
  }
  return win;
}

app.on("second-instance", (_event, argv, workingDirectory) => {
  const [win] = BrowserWindow.getAllWindows();
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const target = launchTarget(argv, workingDirectory);
  if (target) win.webContents.send("galley:open", target);
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => backend?.projectStore.flush());

app.whenReady().then(() => {
  if (!isPrimary) return;
  // The editor handles its own shortcuts; a menu bar would only add clutter and
  // conflicting accelerators. macOS still needs the standard app/edit menus.
  Menu.setApplicationMenu(
    process.platform === "darwin"
      ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }])
      : null,
  );
  registerProtocols();
  createWindow();
  setTimeout(() => pruneThumbnailCache().catch(() => {}), 15000);
});
