// What files were before they were saved over, so that a paragraph that was deleted
// this morning can be had back, with or without Git. Only on this computer: a folder
// for each file, with its versions by the time they were last saved. When they were put
// there is the time of their own files.

import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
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
 * Which of the versions (`{ at, kept }`, newest first: when they were saved, and when they
 * were put here) to let go of: all of the last day stay, then one an hour for a week, and
 * one a day for three months. A text may be years old when it's saved over.
 */
export function outdated(versions, now = Date.now()) {
  const taken = new Set();
  return versions.filter(({ at, kept }) => {
    const age = now - kept;
    if (age < DAY) return false;
    if (age > 90 * DAY) return true;
    const span = age < 7 * DAY ? HOUR : DAY;
    const slot = `${span}:${Math.floor(at / span)}`;
    if (taken.has(slot)) return true;
    taken.add(slot);
    return false;
  });
}

const hashOf = (text) => createHash("sha1").update(text).digest("hex");

export class FileHistory {
  constructor(dir) {
    this.dir = dir;
    this.turn = Promise.resolve();
    this.last = new Map(); // file → when a version of it was last kept
    this.own = new Map(); // file → what it was when Galley last saved it: { at, size, hash }
  }

  #folderOf(file) {
    return path.join(this.dir, hashOf(file).slice(0, 20));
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
      .filter((at) => !Number.isNaN(at))
      .sort((a, b) => b - a);
  }

  #isPausing(file, now) {
    return now - (this.last.get(file) ?? -Infinity) < PAUSE;
  }

  /**
   * Keeps what `file` has on disk, which `text` is about to go over. While it's being
   * written that's done once in a while, not for every save; but always for what
   * another program put there.
   */
  async before(file, text, now = Date.now()) {
    const about = await stat(file).catch(() => null);
    if (!about?.isFile() || !about.size || about.size > MAX_FILE) return;
    const own = this.own.get(file);
    const isOwn = own?.at === about.mtimeMs && own.size === about.size;
    if (isOwn && this.#isPausing(file, now)) return;
    const data = await readFile(file);
    if (data.equals(Buffer.from(text))) return;
    await this.#next(() => this.#add(file, Math.round(about.mtimeMs), data, now));
  }

  /** `text` is in `file` now. */
  async saved(file, text) {
    const { mtimeMs: at, size } = await stat(file);
    this.own.set(file, { at, size, hash: hashOf(text) });
  }

  /**
   * Keeps `text`, which another program wrote over in `file`. If that one also wrote it,
   * it may do so every second, and once in a while will do.
   */
  async replaced(file, text, now = Date.now()) {
    if (!text || text.length > MAX_FILE) return;
    const own = this.own.get(file);
    const isOwn = own?.hash === hashOf(text);
    if (this.#isPausing(file, now) && !isOwn) return;
    const at = isOwn ? Math.round(own.at) : now;
    await this.#next(() => this.#add(file, at, Buffer.from(text), now));
  }

  async #add(file, at, data, now) {
    const folder = this.#folderOf(file);
    const times = await this.#times(folder);
    if (times.length) {
      const newest = await readFile(path.join(folder, `${times[0]}.gz`)).then(unpack, () => null);
      if (newest?.equals(data)) return void this.last.set(file, now);
    } else {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(path.join(folder, "about.json"), JSON.stringify({ file }), { mode: 0o600 });
    }
    while (times.includes(at)) at++;
    const made = path.join(folder, `${at}.gz`);
    try {
      await writeFile(`${made}.tmp`, await pack(data), { mode: 0o600 });
      await utimes(`${made}.tmp`, now / 1000, now / 1000);
      await rename(`${made}.tmp`, made);
    } catch (e) {
      await rm(`${made}.tmp`, { force: true });
      throw e;
    }
    // Only now, so that one that couldn't be written is tried again at the next save.
    this.last.set(file, now);
    await this.#thin(folder, now);
  }

  /** The versions in `folder`, newest first: `{ at, kept, size }`. */
  async #versions(folder) {
    const about = async (at) => {
      const { mtimeMs: kept, size } = await stat(path.join(folder, `${at}.gz`));
      return { at, kept, size };
    };
    const times = await this.#times(folder);
    const all = await Promise.all(times.map((at) => about(at).catch(() => null)));
    return all.filter(Boolean);
  }

  /** Lets go of what's too old, and resolves to what's left. */
  async #thin(folder, now) {
    const versions = await this.#versions(folder);
    const old = new Set(outdated(versions, now));
    for (const { at } of old) await rm(path.join(folder, `${at}.gz`), { force: true });
    return versions.filter((it) => !old.has(it));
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
        const taken = new Set(await this.#times(target));
        for (const at of await this.#times(folder)) {
          let free = at;
          while (taken.has(free)) free++;
          taken.add(free);
          await rename(path.join(folder, `${at}.gz`), path.join(target, `${free}.gz`));
        }
        await writeFile(path.join(target, "about.json"), JSON.stringify({ file: now }), {
          mode: 0o600,
        });
        await rm(path.join(folder, "about.json"), { force: true });
        await rmdir(folder).catch(() => {});
        this.last.delete(file);
        this.own.delete(file);
      }
    });
  }

  /** Lets go of everything. */
  clear() {
    this.last.clear();
    return this.#next(() => rm(this.dir, { recursive: true, force: true }));
  }

  /**
   * Lets go of what's too old, and of the oldest if it's too much altogether. Saving
   * a file waits for its turn here, so this takes one for each folder.
   */
  async prune(now = Date.now(), most = MAX_ALL) {
    const folders = (await this.#all()).map(({ folder }) => folder);
    const all = [];
    for (const folder of folders) {
      const left = await this.#next(() => this.#thin(folder, now));
      all.push(...left.map((it) => ({ ...it, folder })));
    }
    all.sort((a, b) => b.kept - a.kept);
    let total = 0;
    for (const { folder, at, size } of all) {
      total += size;
      if (total > most) await rm(path.join(folder, `${at}.gz`), { force: true });
    }
    for (const folder of folders) {
      await this.#next(async () => {
        if (!(await this.#times(folder)).length) await rm(folder, { recursive: true, force: true });
      });
    }
  }
}
