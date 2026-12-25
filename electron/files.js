// Reading and saving text, and making, renaming and copying a project's files.
// Only saving replaces a file that's already there: otherwise a name that's
// taken is an error saying so.

import { randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";

const taken = (file) => new Error(`There's already something called ${path.basename(file)} there.`);

/**
 * The text of `file`. One in another encoding is an error: its characters would
 * be replaced by "\ufffd", and saved like that.
 */
export async function readText(file) {
  await saving.get(file)?.catch(() => {}); // so it's not what's just being replaced
  const data = await fs.readFile(file);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw new Error(`${path.basename(file)} isn't UTF-8 text, so Galley can't edit it.`);
  }
}

// Saves of one file wait for each other, so the last one is what stays.
const saving = new Map();

/**
 * Saves `text` as `file`, which has either its old text or all of the new at any time.
 * `before()` and `after()` are done right before and after that, in the same turn. If
 * they fail, that's no reason not to save.
 */
export async function writeText(file, text, { before, after } = {}) {
  const save = async () => {
    await before?.().catch(() => {});
    await replaceText(file, text);
    await after?.().catch(() => {});
  };
  const mine = (saving.get(file) ?? Promise.resolve()).catch(() => {}).then(save);
  saving.set(file, mine);
  try {
    await mine;
  } finally {
    if (saving.get(file) === mine) saving.delete(file);
  }
}

async function replaceText(file, text) {
  const target = await fs.realpath(file).catch(() => file); // what a link leads to
  const old = await fs.stat(target).catch(() => null);
  // A new file would be this user's, and only one of the names for it.
  const isOurs = old && old.nlink === 1 && (!process.getuid || old.uid === process.getuid());
  if (!isOurs) return fs.writeFile(target, text);
  await fs.access(target, constants.W_OK);

  const name = `.${path.basename(target)}.${randomBytes(4).toString("hex")}.tmp`;
  const made = path.join(path.dirname(target), name);
  try {
    const handle = await fs.open(made, "wx", old.mode);
    try {
      await handle.writeFile(text);
      await handle.chmod(old.mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(made, target);
  } catch (e) {
    await fs.rm(made, { force: true }).catch(() => {});
    // The folder may not take new files, or another program may hold on to this
    // one. With a full disk, though, writing over it would lose what's there.
    if (!["EACCES", "EPERM", "EBUSY", "EROFS", "ENAMETOOLONG"].includes(e.code)) throw e;
    await fs.writeFile(target, text);
  }
}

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
