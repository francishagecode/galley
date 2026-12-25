// The Android app's half of what the page asks for: the same `window.galley`
// that electron/preload.cjs offers on the desktop. The logic behind it is
// shared (host/) and runs right here in the page, on top of the Rust and Kotlin
// halves (native.js). `window.galley.phone` has what only a phone can do.
import "./globals.js";
import path from "node:path";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { Backend } from "../../host/backend.js";
import { createProjectFolder } from "../../host/projects.js";
import { lookUpDoi } from "../../electron/doi.js";
import { fromMarkdown, looksLikeMarkdown } from "../../src/markdown.js";
import { createKeyboard } from "./keyboard.js";
import { call, callSync, fromBase64, listen, setup } from "./native.js";
import { disarm } from "./disarm.js";
import { createTrash } from "./trash.js";

const { dirs } = setup;
const trash = createTrash(dirs.trash);

/** `fetch`, by Rust: the page itself may only talk to the app. */
async function fetch(url, { method, headers, body } = {}) {
  const answer = await call("web.fetch", { url, method, headers, body });
  return new Response([204, 304].includes(answer.status) ? null : fromBase64(answer.body), {
    status: answer.status,
    headers: answer.headers,
  });
}

const progressListeners = [];

/** Where a file or folder is to be; throws if it's outside the project, or taken. */
async function checkFree(file, from) {
  if (!backend.isOpenFile(file)) throw new Error("That's outside the open project.");
  if (from && from.toLowerCase() === file.toLowerCase()) return;
  if (await stat(file).catch(() => null)) {
    throw new Error(`There's already something called ${path.basename(file)} there.`);
  }
}

const commands = {
  async create_file({ path: file, content = "" }) {
    await checkFree(file);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content, { flag: "wx" });
  },
  async rename_path({ from, to }) {
    if (!backend.isOpenFile(from)) throw new Error("That's outside the open project.");
    await checkFree(to, from);
    await mkdir(path.dirname(to), { recursive: true });
    await rename(from, to);
  },
  async duplicate_file({ path: file }) {
    if (!backend.isOpenFile(file)) throw new Error("That's outside the open project.");
    const dir = path.dirname(file);
    const ext = path.extname(file);
    const base = path.basename(file, ext).replace(/ copy( \d+)?$/, "");
    const copy = path.join(dir, await freeName(dir, `${base} copy${ext}`));
    await call("files.copy", { path: file, to: copy, new: true });
    return copy;
  },
  look_up_doi: ({ doi }) => lookUpDoi(doi, fetch),
  // The keyboard checks spelling, and there's no list of Typst Universe here.
  use_dictionary: async () => ({ available: [], language: null }),
  list_packages: async () => [],
  template_thumbnail: async () => null,
};

// What the desktop keeps besides projects (see electron/main.js). Here, writing is
// saved right away and undone from the phone's own history.
const projectMethods = {
  lastPages: async () => null,
  saveLastPages: async () => {},
  keepUnsaved: async () => {},
  dropUnsaved: async () => {},
  lostText: async () => [],
  forgetLost: async () => {},
  versions: async () => [],
  versionText: async () => null,
  keepReplaced: async () => {},
  clearVersions: async () => {},
  templates: async () => [],
};

const backend = new Backend({
  dataDir: dirs.data,
  engine: {
    invoke: (command, args) => call(command, args),
    writePage: (name, file) => call("pictures.page", { name, path: file }),
  },
  // The Android Keystore: the key never leaves it.
  vault: {
    available: () => true,
    encrypt: (text) => callSync("app.encrypt", { text }),
    decrypt: (text) => callSync("app.decrypt", { text }),
  },
  commands,
  projects: projectMethods,
  trash: (file) => trash.add(file),
  fetch,
  thumbUrl: (name, version) => `/native/thumb/${name}?v=${version}`,
  onOpened: () => {},
  onGitProgress: (progress) => progressListeners.forEach((listener) => listener(progress)),
});

// --- Noticing changes -------------------------------------------------------

// Files change outside the editor when Git works on them, when another app does
// (through the system's Files app), and when Galley adds an image, say. Instead
// of a watch on every folder, which would keep the app awake, the project is
// looked over after anything that may have changed it.

