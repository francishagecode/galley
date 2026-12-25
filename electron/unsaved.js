// Copies of text that isn't saved yet, so that a crash or a power cut doesn't
// take it along. Each file has its own, which goes away once the file is saved or
// its changes are thrown away. What's left when its project is opened again was
// lost, and is offered.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const VERSION = 1;
const DAY = 24 * 60 * 60 * 1000;

const modified = (file) =>
  stat(file).then(
    ({ mtimeMs }) => mtimeMs,
    () => null,
  );

export class Unsaved {
  constructor(dir) {
    this.dir = dir;
    this.turn = Promise.resolve();
  }

  #copyOf(file) {
    const name = createHash("sha1").update(file).digest("hex").slice(0, 20);
    return path.join(this.dir, `${name}.json`);
  }

  // One at a time, so an older text can't end up over a newer one.
  #next(work) {
    const done = this.turn.then(work);
    this.turn = done.catch(() => {});
    return done;
  }

  /** Keeps `text` for `file`, which has something else (or nothing) on disk. */
  keep(file, text) {
    return this.#next(async () => {
      const copy = this.#copyOf(file);
      const kept = { version: VERSION, file, at: Date.now(), modified: await modified(file), text };
      await mkdir(this.dir, { recursive: true });
      // Written beside it first, so a crash now leaves the copy before.
      await writeFile(`${copy}.tmp`, JSON.stringify(kept), { mode: 0o600 });
      await rename(`${copy}.tmp`, copy);
    });
  }

  drop(files) {
    return this.#next(() =>
      Promise.all(files.map((file) => rm(this.#copyOf(file), { force: true }))),
    );
  }

  async #read(name) {
    try {
      const kept = JSON.parse(await readFile(path.join(this.dir, name), "utf8"));
      const whole = typeof kept.file === "string" && typeof kept.text === "string";
      return kept.version === VERSION && whole ? kept : null;
    } catch {
      return null;
    }
  }

  /**
   * What was kept of `root`, a file or all that's in a folder: `{ path, text, at,
   * changed }`, where `changed` says the file isn't as it was then.
   */
  list(root) {
    return this.#next(async () => {
      const names = await readdir(this.dir).catch(() => []);
      const all = await Promise.all(
        names.filter((name) => name.endsWith(".json")).map((name) => this.#read(name)),
      );
      const folder = root.endsWith(path.sep) ? root : root + path.sep;
      const here = all.filter((kept) => kept?.file === root || kept?.file.startsWith(folder));
      return Promise.all(
        here.map(async ({ file, text, at, modified: then }) => ({
          ...{ path: file, text, at },
          changed: (await modified(file)) !== then,
        })),
      );
    });
  }

  /** Lets go of what nobody asked for in `days`. */
  prune(days = 90) {
    return this.#next(async () => {
      for (const name of await readdir(this.dir).catch(() => [])) {
        const file = path.join(this.dir, name);
        const at = await modified(file);
        if (at !== null && Date.now() - at > days * DAY) await rm(file, { force: true });
      }
    });
  }
}
