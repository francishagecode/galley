// Galley's Electron main process: one window running the frontend in src/,
// with the Rust Typst engine (engine/, bound in native/) doing compiles and
// page rendering off the main thread.
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  screen,
  session,
  shell,
} from "electron";
import { createHash } from "node:crypto";
import {
  constants as fsConstants,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import {
  copyFile,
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
import { GitService } from "./git.js";
import { AccountStore } from "./git-accounts.js";
import { GitError } from "./git-run.js";
import { createFile, duplicateFile, readText, renamePath, writeText } from "./files.js";
import { PackageIndex } from "./packages.js";
import { Dictionaries } from "./dictionaries.js";
import { lookUpDoi } from "./doi.js";
import { LastPages } from "./last-pages.js";
import { print } from "./print.js";
import { FileHistory } from "./history.js";
import { OwnTemplates } from "./templates.js";
import { Unsaved } from "./unsaved.js";
import { createProjectFolder, ProjectStore, THUMB_SCHEME } from "./projects.js";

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
const projects = isPrimary ? new ProjectStore(app.getPath("userData")) : null;
const lastPages = isPrimary
  ? new LastPages(path.join(app.getPath("userData"), "last-pages"))
  : null;
const unsaved = isPrimary ? new Unsaved(path.join(app.getPath("userData"), "unsaved")) : null;
const ownTemplates = isPrimary
  ? new OwnTemplates(path.join(app.getPath("userData"), "templates"))
  : null;
const fileHistory = isPrimary
  ? new FileHistory(path.join(app.getPath("userData"), "history"))
  : null;

// Thumbnails of the open project's images, for the resources panel.
const ASSET_SCHEME = "galley-asset";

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

// --- Commands ---------------------------------------------------------------

// File I/O is plain Node; everything else goes to the engine as JSON.
let dictionaries; // once the app is ready

const nodeCommands = {
  read_file_text: ({ path }) => readText(path),
  write_file_text: ({ path: file, content, keep }) => {
    const name = path.resolve(file);
    const keeping = {
      before: () => fileHistory.before(name, content),
      after: () => fileHistory.saved(name, content),
    };
    return writeText(file, content, keep ? keeping : {});
  },
  import_assets: ({ root, folder, paths }) => importAssets(root, folder, paths),
  write_asset: ({ root, folder, name, data }) => writeAsset(root, folder, name, data),
  trash_file: async ({ path: file }) => {
    checkInProject(file);
    await shell.trashItem(file);
  },
  create_file: ({ path: file, content }) => createFile(checkInProject(file), content),
  rename_path: async ({ from, to }) => {
    const [before, after] = [checkInProject(from), checkInProject(to)];
    await renamePath(before, after);
    await fileHistory.moved(before, after).catch(() => {});
  },
  duplicate_file: ({ path: file }) => duplicateFile(checkInProject(file)),
  export_document: async (args) => {
    const result = JSON.parse(await engine.invoke("export_document", JSON.stringify(args)));
    for (const file of result.files) exported.add(file);
    return result;
  },
  // Opens an exported document in the program for it. Only those, so nothing else
  // on the machine can be started from here: a bundle can have files of any kind,
  // with whatever the project puts in them.
  open_exported: async ({ path: file }) => {
    if (!exported.has(file)) throw new Error("That file wasn't exported from here.");
    if (!/\.(pdf|png|svg|html)$/i.test(file)) throw new Error("It isn't a document.");
    const problem = await shell.openPath(file);
    if (problem) throw new Error(problem);
  },
  print_document: async ({ name, request }) => {
    const result = await asking(
      print({
        name,
        parent: mainWindow,
        write: (file) =>
          engine.invoke("export_document", JSON.stringify({ ...request, path: file })),
      }),
    );
    exported.add(result.file); // to open it instead
    return result;
  },
  copy_page: async ({ image }) => {
    const png = await engine.pagePng(image);
    if (!png) throw new Error("The page isn't there any more.");
    const type = "image/png";
    await clipboard.write([new ClipboardItem({ [type]: new Blob([png], { type }) })]);
  },
  list_packages: async () => {
    const list = await packages.list();
    // The engine may be busy, downloading a package for one.
    loadPackageIndex().catch(() => {});
    return list;
  },
  template_thumbnail: (template) => packages.thumbnail(template),
  use_dictionary: (options) => dictionaries.use(options),
  look_up_doi: ({ doi }) => lookUpDoi(doi, (url, options) => net.fetch(url, options)),
};

/** Files exported since Galley started. */
const exported = new Set();

// --- Packages ---------------------------------------------------------------

const packages = new PackageIndex({
  file: path.join(app.getPath("userData"), "packages.json"),
  fetch: (url) => net.fetch(url),
  typst: async () => JSON.parse(await engine.invoke("typst_version", "{}")),
});

/** Downloads the template of the package called `name`; resolves to where it is. */
async function obtainTemplate(name) {
  const known = (await packages.list()).find((it) => it.name === name && it.template);
  if (!known) throw new Error(`There's no template called ${name}.`);
  const spec = `@preview/${name}:${known.version}`;
  const root = JSON.parse(await engine.invoke("obtain_package", JSON.stringify({ spec })));
  const folder = path.join(root, known.template.path);
  if (folder !== root && !isInside(folder, root)) throw new Error(`${name} has no template.`);
  return { folder, entrypoint: known.template.entrypoint };
}

/** Has the engine suggest packages from the list downloaded last, if there's one. */
async function loadPackageIndex() {
  if ((await packages.age()) === Infinity) return;
  await engine.invoke("set_package_index", JSON.stringify({ file: packages.file }));
}

// --- Project images -----------------------------------------------------------

// What Typst can show as an image, and so what the resources panel lists.
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".pdf"]);
const isImage = (file) => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase());