const filesListeners = [];
const gitListeners = [];
let seen = new Map(); // path → what it looked like
let looking = Promise.resolve();

async function snapshot(root) {
  const files = await call("list_project_files", { root });
  return new Map(files.map((f) => [f.path, f.is_dir ? "folder" : `${f.modified} ${f.size}`]));
}

function lookForChanges() {
  looking = looking.then(async () => {
    const root = backend.openRoot;
    if (!root) return;
    const now = await snapshot(root).catch(() => null);
    if (!now || root !== backend.openRoot) return;
    const paths = [];
    let restructured = false;
    for (const [file, look] of now) {
      if (!seen.has(file)) restructured = true;
      if (seen.get(file) !== look) paths.push(file);
    }
    for (const file of seen.keys()) {
      if (now.has(file)) continue;
      restructured = true;
      paths.push(file);
    }
    seen = now;
    if (paths.length) filesListeners.forEach((listener) => listener({ paths, restructured }));
  });
  return looking;
}

const CHANGING_COMMANDS = new Set([
  ...["import_assets", "write_asset", "rename_file", "trash_file"],
  ...["create_file", "rename_path", "duplicate_file"],
]);
const LOOKING_METHODS = new Set([
  ...["tools", "identity", "signedIn", "status", "isTracked", "log", "commitFiles", "diff"],
  ...["branches", "conflict", "cancel"],
]);

listen("resume", () => {
  lookForChanges();
  gitListeners.forEach((listener) => listener());
});

// --- What the app is asked to open -------------------------------------------

let onLaunch = null;
let launch = null; // before there's anyone to tell
listen("launch", ({ request }) => (onLaunch ? onLaunch(request) : (launch = request)));

// --- Projects ----------------------------------------------------------------

/** `name`, or `name 2`, `name 3`…, whichever is free in `dir`. */
async function freeName(dir, name) {
  const taken = new Set((await readdir(dir).catch(() => [])).map((n) => n.toLowerCase()));
  const ext = /\.\w{1,8}$/.exec(name)?.[0] ?? ""; // not the end of "Notes on v2. Draft"
  const base = path.basename(name, ext);
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? name : `${base} ${i}${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** A name that works as a folder's. */
const plainName = (name) =>
  name
    .replace(/[\\/:*?"<>|\0-\x1f]+/g, " ") // eslint-disable-line no-control-regex
    .trim()
    .replace(/^\.+/, "") || "Untitled";

/** Every folder in Projects, newest first after those that were opened. */
async function listProjects() {
  await mkdir(dirs.projects, { recursive: true });
  const known = (await backend.projects("list")).filter(
    // Deleted in the Files app, say: there's nothing to look for elsewhere.
    (record) => record.exists || !record.id.startsWith(dirs.projects + path.sep),
  );
  const ids = new Set(known.map((record) => record.id));
  const others = [];
  for (const entry of await readdir(dirs.projects, { withFileTypes: true })) {
    const id = path.join(dirs.projects, entry.name);
    if (!entry.isDirectory() || entry.name.startsWith(".") || ids.has(id)) continue;
    const { mtimeMs } = await stat(id);
    others.push({
      ...{ id, kind: "folder", name: entry.name, pinned: false, exists: true, thumb: null },
      ...{ lastOpened: mtimeMs, location: "" },
    });
  }
  others.sort((a, b) => b.lastOpened - a.lastOpened);
  return [...known, ...others];
}

async function renameProject(id, name) {
  const to = path.join(path.dirname(id), plainName(name));
  if (to === id) return id;
  if (to.toLowerCase() !== id.toLowerCase()) {
    const taken = await stat(to).then(
      () => true,
      () => false,
    );
    if (taken) throw new Error(`There's already a project called “${path.basename(to)}”.`);
  }
  await rename(id, to);
  await backend.projects("rename", id, to);
  return to;
}

/** Whether a file is something other than text. */
async function isBinary(file) {
  try {
    return (await readFile(file, "utf8")).slice(0, 8000).includes("\0");
  } catch {
    return true; // not UTF-8
  }
}

/**
 * Makes a project of something that was picked or sent (a copy in the cache
 * folder): a folder, a ZIP archive, a Typst file, or one in Markdown. Resolves to the
 * project.
 */
