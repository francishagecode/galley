// Making, renaming and copying a project's files. Nothing here replaces a file
// that's already there: a name that's taken is an error saying so.

import { constants, promises as fs } from "node:fs";
import path from "node:path";

const taken = (file) => new Error(`There's already something called ${path.basename(file)} there.`);

/** Throws if `file` has a name that some system the project may be opened on can't have. */
function checkName(file) {
  const name = path.basename(file);
  // eslint-disable-next-line no-control-regex
  if (/[<>:"|?*\\\x00-\x1f]/.test(name) || /[. ]$/.test(name) || name === "") {
    throw new Error(`"${name}" can't be the name of a file.`);
  }
}

/** Writes a new file, making the folders it's in. */
export async function createFile(file, content = "") {
  checkName(file);
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(file, content, { flag: "wx" });
  } catch (e) {
    throw e.code === "EEXIST" ? taken(file) : e;
  }
}

/** Renames or moves a file or folder. */
export async function renamePath(from, to) {
  checkName(to);
  if (from === to) return;
  const [source, target] = await Promise.all([fs.stat(from), fs.stat(to).catch(() => null)]);
  // Where names ignore case, "intro.typ" is there already when renaming it "Intro.typ".
  const itself = target && target.ino === source.ino && target.dev === source.dev;
  if (target && !(itself && from.toLowerCase() === to.toLowerCase())) throw taken(to);
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.rename(from, to);
}

/** Copies `file` next to itself as "name copy.typ" ("name copy 2.typ", …); resolves to the copy. */
export async function duplicateFile(file) {
  const ext = path.extname(file);
  const base = path.basename(file, ext).replace(/ copy( \d+)?$/, "");
  for (let i = 1; ; i++) {
    const copy = path.join(path.dirname(file), `${base} copy${i > 1 ? ` ${i}` : ""}${ext}`);
    try {
      await fs.copyFile(file, copy, constants.COPYFILE_EXCL);
      return copy;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
}