const isInside = (file, dir) => {
  const rel = path.relative(dir, path.resolve(file));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** Whether `file` is under the folder the window has open (and watches). */
const inOpenProject = (file) => Boolean(watchedRoot) && isInside(file, watchedRoot);

/** `file`, resolved; throws unless it's in the open project. */
function checkInProject(file) {
  if (!inOpenProject(file)) throw new Error("Only the open project's files can be changed.");
  return path.resolve(file);
}

/** The folder for new images: `folder` under the open project. */
function assetFolder(root, folder) {
  if (!watchedRoot || path.resolve(root) !== path.resolve(watchedRoot)) {
    throw new Error("Images can only be added to the open project.");
  }
  const dir = path.resolve(root, folder || "images");
  if (dir !== path.resolve(root) && !isInside(dir, root)) {
    throw new Error("Images go in a folder of the project.");
  }
  return dir;
}

/**
 * A path in `dir` for a file named `name`: that name if it's free, or already
 * holds exactly `data`; otherwise `name-2.png`, `name-3.png`, ….
 */
async function freePath(dir, name, data) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  for (let i = 1; ; i++) {
    const candidate = path.join(dir, i === 1 ? name : `${base}-${i}${ext}`);
    const existing = await readFile(candidate).catch((e) => (e.code === "ENOENT" ? null : e));
    if (existing === null) return { path: candidate, exists: false };
    if (Buffer.isBuffer(existing) && data && existing.equals(data)) {
      return { path: candidate, exists: true };
    }
  }
}

/**
 * Copies image files into the project's `folder` (images already in the
 * project stay where they are). Resolves to where each one is now.
 */
async function importAssets(root, folder, files) {
  const dir = assetFolder(root, folder);
  const out = [];
  for (const file of files ?? []) {
    if (!isImage(file)) continue;
    if (isInside(file, root)) {
      out.push(path.resolve(file));
      continue;
    }
    const data = await readFile(file);
    await mkdir(dir, { recursive: true });
    const dest = await freePath(dir, path.basename(file), data);
    if (!dest.exists) await copyFile(file, dest.path, fsConstants.COPYFILE_EXCL);
    out.push(dest.path);
  }
  return out;
}

