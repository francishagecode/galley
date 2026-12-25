// The user's own templates: a copy of a project each, to start others from. They're
// kept with the app's data, each in a folder with its `files`, a picture of its first
// page and what it's called.

import { randomBytes } from "node:crypto";
import { copyFile, cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises"; // prettier-ignore
import path from "node:path";

// What belongs to that one project, or isn't written by anyone.
const LEFT_OUT = new Set([".git", ".DS_Store", "Thumbs.db", "node_modules"]);
const MOST = 200_000_000;
const ID = /^[0-9a-f]{12}$/;

const readJson = (file) =>
  readFile(file, "utf8").then(
    (text) => JSON.parse(text),
    () => null,
  );

/** The files of `folder` that a template has, and how much they are. */
async function measure(folder, most) {
  let total = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (LEFT_OUT.has(entry.name) || entry.isSymbolicLink()) continue;
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) total += await measure(file, most - total);
    else if (entry.isFile()) total += (await stat(file)).size;
    if (total > most) throw new Error("The project is too large for a template.");
  }
  return total;
}

export class OwnTemplates {
  constructor(dir) {
    this.dir = dir;
  }

  /** All of them, by name: `{ id, name, picture }`, with the picture as a data URL. */
  async list() {
    const ids = (await readdir(this.dir).catch(() => [])).filter((id) => ID.test(id));
    const all = await Promise.all(
      ids.map(async (id) => {
        const about = await readJson(path.join(this.dir, id, "about.json"));
        if (typeof about?.name !== "string") return null;
        const picture = await readFile(path.join(this.dir, id, "picture.png")).catch(() => null);
        return {
          ...{ id, name: about.name },
          picture: picture && `data:image/png;base64,${picture.toString("base64")}`,
        };
      }),
    );
    return all.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Makes a template called `name` of the project in `root`, in place of the one with
   * that name. `entry` is its main file, and `picture` a PNG, if there's one.
   */
  async add({ root, name, entry, picture = null }) {
    name = String(name ?? "").trim();
    if (!name) throw new Error("Give it a name.");
    const main = entry ? path.relative(root, entry) : null;
    root = await realpath(root); // or it would only be a link to the project
    await measure(root, MOST);
    const before = (await this.list()).filter((it) => it.name === name);
    const id = randomBytes(6).toString("hex");
    const made = path.join(this.dir, `${id}.tmp`);
    try {
      await mkdir(made, { recursive: true });
      const filter = async (source) =>
        source === root ||
        (!LEFT_OUT.has(path.basename(source)) && !(await lstat(source)).isSymbolicLink());
      await cp(root, path.join(made, "files"), { recursive: true, filter });
      if (picture) await copyFile(picture, path.join(made, "picture.png")).catch(() => {});
      const about = { name, entry: main };
      await writeFile(path.join(made, "about.json"), JSON.stringify(about));
      await rename(made, path.join(this.dir, id));
    } catch (e) {
      await rm(made, { recursive: true, force: true });
      throw e;
    }
    for (const it of before) await this.remove(it.id);
  }

  /** Where the files of one are, and its main file, relative to that. */
  async get(id) {
    const about = ID.test(id) && (await readJson(path.join(this.dir, id, "about.json")));
    if (!about) throw new Error("That template isn't there any more.");
    return { folder: path.join(this.dir, id, "files"), entrypoint: about.entry };
  }

  async remove(id) {
    if (ID.test(id)) await rm(path.join(this.dir, id), { recursive: true, force: true });
  }
}
