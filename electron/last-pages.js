// What the preview of each project showed when it was closed: its pages' sizes,
// the images of the ones on screen, and what was compiled to get them. Opening
// the project again shows them at once, while Typst does its first compile,
// which in a long document takes a second or more.
//
// All of it can be deleted at any time: it's only there to save a wait.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const VERSION = 1;
const MAX_IMAGES = 8;
const MAX_PROJECTS = 40;

/** `<hash>-<width>.png`, as in the `galley-page:` scheme. */
const isImageName = (name) => typeof name === "string" && /^[0-9a-f]{32}-\d{1,5}\.png$/.test(name);

export class LastPages {
  /** Keeps a folder for each project under `dir`. */
  constructor(dir) {
    this.dir = dir;
    this.shown = null; // the folder of the project whose pages were read last
  }

  #folder(id) {
    return path.join(this.dir, createHash("sha1").update(id).digest("hex").slice(0, 20));
  }

  /**
   * Keeps what project `id` shows: `request` is what was compiled, `pages` and
   * `place` are the preview's, and `images` the names of the ones on screen,
   * which `render(name)` makes.
   */
  async save(id, { request, pages, place, images }, render) {
    const folder = this.#folder(id);
    const names = images.filter(isImageName).slice(0, MAX_IMAGES);
    const pngs = await Promise.all(names.map(render));
    await mkdir(folder, { recursive: true });
    await Promise.all(
      names.map((name, i) => pngs[i] && writeFile(path.join(folder, name), pngs[i])),
    );
    // The list goes last and all at once, so it's never of images that aren't there.
    const list = path.join(folder, "pages.json");
    await writeFile(`${list}.tmp`, JSON.stringify({ version: VERSION, request, pages, place }));
    await rename(`${list}.tmp`, list);
    for (const name of await readdir(folder)) {
      if (isImageName(name) && !names.includes(name)) await rm(path.join(folder, name));
    }
  }

  /** What `save` kept for `id`, or null. Its images are the ones `image` finds then. */
  async load(id) {
    const folder = this.#folder(id);
    this.shown = null;
    try {
      const kept = JSON.parse(await readFile(path.join(folder, "pages.json"), "utf8"));
      if (kept.version !== VERSION || !Array.isArray(kept.pages)) return null;
      this.shown = folder;
      return kept;
    } catch {
      return null;
    }
  }

  /** The image called `name` of the project read last, or null. */
  async image(name) {
    if (!this.shown || !isImageName(name)) return null;
    return readFile(path.join(this.shown, name)).catch(() => null);
  }

  async remove(id) {
    await rm(this.#folder(id), { recursive: true, force: true });
  }

  /** Lets go of all but the projects closed most recently. */
  async prune(keep = MAX_PROJECTS) {
    const folders = await readdir(this.dir).catch(() => []);
    const dated = await Promise.all(
      folders.map(async (name) => {
        const folder = path.join(this.dir, name);
        const at = await stat(path.join(folder, "pages.json")).catch(() => null);
        return { folder, at: at?.mtimeMs ?? 0 };
      }),
    );
    dated.sort((a, b) => b.at - a.at);
    for (const { folder } of dated.slice(keep)) await rm(folder, { recursive: true, force: true });
  }
}