/** Saves image bytes (a pasted screenshot, say) as `folder/name`; resolves to its path. */
async function writeAsset(root, folder, name, data) {
  const dir = assetFolder(root, folder);
  name = path.basename(String(name ?? ""));
  if (!isImage(name)) throw new Error("That isn't an image Typst can show.");
  const bytes = Buffer.from(data);
  await mkdir(dir, { recursive: true });
  const dest = await freePath(dir, name, bytes);
  if (!dest.exists) await writeFile(dest.path, bytes, { flag: "wx" });
  return dest.path;
}

// Thumbnails are cached on disk by file, size and modification time, and
// forgotten when they haven't been used for a couple of months.
const thumbCacheDir = path.join(app.getPath("userData"), "asset-thumbnails");
const THUMB_CACHE_DAYS = 60;

async function assetThumbnail(file, size) {
  if (!inOpenProject(file) || !isImage(file)) return null;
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
  if (!watchedRoot || !isImage(file)) return null;
  const blob = await git.blob(watchedRoot, rev, file);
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

// Errors come back as { error } rather than a rejection so the renderer gets
// the plain message instead of Electron's "Error invoking remote method" text.
ipcMain.handle("galley:invoke", async (_event, command, args = {}) => {
  try {
    const value = nodeCommands[command]
      ? await nodeCommands[command](args)
      : JSON.parse(await engine.invoke(command, JSON.stringify(args)));
    return { value };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
});

let questions = 0; // on screen now, so the window isn't to be closed

/** Waits for what `dialog` is answered. */
async function asking(dialog) {
  questions++;
  try {
    return await dialog;
  } finally {
    questions--;
  }
}

// A path, an array of paths with `multiple`, or null when cancelled.
ipcMain.handle("galley:open", async (event, options = {}) => {
  const properties = [options.directory ? "openDirectory" : "openFile"];
  if (options.multiple) properties.push("multiSelections");
  const { canceled, filePaths } = await asking(
    dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
      properties,
    }),
  );
  if (canceled || filePaths.length === 0) return null;
  return options.multiple ? filePaths : filePaths[0];
});

ipcMain.handle("galley:save", async (event, options = {}) => {
  const { canceled, filePath } = await asking(
    dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
    }),
  );
  return canceled ? null : filePath;
});

// A question. With `confirm` and `cancel`, true when `confirm` is chosen; with
// `buttons`, the index of the chosen one (`cancelId`, or else the last, cancels).
ipcMain.handle("galley:ask", async (event, options) => {
  const buttons = options.buttons ?? [options.confirm, options.cancel];
  const win = BrowserWindow.fromWebContents(event.sender);
  const { response } = await asking(
    dialog.showMessageBox(win, {
      type: options.type ?? "question",
      message: options.message,
      detail: options.detail,
      buttons,
      defaultId: 0,
      cancelId: options.cancelId ?? buttons.length - 1,
    }),
  );
  return options.buttons ? response : response === 0;
});

ipcMain.handle("galley:reveal", (_event, target) => shell.showItemInFolder(target));

ipcMain.handle("galley:close-window", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.allowClose?.();
});
ipcMain.handle("galley:stay-open", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.stayOpen?.();
});

// Tints the window controls drawn over the title bar to match the theme.
// Not every platform has an overlay to tint (macOS draws its own).
ipcMain.on("galley:title-bar", (event, { color, symbolColor, zoom = 1 } = {}) => {
  previewWindow?.webContents.setZoomFactor(zoom);
  try {
    BrowserWindow.fromWebContents(event.sender)?.setTitleBarOverlay({
      color,
      symbolColor,
      height: Math.round(44 * zoom),
    });
  } catch {}
});

ipcMain.handle("galley:paths", () => ({
  documents: app.getPath("documents"),
  home: os.homedir(),
}));

// Like ipcMain.handle, but errors come back as { error } rather than a
// rejection, so the renderer gets the plain message (see galley:invoke).
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { value: await fn(event, ...args) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });
}

handle("galley:create-project", async (_event, options) => {
  const { parent, name, files, template, own } = options;
  if (!template && !own) return createProjectFolder({ parent, name, files });
  const { folder, entrypoint } = own ? await ownTemplates.get(own) : await obtainTemplate(template);
  const root = await createProjectFolder({ parent, name, from: folder });
  projects.open({ kind: "folder", path: root });
  if (entrypoint) projects.update(root, { entry: path.join(root, entrypoint) });
  return root;
});

