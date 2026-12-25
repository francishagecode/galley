// Recent projects: the folders (and lone files) Galley has opened, each with
// the state to reopen it as it was left, and a thumbnail of its first page.
// Kept as JSON in the app's user-data folder, written shortly after each
// change and on quit.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { cp, lstat, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_RECENT = 40; // pinned projects don't count
const STATE_KEYS = [
  "activePath",
  "collapsed",
  "cursors",
  "zoom",
  "spreadZoom",
  "fit",
  "spreadFit",
  "pageLayout",
  "editorWidth",
  "editorHeight",
  "viewMode",
  "places", // on the phone, by the files' paths in the project
  "exported",
  "options",
  "goal",
  "spelling",
  "language",
  "tabs",
];

export class ProjectStore {
  /**
   * `thumbUrl(name, version)` is where the window finds a thumbnail, and
   * `onOpened(path)` is told of each project as it's opened.
   */
  constructor(dir, { thumbUrl, onOpened = () => {} }) {
    this.thumbUrl = thumbUrl;
    this.onOpened = onOpened;
    this.file = path.join(dir, "projects.json");
    this.thumbDir = path.join(dir, "thumbnails");
    this.data = this.#load();
    this.timer = null;
  }

  #load() {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      if (data.version === 1 && Array.isArray(data.projects)) return data;
    } catch {
      // Missing or unreadable: start over.
    }
    return { version: 1, session: null, projects: [] };
  }

  #changed() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  /** Writes pending changes now (atomically, so a crash can't truncate the file). */
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data, null, 1));
      renameSync(tmp, this.file);
    } catch (e) {
      console.warn("saving recent projects failed:", e);
    }
  }

  #find(id) {
    return this.data.projects.find((p) => p.id === id);
  }

  #add(id, kind) {
    const p = {
      id,
      kind,
      pinned: false,
      entry: null,
      state: {},
      thumbAt: 0,
      lastOpened: Date.now(),
    };
    this.data.projects.push(p);
    return p;
  }

  thumbName(id) {
    return `${createHash("sha1").update(id).digest("hex").slice(0, 20)}.png`;
  }

  /** Serves `<name>.png` from the thumbnail folder, or null. */
  thumbPath(name) {
    return /^[0-9a-f]{20}\.png$/.test(name) ? path.join(this.thumbDir, name) : null;
  }

  #describe(p, exists) {
    const home = os.homedir();
    const where = p.kind === "file" ? path.dirname(p.id) : p.id;
    return {
      ...p,
      name: p.name ?? path.basename(p.id),
      exists,
      location: where.startsWith(home + path.sep) ? "~" + where.slice(home.length) : where,
      thumb: p.thumbAt ? this.thumbUrl(this.thumbName(p.id), p.thumbAt) : null,
    };
  }

  /** Pinned first, then most recently opened; each says whether it still exists. */
  async list() {
    const sorted = [...this.data.projects].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.lastOpened - a.lastOpened,
    );
    return Promise.all(
      sorted.map(async (p) => {
        let exists = false;
        try {
          const s = await stat(p.id);
          exists = p.kind === "file" ? s.isFile() : s.isDirectory();
        } catch {}
        return this.#describe(p, exists);
      }),
    );
  }

  /** Records that `{ kind, path }` was opened; returns its record (with saved state). */
  open({ kind, path: id }) {
    const p = this.#find(id) ?? this.#add(id, kind);
    p.kind = kind;
    p.name = path.basename(id);
    p.lastOpened = Date.now();
    this.data.session = id;
    this.#trim();
    this.#changed();
    this.onOpened(id);
    return this.#describe(p, true);
  }

  /** The project that was open when Galley last quit, if any. */
  session() {
    const p = this.data.session && this.#find(this.data.session);
    return p ? this.#describe(p, true) : null;
  }

  /** Back on the projects screen: nothing to reopen on the next launch. */
  close() {
    this.data.session = null;
    this.#changed();
  }

  /** Changes `pinned`, `entry`, or (merging) `state`. */
  update(id, patch = {}) {
    // On the phone, a project that was put there may be pinned before it's opened.
    const p = this.#find(id) ?? (patch.pinned ? this.#add(id, "folder") : null);
    if (!p) return;
    if ("pinned" in patch) p.pinned = Boolean(patch.pinned);
    if ("entry" in patch) p.entry = typeof patch.entry === "string" ? patch.entry : null;
    if (patch.state && typeof patch.state === "object") {
      for (const key of STATE_KEYS) if (key in patch.state) p.state[key] = patch.state[key];
    }
    this.#changed();
  }

  async remove(id) {
    this.data.projects = this.data.projects.filter((p) => p.id !== id);
    if (this.data.session === id) this.data.session = null;
    this.#changed();
    await rm(path.join(this.thumbDir, this.thumbName(id)), { force: true });
  }

  /** `write(file)` writes the picture there; it resolves to whether it did. */
  async saveThumbnail(id, write) {
    const p = this.#find(id);
    if (!p) return;
    await mkdir(this.thumbDir, { recursive: true });
    if (!(await write(path.join(this.thumbDir, this.thumbName(id))))) return;
    p.thumbAt = Date.now();
    this.#changed();
  }

  /** Moves a project's record along when its folder or file is renamed. */
  async rename(id, to) {
    const p = this.#find(id);
    if (!p) return;
    this.data.projects = this.data.projects.filter((q) => q.id !== to);
    await rm(path.join(this.thumbDir, this.thumbName(id)), { force: true });
    const moved = (file) =>
      file && file.startsWith(id + path.sep) ? to + file.slice(id.length) : file;
    p.id = to;
    p.name = path.basename(to);
    p.thumbAt = 0;
    p.entry = moved(p.entry);
    p.state.activePath = moved(p.state.activePath);
    if (this.data.session === id) this.data.session = to;
    this.#changed();
  }

  #trim() {
    const unpinned = this.data.projects
      .filter((p) => !p.pinned)
      .sort((a, b) => b.lastOpened - a.lastOpened);
    for (const p of unpinned.slice(MAX_RECENT)) {
      this.data.projects = this.data.projects.filter((q) => q !== p);
      rm(path.join(this.thumbDir, this.thumbName(p.id)), { force: true }).catch(() => {});
    }
  }
}

/**
 * Creates `<parent>/<name>` and writes `files` (relative path → text) into it,
 * or what's in the folder `from`. Refuses a folder that already has something in
 * it. Returns the folder.
 */
export async function createProjectFolder({ parent, name, files, from }) {
  name = String(name ?? "").trim();
  if (!name || name === "." || name === ".." || /[\\/]/.test(name)) {
    throw new Error("Choose a name without slashes.");
  }
  if (!parent || !path.isAbsolute(parent)) throw new Error("Choose where to create it.");
  const dir = path.join(parent, name);
  const entries = await readdir(dir).catch((e) => (e.code === "ENOENT" ? [] : null));
  if (entries === null || entries.length > 0) throw new Error(`“${name}” already exists there.`);
  await mkdir(dir, { recursive: true });
  if (from) {
    // A link in there could lead anywhere.
    const filter = async (source) => !(await lstat(source)).isSymbolicLink();
    await cp(from, dir, { recursive: true, filter });
  }
  for (const [rel, text] of Object.entries(files ?? {})) {
    const file = path.join(dir, rel);
    if (path.relative(dir, file).startsWith("..") || path.isAbsolute(rel)) continue;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, { flag: "wx" });
  }
  return dir;
}