async function adopt(file) {
  await mkdir(dirs.projects, { recursive: true });
  const info = await stat(file);
  const ext = path.extname(file).toLowerCase();
  const name = plainName(path.basename(file, info.isDirectory() ? "" : path.extname(file)));
  const dir = path.join(dirs.projects, await freeName(dirs.projects, name));
  if (info.isDirectory()) {
    await disarm(file);
    await rename(file, dir);
  } else if (ext === ".zip") {
    const unpacked = await call("app.unzip", { path: file });
    await disarm(unpacked);
    // Archives often have everything in one folder, named like the archive.
    const inside = await readdir(unpacked, { withFileTypes: true });
    const only = inside.length === 1 && inside[0].isDirectory();
    await rename(only ? path.join(unpacked, inside[0].name) : unpacked, dir);
    if (only) await rm(unpacked, { recursive: true, force: true });
    await rm(file, { force: true });
  } else {
    if (await isBinary(file)) {
      await rm(file, { force: true });
      throw new Error("Galley opens Typst and Markdown files, and projects as ZIP archives.");
    }
    let text = await readFile(file, "utf8");
    if (/^\.(md|markdown)$/.test(ext) || (ext !== ".typ" && looksLikeMarkdown(text))) {
      text = fromMarkdown(text);
    }
    await rm(file, { force: true });
    // The same file opened again, with nothing done to it since.
    const before = path.join(dirs.projects, name);
    if (text === (await readFile(path.join(before, "main.typ"), "utf8").catch(() => null))) {
      return before;
    }
    await mkdir(dir);
    await writeFile(path.join(dir, "main.typ"), text);
  }
  return dir;
}

// --- Fonts -------------------------------------------------------------------

const FONT = /\.(ttf|otf|ttc|otc)$/i;

const fonts = {
  list: async () => (await readdir(dirs.fonts).catch(() => [])).filter((name) => FONT.test(name)),
  /** Lets the user pick font files; resolves to how many were added. */
  async add() {
    const files = (await call("app.pick", { kind: "file", multiple: true })) ?? [];
    await mkdir(dirs.fonts, { recursive: true });
    let added = 0;
    for (const file of files) {
      if (!FONT.test(file)) continue;
      await rename(file, path.join(dirs.fonts, path.basename(file)));
      added++;
    }
    return added;
  },
  remove: (name) => rm(path.join(dirs.fonts, path.basename(name)), { force: true }),
};

// --- What the page sees --------------------------------------------------------

const only = (promise) => promise.then((files) => files?.[0] ?? null);