// --- Projects ---------------------------------------------------------------

// Thumbnails are the first page at card size, rasterized by the engine from
// the last compile (so the renderer only names the page) and kept on disk.
const THUMB_WIDTH = 480;

const projectMethods = {
  list: () => projects.list(),
  open: (target) => projects.open(target),
  session: () => projects.session(),
  close: () => projects.close(),
  update: (id, patch) => projects.update(id, patch),
  async remove(id) {
    await projects.remove(id);
    await lastPages.remove(id);
  },
  /** What the preview showed when the project was last open, or null. */
  lastPages: (id) => lastPages.load(id),
  /** Copies of text that isn't saved (see unsaved.js), by its file. */
  keepUnsaved: (file, text, about) => unsaved.keep(file, text, about),
  dropUnsaved: (files) => unsaved.drop(files),
  lostText: (id) => unsaved.lost(id),
  forgetLost: (ids) => unsaved.forget(ids),
  /** What files were before (see history.js). */
  versions: (file) => fileHistory.versions(path.resolve(file)),
  versionText: (file, at) => fileHistory.text(path.resolve(file), at),
  keepReplaced: (file, text) => fileHistory.replaced(path.resolve(file), text),
  clearVersions: () => fileHistory.clear(),
  /** The user's own templates (see templates.js). */
  templates: () => ownTemplates.list(),
  addTemplate({ name, entry }) {
    if (!watchedRoot) throw new Error("There's no project open.");
    const picture = projects.thumbPath(projects.thumbName(watchedRoot));
    return ownTemplates.add({ root: watchedRoot, name, entry, picture });
  },
  removeTemplate: (id) => ownTemplates.remove(id),
  saveLastPages: (id, shown) => lastPages.save(id, shown, (name) => engine.pagePng(name)),
  thumbnail: async (id, pageHash) => {
    if (!/^[0-9a-f]{32}$/.test(pageHash)) return;
    projects.saveThumbnail(id, await engine.pagePng(`${pageHash}-${THUMB_WIDTH}.png`));
  },
};

handle("galley:projects", (_event, method, ...args) => {
  if (!Object.hasOwn(projectMethods, method)) throw new Error(`unknown method: ${method}`);
  return projectMethods[method](...args);
});

// --- Git --------------------------------------------------------------------

const git = isPrimary
  ? new GitService({
      stateFile: path.join(app.getPath("userData"), "git.json"),
      accounts: new AccountStore(path.join(app.getPath("userData"), "git-accounts.json")),
      trash: (file) => shell.trashItem(file),
      fetch: (url, options) => net.fetch(url, options),
      onProgress: (progress) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send("galley:git-progress", progress);
        }
      },
    })
  : null;

// What the renderer may call. All but the first group take the project's folder
// first.
const GIT_METHODS = new Set([
  ...["tools", "identity", "setIdentity", "signedIn", "signIn", "signOut", "clone", "cancel"],
  ...["status", "isTracked", "trust", "trustOwner", "init", "setMedia", "downloadMedia"],
  ...["commit", "undoCommit", "discard", "ignore"],
  ...["log", "commitFiles", "diff", "restoreFile", "restoreAll", "revert", "tag", "deleteTag"],
  ...["branches", "switchBranch", "createBranch", "renameBranch", "deleteBranch", "merge"],
  ...["conflict", "resolve", "finishMerge", "abortMerge"],
  ...["setRemote", "fetchRemote", "mergeUpstream", "push", "createOnGitHub"],
]);

