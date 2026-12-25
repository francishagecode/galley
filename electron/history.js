// What files were before they were saved over, so that a paragraph that was deleted
// this morning can be had back, with or without Git. Only on this computer: a folder
// for each file, with its versions by the time they were last saved.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

const [pack, unpack] = [promisify(gzip), promisify(gunzip)];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const PAUSE = 5 * MINUTE; // autosave is every second or so: one version of that will do
const MAX_FILE = 5_000_000;
const MAX_ALL = 200_000_000;

const VERSION = /^(\d+)\.gz$/;

/**
 * Which of the versions at `times` (newest first) to let go of: all of the last day
 * stay, then one an hour for a week, and one a day for three months.
 */
export function outdated(times, now = Date.now()) {
  const kept = new Set();
  return times.filter((at) => {
    const age = now - at;
    if (age < DAY) return false;
    if (age > 90 * DAY) return true;
    const span = age < 7 * DAY ? HOUR : DAY;
    const slot = `${span}:${Math.floor(at / span)}`;
    if (kept.has(slot)) return true;
    kept.add(slot);
    return false;
  });
}

export class FileHistory {
  constructor(dir) {
    this.dir = dir;
    this.turn = Promise.resolve();
    this.last = new Map(); // file → when it was last looked at
  }

  #folderOf(file) {
    return path.join(this.dir, createHash("sha1").update(file).digest("hex").slice(0, 20));
  }

  #next(work) {
    const done = this.turn.then(work);
    this.turn = done.catch(() => {});
    return done;
  }

  /** When there are versions from, newest first. */
  async #times(folder) {
    const names = await readdir(folder).catch(() => []);
    return names
      .map((name) => Number(VERSION.exec(name)?.[1]))
      .filter(Boolean)
      .sort((a, b) => b - a);
  }

  /**
   * Keeps what `file` has on disk, which `text` is about to go over. While it's being
   * written that's done once in a while, not for every save.
   */
  before(file, text, now = Date.now()) {
    if (now - (this.last.get(file) ?? -Infinity) < PAUSE) return Promise.resolve();
    this.last.set(file, now);
    return this.#next(async () => {
      const about = await stat(file).catch(() => null);
      if (!about?.isFile() || !about.size || about.size > MAX_FILE) return;
      const data = await readFile(file);
      if (data.equals(Buffer.from(text))) return;
      await this.#add(file, Math.round(about.mtimeMs), data, now);
    });
  }

  /** Keeps `text`, which another program wrote over in `file`. */
  replaced(file, text, now = Date.now()) {
    if (!text || text.length > MAX_FILE) return Promise.resolve();
    return this.#next(() => this.#add(file, now, Buffer.from(text), now));
  }

  async #add(file, at, data, now) {
    const folder = this.#folderOf(file);
    const times = await this.#times(folder);
    if (times.length) {
      const newest = await readFile(path.join(folder, `${times[0]}.gz`)).then(unpack, () => null);
      if (newest?.equals(data)) return;
    } else {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(path.join(folder, "about.json"), JSON.stringify({ file }), { mode: 0o600 });
    }
    const made = path.join(folder, `${at}.gz`);
    await writeFile(`${made}.tmp`, await pack(data), { mode: 0o600 });
    await rename(`${made}.tmp`, made);
    await this.#thin(folder, now);
  }

  async #thin(folder, now) {
    const old = outdated(await this.#times(folder), now);
    await Promise.all(old.map((at) => rm(path.join(folder, `${at}.gz`), { force: true })));
  }

  /** When there are versions of `file` from, newest first. */
  versions(file) {
    return this.#next(() => this.#times(this.#folderOf(file)));
  }

  /** The text `file` had `at` that time, as it was on disk. */
  async text(file, at) {
    const data = await readFile(path.join(this.#folderOf(file), `${Number(at)}.gz`));
    return (await unpack(data)).toString("utf8");
  }

  /** The folders there are, each with the file it's for. */
  async #all() {
    const names = await readdir(this.dir).catch(() => []);
    const folders = await Promise.all(
      names.map(async (name) => {
        const folder = path.join(this.dir, name);
        const about = await readFile(path.join(folder, "about.json"), "utf8").catch(() => "{}");
        try {
          return { folder, file: JSON.parse(about).file };
        } catch {
          return { folder, file: null };
        }
      }),
    );
    return folders.filter(({ file }) => typeof file === "string");
  }

  /** `from`, a file or a folder, is `to` now. */
  moved(from, to) {
    return this.#next(async () => {
      for (const { folder, file } of await this.#all()) {
        if (file !== from && !file.startsWith(from + path.sep)) continue;
        const now = to + file.slice(from.length);
        const target = this.#folderOf(now);
        await mkdir(target, { recursive: true, mode: 0o700 });
        // Another file may have had that name before; its versions stay there too.
        for (const at of await this.#times(folder)) {
          await rename(path.join(folder, `${at}.gz`), path.join(target, `${at}.gz`));
        }
        await writeFile(path.join(target, "about.json"), JSON.stringify({ file: now }), {
          mode: 0o600,
        });
        await rm(path.join(folder, "about.json"), { force: true });
        await rmdir(folder).catch(() => {});
        this.last.delete(file);
      }
    });
  }

  /** Lets go of everything. */
  clear() {
    this.last.clear();
    return this.#next(() => rm(this.dir, { recursive: true, force: true }));
  }

  /** Lets go of what's too old, and of the oldest if it's too much altogether. */
  prune(now = Date.now(), most = MAX_ALL) {
    return this.#next(async () => {
      const versions = [];
      for (const { folder } of await this.#all()) {
        await this.#thin(folder, now);
        for (const at of await this.#times(folder)) {
          const { size } = await stat(path.join(folder, `${at}.gz`));
          versions.push({ folder, at, size });
        }
      }
      versions.sort((a, b) => b.at - a.at);
      let total = 0;
      for (const { folder, at, size } of versions) {
        total += size;
        if (total > most) await rm(path.join(folder, `${at}.gz`), { force: true });
      }
      for (const { folder } of await this.#all()) {
        if (!(await this.#times(folder)).length) await rm(folder, { recursive: true, force: true });
      }
    });
  }
}
