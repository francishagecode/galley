// The frontend's bridge to the app it runs in: Electron's main process (see
// electron/preload.cjs), or the Android app (see android/web/host.js).

/** Whether this is the phone app, whose layout is its own (see src/mobile/). */
export const isPhone = window.galley.platform === "android";

/** Runs a main-process command; rejects with the error message on failure. */
export const invoke = (command, args) => window.galley.invoke(command, args);

/** Asks for the page editor's own line to the engine (see page/wire.js). */
export const connectLive = () => window.galley.live();

/** Opens the menu to cut, copy and paste with, at the pointer. */
export const editMenu = (isSelected) => window.galley.editMenu(isSelected);

/** File dialogs: a path (or paths with `multiple`), or null when cancelled. */
export const open = (options) => window.galley.open(options);
export const save = (options) => window.galley.save(options);

/**
 * A native question. With `{ message, detail, confirm, cancel }`, true when
 * `confirm` is chosen; with `buttons` instead, the chosen index (the last
 * button cancels).
 */
export const ask = (options) => window.galley.ask(options);

/** Shows a file or folder in the system file manager. */
export const reveal = (path) => window.galley.reveal(path);

/** `{ documents, home }` folders. */
export const paths = () => window.galley.paths();

/**
 * Creates the folder `<parent>/<name>` holding `files` (relative path → text);
 * resolves to the folder. Rejects with a message if it already exists.
 */
export const createProject = (options) => window.galley.createProject(options);

/** Recent projects, kept by the main process (see host/projects.js). */
export const projects = {
  /** All of them: pinned first, then most recent, each with `exists` and `thumb`. */
  list: () => window.galley.projects("list"),
  /** Records `{ kind: "folder" | "file", path }` as opened; resolves to its record. */
  open: (target) => window.galley.projects("open", target),
  /** The project open at last quit, or null. */
  session: () => window.galley.projects("session"),
  /** Nothing is open any more (the projects screen is showing). */
  close: () => window.galley.projects("close"),
  /** Changes `pinned`, `entry` or `state` (merged). */
  update: (id, patch) => window.galley.projects("update", id, patch),
  remove: (id) => window.galley.projects("remove", id),
  /** Saves a page of the last compile as the project's thumbnail. */
  thumbnail: (id, pageHash) => window.galley.projects("thumbnail", id, pageHash),
};

/** Watches a folder (null to stop) for changes made outside Galley. */
export const watch = (root) => window.galley.watch(root);

/** Calls back with `{ paths, restructured }` once files under the watched folder change. */
export const onFilesChanged = (callback) => window.galley.onFilesChanged(callback);

/** The `{ root, file }` given on the command line (`galley <path>`), or null. Once only. */
export const takeLaunchTarget = () => window.galley.takeLaunchTarget();

/** Calls back with `{ root, file }` when `galley <path>` is run while Galley is open. */
export const onOpenRequest = (callback) => window.galley.onOpenRequest(callback);

/**
 * Calls back when the window is asked to close. Closing waits until
 * `closeWindow()` is called, so unsaved edits can be saved or asked about.
 */
export const onCloseRequested = (callback) => window.galley.onCloseRequested(callback);
export const closeWindow = () => window.galley.closeWindow();

// Pictures come from the app by URL; on the desktop that's from schemes of its
// own (see electron/main.js).
const pictures = window.galley.pictures ?? {
  page: (name) => `galley-page://localhost/${name}`,
  asset: (path, size, version) =>
    `galley-asset://localhost/thumb?path=${encodeURIComponent(path)}&size=${size}&v=${version}`,
  version: (rev, path, size) =>
    `galley-asset://localhost/version?rev=${encodeURIComponent(rev)}&path=${encodeURIComponent(path)}&size=${size}`,
};

/** URL of a preview page image rasterized by the engine (`<hash>-<width>.png`). */
export const pageImageUrl = (name) => pictures.page(name);

/** Where a file dropped onto the window is on disk ("" for one that isn't a file). */
export const pathForFile = (file) => window.galley.pathForFile(file);

/**
 * URL of a thumbnail of an image in the open project, at most `size` device
 * pixels on its longer side. `version` (the file's modification time) makes
 * a changed file load afresh.
 */
export const assetThumbUrl = (path, size, version = 0) => pictures.asset(path, size, version);

/**
 * Git, for the project in `root` (see host/git.js for what each method takes
 * and gives). Rejects with an Error whose `code` says what kind of problem it
 * is, and whose `detail` is Git's own output.
 */
export async function git(method, ...args) {
  const { value, error } = await window.galley.git(method, ...args);
  if (error) throw Object.assign(new Error(error.message), error);
  return value;
}

/** Calls back with `{ label, percent }` while a clone, fetch or push runs. */
export const onGitProgress = (callback) => window.galley.onGitProgress(callback);

/** Calls back when Git was used on the open project, here or in another program. */
export const onGitChanged = (callback) => window.galley.onGitChanged(callback);

/** URL of a thumbnail of `path` (from the repository's top) in the version `rev`. */
export const versionThumbUrl = (rev, path, size) => pictures.version(rev, path, size);