// Failures come back as { error } with what the renderer needs to help: what
// kind it is, Git's own words, the server it was about.
ipcMain.handle("galley:git", async (event, method, ...args) => {
  try {
    if (!GIT_METHODS.has(method)) throw new Error(`unknown method: ${method}`);
    const value = await git[method](...args);
    if (method === "status") watchGitDir(event.sender, value.gitDir ?? null);
    return { value };
  } catch (e) {
    if (!(e instanceof GitError)) console.warn(`git ${method} failed:`, e);
    const { code = "failed", message = String(e), detail, files, host, signedInAs } = e;
    return { error: { code, message, detail, files, host, signedInAs } };
  }
});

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
let watchedRoot = null;
ipcMain.handle("galley:watch", (event, root) => {
  projectWatcher?.close();
  projectWatcher = null;
  watchedRoot = root ? path.resolve(root) : null;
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
    const name = decodeURIComponent(new URL(request.url).pathname.slice(1));
    const png = (await engine.pagePng(name)) ?? (await lastPages.image(name));
    if (!png) return new Response(null, { status: 404 });
    return new Response(png, {
      headers: { "content-type": "image/png", "cache-control": "max-age=31536000, immutable" },
    });
  });

  protocol.handle(THUMB_SCHEME, async (request) => {
    const file = projects.thumbPath(new URL(request.url).pathname.slice(1));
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

// Where the windows were, each in a file of its own.
const stateFile = (name) => path.join(app.getPath("userData"), `${name}.json`);
const MAIN_STATE = "window-state";
const PREVIEW_STATE = "preview-window-state";

/** Where a window was last; null if that isn't known. */
function loadWindowState(name) {
  try {
    const state = JSON.parse(readFileSync(stateFile(name), "utf8"));
    // Drop the saved position if that part of the desktop no longer exists.
    const visible = screen
      .getAllDisplays()
      .some(
        ({ workArea: a }) =>
          state.x >= a.x && state.y >= a.y && state.x < a.x + a.width && state.y < a.y + a.height,
      );
    return visible ? state : { width: state.width, height: state.height };
  } catch {
    return null;
  }
}

function saveWindowState(win, name) {
  const bounds = win.getNormalBounds();
  try {
    writeFileSync(stateFile(name), JSON.stringify({ ...bounds, maximized: win.isMaximized() }));
  } catch {
    // Not worth interrupting quit over.
  }
}

let mainWindow = null;
let previewWindow = null; // the preview's own, while it has one

function createWindow() {
  const state = loadWindowState(MAIN_STATE) ?? { width: 1280, height: 820 };
  const win = (mainWindow = new BrowserWindow({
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
      // For src/spelling.js to ask about words. Chromium itself marks none in
      // the editor, and has no dictionary until one is wanted.
      spellcheck: true,
    },
  }));
  if (state.maximized) win.maximize();
  win.once("ready-to-show", () => win.show());

  // Closing asks the page first, so it can save (or ask about) unsaved
  // edits; it answers with galley:close-window, or galley:stay-open. If it
  // doesn't answer (a hung or broken page), closing again after a moment goes
  // through, except while there's a question to answer.
  let closeAllowed = false;
  let closeAskedAt = 0;
  win.on("close", (event) => {
    saveWindowState(win, MAIN_STATE);
    const contents = win.webContents;
    if (closeAllowed || contents.isDestroyed() || contents.isCrashed()) return;
    if (!questions && closeAskedAt && Date.now() - closeAskedAt > 3000) return;
    event.preventDefault();
    if (questions) return;
    closeAskedAt ||= Date.now();
    contents.send("galley:close-requested");
  });
  win.stayOpen = () => (closeAskedAt = 0);
  win.allowClose = () => {
    closeAllowed = true;
    win.close();
  };
  // The page crashed, perhaps out of memory. A new one opens the project again,
  // with what wasn't saved (see unsaved.js), unless it crashes right away.
  let crashedAt = 0;
  win.webContents.on("render-process-gone", (_event, { reason }) => {
    if (reason === "clean-exit" || Date.now() - crashedAt < 10_000) return;
    console.error("the window's page is gone:", reason);
    crashedAt = Date.now();
    win.webContents.reload();
  });

  // A reload starts the handshake over.
  win.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) closeAskedAt = 0;
  });

  // Links open in the browser; the window itself never navigates away (e.g. to
  // a file dropped onto it), though reloading is fine.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === "about:blank" && frameName === "galley-preview") return previewWindowOptions(win);
    if (/^(https?|mailto):/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("did-create-window", (preview) => watchPreviewWindow(preview, win));
  win.webContents.on("will-navigate", (event) => {
    if (event.url !== win.webContents.getURL()) event.preventDefault();
  });

  // Chromium has no built-in context menu; offer the usual editing actions.
  win.webContents.on("context-menu", (_event, params) => {
    const { editFlags, isEditable, selectionText } = params;
    if (!isEditable && !selectionText) return;
    Menu.buildFromTemplate([
      { role: "cut", enabled: editFlags.canCut, visible: isEditable },
      { role: "copy", enabled: editFlags.canCopy },
      { role: "paste", enabled: editFlags.canPaste, visible: isEditable },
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

/**
 * How the preview's own window opens (see src/pop-out.js): where it was, or on
 * another screen if there's one.
 */
function previewWindowOptions(win) {
  let state = loadWindowState(PREVIEW_STATE);
  if (state?.x === undefined) {
    const used = screen.getDisplayMatching(win.getBounds());
    const other = screen.getAllDisplays().find(({ id }) => id !== used.id);
    const { x, y, width, height } = other?.workArea ?? {};
    state = { width: 900, height: 820, ...(other && { x, y, width, height }) };
  }
  return {
    action: "allow",
    overrideBrowserWindowOptions: {
      ...{ x: state.x, y: state.y, width: state.width, height: state.height },
      ...{ minWidth: 360, minHeight: 300 },
      title: "Preview",
      backgroundColor: "#0b0c0e",
      icon: process.platform === "linux" ? path.join(here, "../build/icon.png") : undefined,
    },
  };
}

function watchPreviewWindow(preview, win) {
  previewWindow = preview;
  if (loadWindowState(PREVIEW_STATE)?.maximized) preview.maximize();
  // Loading, even nothing, sets the zoom back.
  preview.webContents.on("did-finish-load", () => {
    preview.webContents.setZoomFactor(win.webContents.getZoomFactor());
  });
  // It has the main window's page to thank for all that's in it.
  preview.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  preview.webContents.on("will-navigate", (event) => event.preventDefault());
  const close = () => {
    if (preview.isDestroyed()) return;
    saveWindowState(preview, PREVIEW_STATE); // which destroying it doesn't
    preview.destroy();
  };
  win.on("closed", close);
  const reloaded = ({ isMainFrame, isSameDocument }) => isMainFrame && !isSameDocument && close();
  win.webContents.on("did-start-navigation", reloaded);
  preview.on("close", (event) => {
    saveWindowState(preview, PREVIEW_STATE);
    // Quitting closes every window. This one stays until the main one is closed,
    // so that it's there again next time.
    if (Date.now() - quitAt < 1000 && !win.isDestroyed()) event.preventDefault();
  });
  preview.on("closed", () => {
    previewWindow = null;
    win.off("closed", close);
    if (!win.isDestroyed()) win.webContents.off("did-start-navigation", reloaded);
  });
}

let quitAt = 0;
app.on("before-quit", () => (quitAt = Date.now()));

app.on("second-instance", (_event, argv, workingDirectory) => {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const target = launchTarget(argv, workingDirectory);
  if (target) win.webContents.send("galley:open", target);
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => projects?.flush());

/**
 * Starts on the project that's going to open while the window is still loading,
 * so Typst has read and compiled it by the time the page asks.
 */
async function compileAhead() {
  const id = launchTarget(process.argv, process.cwd())?.root ?? projects.session()?.id;
  const { request } = (id && (await lastPages.load(id))) || {};
  // Session 0 comes before all of the page's own, which start from 1.
  if (request) await engine.invoke("compile_typst", JSON.stringify({ ...request, session: 0 }));
}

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
  // Before the window is there, so nothing is downloaded for it.
  dictionaries = new Dictionaries(session.defaultSession, () => app.getPreferredSystemLanguages());
  createWindow();
  compileAhead().catch(() => {});
  setTimeout(() => {
    pruneThumbnailCache().catch(() => {});
    lastPages.prune().catch(() => {});
    unsaved.prune().catch(() => {});
    fileHistory.prune().catch(() => {});
    loadPackageIndex().catch(() => {});
  }, 15000);
});
