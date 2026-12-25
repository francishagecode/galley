// What the window can ask for, whichever shell it's in: reading and writing
// files, recent projects, images and Git. Electron's main process
// (electron/main.js) and the Android app (android/web/host.js) each make one of
// these and hand it what differs between them.
import { access, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { importAssets, isInside, writeAsset } from "./assets.js";
import { AccountStore } from "./git-accounts.js";
import { GitService } from "./git.js";
import { GitError } from "./git-run.js";
import { ProjectStore } from "./projects.js";

// Project thumbnails are the first page at card size, drawn by the engine from
// the last compile (so the window only names the page) and kept on disk.
const THUMB_WIDTH = 480;

// The Git methods the window may call. All but the first group take the
// project's folder first.
const GIT_METHODS = new Set([
  ...["tools", "identity", "setIdentity", "signedIn", "signIn", "signOut", "clone", "cancel"],
  ...["status", "isTracked", "trust", "trustOwner", "init", "setMedia", "downloadMedia"],
  ...["commit", "undoCommit", "discard", "ignore"],
  ...["log", "commitFiles", "diff", "restoreFile", "restoreAll", "revert", "tag", "deleteTag"],
  ...["branches", "switchBranch", "createBranch", "renameBranch", "deleteBranch", "merge"],
  ...["conflict", "resolve", "finishMerge", "abortMerge"],
  ...["setRemote", "fetchRemote", "mergeUpstream", "push", "createOnGitHub"],
]);

const PROJECT_METHODS = new Set(["list", "open", "session", "close", "update", "remove", "rename"]);

export class Backend {
  /**
   * - `dataDir`: where Galley keeps its own files.
   * - `engine`: `invoke(command, args)` runs a command of the Typst engine, and
   *   `writePage(name, file)` draws a page to a file, resolving to whether it did.
   * - `vault`: the keychain (see git-accounts.js).
   * - `trash(path)`: moves a file to the trash.
   * - `fetch`: the web's.
   * - `thumbUrl`, `onOpened`: see projects.js.
   * - `onGitProgress({ label, percent })`: how a clone, fetch or push is getting on.
   * - `commands`, `projects`: what the shell can do besides, or in its own way.
   */
  constructor({
    dataDir,
    engine,
    vault,
    trash,
    fetch,
    thumbUrl,
    onOpened,
    onGitProgress,
    commands = {},
    projects = {},
  }) {
    this.engine = engine;
    this.trash = trash;
    this.projectStore = new ProjectStore(dataDir, { thumbUrl, onOpened });
    this.git = new GitService({
      stateFile: path.join(dataDir, "git.json"),
      accounts: new AccountStore(path.join(dataDir, "git-accounts.json"), vault),
      trash,
      fetch,
      onProgress: onGitProgress,
    });
    /** The folder the window has open (and watches). */
    this.openRoot = null;
    this.commands = {
      read_file_text: ({ path: file }) => readFile(file, "utf8"),
      write_file_text: ({ path: file, content }) => writeFile(file, content),
      import_assets: ({ root, folder, paths }) => {
        return importAssets(this.#project(root), folder, paths);
      },
      write_asset: ({ root, folder, name, data }) => {
        return writeAsset(this.#project(root), folder, name, data);
      },
      rename_file: ({ path: file, name }) => this.#rename(file, name),
      trash_file: async ({ path: file }) => {
        if (!this.isOpenFile(file)) {
          throw new Error("Only files in the open project can be removed.");
        }
        return this.trash(file);
      },
      ...commands,
    };
    this.projectMethods = projects;
  }

  /** Whether `file` is in the open project. */
  isOpenFile(file) {
    return Boolean(this.openRoot) && isInside(file, this.openRoot);
  }

  #project(root) {
    if (!this.openRoot || path.resolve(root) !== path.resolve(this.openRoot)) {
      throw new Error("Images can only be added to the open project.");
    }
    return root;
  }

  /** Renames a file or folder of the open project, in place; resolves to its new path. */
  async #rename(file, name) {
    if (!this.isOpenFile(file)) throw new Error("Only files in the open project can be renamed.");
    name = String(name ?? "").trim();
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) {
      throw new Error("Choose a name without slashes.");
    }
    const to = path.join(path.dirname(file), name);
    if (to === file) return file;
    // Only the case differs: the same file where case doesn't count.
    if (to.toLowerCase() !== file.toLowerCase()) {
      const taken = await access(to).then(
        () => true,
        () => false,
      );
      if (taken) throw new Error(`“${name}” already exists there.`);
    }
    await rename(file, to);
    return to;
  }

  /** Runs a command: one of ours, or else the engine's. */
  async invoke(command, args = {}) {
    if (Object.hasOwn(this.commands, command)) return this.commands[command](args);
    return this.engine.invoke(command, args);
  }

  /** Recent projects; see projects.js. */
  async projects(method, ...args) {
    if (method === "thumbnail") {
      const [id, pageHash] = args;
      if (!/^[0-9a-f]{32}$/.test(pageHash)) return undefined;
      return this.projectStore.saveThumbnail(id, (file) =>
        this.engine.writePage(`${pageHash}-${THUMB_WIDTH}.png`, file),
      );
    }
    if (Object.hasOwn(this.projectMethods, method)) return this.projectMethods[method](...args);
    if (!PROJECT_METHODS.has(method)) throw new Error(`unknown method: ${method}`);
    return this.projectStore[method](...args);
  }

  /**
   * Runs a Git method. Failures come back as `{ error }` with what the window
   * needs to help: what kind it is, Git's own words, the server it was about.
   */
  async callGit(method, ...args) {
    try {
      if (!GIT_METHODS.has(method)) throw new Error(`unknown method: ${method}`);
      return { value: await this.git[method](...args) };
    } catch (e) {
      if (!(e instanceof GitError)) console.warn(`git ${method} failed:`, e);
      const { code = "failed", message = String(e), detail, files, host, signedInAs } = e;
      return { error: { code, message, detail, files, host, signedInAs } };
    }
  }
}
