// Copies of text that isn't saved yet, so that a crash or a power cut doesn't
// take it along. Each file has its own, which goes away once the file is saved or
// its changes are thrown away.
//
// What's left when its project is opened again was lost. It's set aside then, so
// that nothing written from now on goes over it, until it's restored or refused.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const VERSION = 1;
const DAY = 24 * 60 * 60 * 1000;

// A file's copy, and one that was set aside, with when it was written.
const COPY = /^[0-9a-f]{20}\.json$/;
const LOST = /^[0-9a-f]{20}\.\d+\.json$/;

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

  /**
   * Keeps `text` for `file`, which has something else (or nothing) on disk. `crlf`
   * is about its lines, and `project` the one it's open in, which can be another
   * file that includes it.
   */
  keep(file, text, { crlf = false, project = null } = {}) {
    return this.#next(async () => {
      const copy = this.#copyOf(file);
      const kept = {
        ...{ version: VERSION, file, project, at: Date.now() },
        ...{ modified: await modified(file), crlf, text },
      };
      await mkdir(this.dir, { recursive: true });
      // Written beside it first, so a crash now leaves the copy before.
      await writeFile(`${copy}.tmp`, JSON.stringify(kept), { mode: 0o600 });
      await rename(`${copy}.tmp`, copy);
    });
  }

  /** `files` are saved, or their changes aren't wanted. */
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
   * What was lost of `project`, a file or a folder, which is being opened: `{ id,
   * path, text, crlf, at, exists, changed }`, the last of each file. `changed` says
   * the file isn't as it was then.
   */
  lost(project) {
    return this.#next(async () => {
      const folder = project.endsWith(path.sep) ? project : project + path.sep;
      const newest = new Map();
      for (const name of await readdir(this.dir).catch(() => [])) {
        if (!COPY.test(name) && !LOST.test(name)) continue;
        const kept = await this.#read(name);
        const isHere =
          kept && [kept.file, kept.project].some((it) => it === project || it?.startsWith(folder));
        if (!isHere) continue;
        const at = Math.round(Number(kept.at)) || 0;
        const id = LOST.test(name) ? name : name.replace(".json", `.${at}.json`);
        if (id !== name) await rename(path.join(this.dir, name), path.join(this.dir, id));
        if (!(newest.get(kept.file)?.at >= at)) newest.set(kept.file, { ...kept, id, at });
      }
      return Promise.all(
        [...newest.values()].map(async ({ id, file, text, crlf, at, modified: then }) => {
          const now = await modified(file);
          const changed = now !== then;
          return { id, path: file, text, crlf: crlf === true, at, exists: now !== null, changed };
        }),
      );
    });
  }

  /** What was lost was restored, or isn't wanted: lets go of it, by its `ids`. */
  forget(ids) {
    return this.#next(() =>
      Promise.all(
        ids.filter((id) => LOST.test(id)).map((id) => rm(path.join(this.dir, id), { force: true })),
      ),
    );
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
