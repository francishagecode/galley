// Deleted files and projects. Android has no trash for an app's own files, so
// this is Galley's: a folder with one folder for each thing deleted, holding it
// and a note of where it was. They go for good after a month.
import path from "node:path";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";

const KEEP_DAYS = 30;
const NOTE = ".from.json";

export function createTrash(dir) {
  async function list() {
    const items = [];
    for (const id of await readdir(dir).catch(() => [])) {
      try {
        const { from, at } = JSON.parse(await readFile(path.join(dir, id, NOTE), "utf8"));
        const name = path.basename(from);
        const folder = (await stat(path.join(dir, id, name))).isDirectory();
        items.push({ id, from, at, name, folder });
      } catch {
        // Not one of ours, or half gone.
      }
    }
    return items.sort((a, b) => b.at - a.at);
  }

  const remove = (id) => rm(path.join(dir, path.basename(id)), { recursive: true, force: true });

  return {
    /** What's in it, the last deleted first: `{ id, name, from, at, folder }`. */
    list,
    remove,

    async add(file) {
      const at = Date.now();
      let id = String(at);
      for (let i = 2; await stat(path.join(dir, id)).catch(() => null); i++) id = `${at}-${i}`;
      const slot = path.join(dir, id);
      await mkdir(slot, { recursive: true });
      await writeFile(path.join(slot, NOTE), JSON.stringify({ from: file, at }));
      try {
        await rename(file, path.join(slot, path.basename(file)));
      } catch (e) {
        await rm(slot, { recursive: true, force: true });
        throw e;
      }
      return id;
    },

    /** Puts something back where it was; resolves to its path. */
    async restore(id) {
      const slot = path.join(dir, path.basename(id));
      const { from } = JSON.parse(await readFile(path.join(slot, NOTE), "utf8"));
      const taken = await stat(from).catch(() => null);
      if (taken)
        throw new Error(`There's something else called “${path.basename(from)}” there now.`);
      await mkdir(path.dirname(from), { recursive: true });
      await rename(path.join(slot, path.basename(from)), from);
      await rm(slot, { recursive: true, force: true });
      return from;
    },

    async empty() {
      for (const { id } of await list()) await remove(id);
    },

    /** Deletes what's been in it for long. */
    async prune() {
      const before = Date.now() - KEEP_DAYS * 86400e3;
      for (const { id, at } of await list()) if (at < before) await remove(id);
    },
  };
}