window.galley = {
  platform: "android",

  async invoke(command, args) {
    const value = await backend.invoke(command, args);
    if (CHANGING_COMMANDS.has(command)) lookForChanges();
    return value;
  },
  /** Pictures and files are copied into the cache, a folder into Projects. */
  async open({ directory, multiple, filters = [] } = {}) {
    if (directory) {
      const folder = await call("app.pick", { kind: "folder" });
      return folder ? adopt(folder[0]) : null;
    }
    const pictures = filters.some(({ extensions = [] }) => extensions.includes("png"));
    const picked = call("app.pick", { kind: pictures ? "images" : "file", multiple });
    return multiple ? picked : only(picked);
  },
  // Asked in the page, as sheets: src/mobile/index.js puts these in.
  save: () => Promise.resolve(null),
  ask: () => Promise.resolve(0),
  reveal: (target) => call("app.reveal", { path: target }),
  paths: async () => ({ documents: dirs.projects, home: dirs.home }),
  createProject: async (options) => {
    return createProjectFolder({ ...options, name: plainName(options.name) });
  },
  async projects(method, ...args) {
    return method === "list" ? listProjects() : backend.projects(method, ...args);
  },
  async git(method, ...args) {
    const result = await backend.callGit(method, ...args);
    if (!LOOKING_METHODS.has(method)) {
      await lookForChanges();
      gitListeners.forEach((listener) => listener());
    }
    return result;
  },
  onGitProgress: (callback) => progressListeners.push(callback),
  onGitChanged: (callback) => gitListeners.push(callback),
  async watch(root) {
    backend.openRoot = root ? path.resolve(root) : null;
    seen = new Map();
    if (root) seen = await snapshot(root).catch(() => new Map());
  },
  onFilesChanged: (callback) => filesListeners.push(callback),
  takeLaunchTarget: async () => null, // see `phone.launched`
  onOpenRequest: () => {},
  onCloseRequested: () => {},
  closeWindow: () => call("app.leave"),
  stayOpen: () => {},
  setZoom: () => {}, // the system has a size for everything
  misspelled: () => [],
  spellings: () => [],
  pathForFile: () => "",
  pictures: {
    page: (name) => `/native/page/${name}`,
    asset: (file, size, version) =>
      `/native/asset?path=${encodeURIComponent(file)}&size=${size}&v=${version}`,
    version: (rev, file, size) =>
      `/native/version?root=${encodeURIComponent(backend.openRoot ?? "")}` +
      `&rev=${encodeURIComponent(rev)}&path=${encodeURIComponent(file)}&size=${size}`,
  },

  phone: {
    version: setup.version,
    projectsDir: dirs.projects,
    /** Calls back when the app goes to the background ("pause") and the like. */
    listen,
    /**
     * Resolves to what the app was opened for, if anything, and calls back with what
     * it's asked for from then on: `{ kind }` is "note", "page", "open" or "project"
     * (with `path`), "share" (with `text` and `files`), or "failed" when a file
     * couldn't be read.
     */
    async launched(callback) {
      await call("app.ready"); // the app keeps what happens until then
      const first = launch;
      onLaunch = callback;
      return first;
    },
    renameProject,
    adopt,
    fonts,
    trash,
    /** Moves a project to the trash; resolves to its id there. */
    async deleteProject(id) {
      const item = await trash.add(id);
      await backend.projects("remove", id);
      return item;
    },
    /** A copy of what's at `id`, under a new name; resolves to where it is. */
    async duplicateProject(id) {
      const to = path.join(dirs.projects, await freeName(dirs.projects, path.basename(id)));
      await call("files.copy", { path: id, to });
      return to;
    },
    freeName,
    /** Moves a file, making the folders it goes in; what's there already stays. */
    async moveFile(from, to) {
      const taken = await stat(to).catch(() => null);
      if (taken && from.toLowerCase() !== to.toLowerCase()) {
        throw new Error(`There's already a file called “${path.basename(to)}” there.`);
      }
      await mkdir(path.dirname(to), { recursive: true });
      await rename(from, to);
      await lookForChanges();
    },
    readFile: (file) => readFile(file, "utf8"),
    writeFile,
    makeDir: (dir) => mkdir(dir, { recursive: true }),
    /** Lets the user pick a Typst file or an archive; resolves to a project of it. */
    async pickProject() {
      const files = await call("app.pick", { kind: "project" });
      return files ? adopt(files[0]) : null;
    },
    /** A new, empty folder in the cache, for what's to be shared. */
    async outbox() {
      const dir = path.join(dirs.cache, "share");
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      return dir;
    },
    pickImages: async () => (await call("app.pick", { kind: "images", multiple: true })) ?? [],
    takePhoto: () => only(call("app.photo")),
    share: (paths, title) => call("app.share", { paths, title }),
    saveCopy: (file) => call("app.saveCopy", { path: file }),
    /**
     * Says `sentences`, instead of anything it's saying, and tells how it's going
     * with "speech" events: `{ run, at, state }`, where `at` counts from `first` and
     * `state` is "start", "end" after the last, "lost" when something else needs to
     * be heard, or "failed".
     */
    speak: (what) => call("app.speak", what),
    hush: () => call("app.hush"),
    print: (file, title) => call("app.print", { path: file, title }),
    zip: (dir, to) => call("app.zip", { path: dir, to }),
    clipboard: () => call("app.clipboard"),
    openUrl: (url) => call("app.openUrl", { url }),
    ...createKeyboard({ call, listen }), // `keyboard(show)` and `isComing()`
    /** Those of the system's bars, `{ top, bottom }` as "#rrggbb". */
    colors: (colors) => call("app.colors", colors),
    haptic: (kind = "tick") => call("app.haptic", { kind }),
    shortcuts: (list) => call("app.shortcuts", { list }),
    leave: () => call("app.leave"),
    restart: () => call("app.restart"),
    /** Writes what Galley remembers of the projects now, not in a moment. */
    flush: () => backend.projectStore.flush(),
  },
};
