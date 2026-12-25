// A project's images: adding them to it, whether they come from elsewhere on
// the device or from the clipboard.
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// What Typst can show as an image, and so what the resources panel lists.
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".pdf"]);
export const isImage = (file) => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase());

export const isInside = (file, dir) => {
  const rel = path.relative(dir, path.resolve(file));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** The folder for new images: `folder` under the project. */
function assetFolder(root, folder) {
  const dir = path.resolve(root, folder || "images");
  if (dir !== path.resolve(root) && !isInside(dir, root)) {
    throw new Error("Images go in a folder of the project.");
  }
  return dir;
}

/**
 * A path in `dir` for a file named `name`: that name if it's free, or already
 * holds exactly `data`; otherwise `name-2.png`, `name-3.png`, ….
 */
async function freePath(dir, name, data) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  for (let i = 1; ; i++) {
    const candidate = path.join(dir, i === 1 ? name : `${base}-${i}${ext}`);
    const existing = await readFile(candidate).catch((e) => (e.code === "ENOENT" ? null : e));
    if (existing === null) return { path: candidate, exists: false };
    if (Buffer.isBuffer(existing) && data && existing.equals(data)) {
      return { path: candidate, exists: true };
    }
  }
}

/**
 * Copies image files into the project's `folder` (images already in the
 * project stay where they are). Resolves to where each one is now.
 */
export async function importAssets(root, folder, files) {
  const dir = assetFolder(root, folder);
  const out = [];
  for (const file of files ?? []) {
    if (!isImage(file)) continue;
    if (isInside(file, root)) {
      out.push(path.resolve(file));
      continue;
    }
    const data = await readFile(file);
    await mkdir(dir, { recursive: true });
    const dest = await freePath(dir, path.basename(file), data);
    if (!dest.exists) await copyFile(file, dest.path, constants.COPYFILE_EXCL);
    out.push(dest.path);
  }
  return out;
}

/** Saves image bytes (a pasted screenshot, say) as `folder/name`; resolves to its path. */
export async function writeAsset(root, folder, name, data) {
  const dir = assetFolder(root, folder);
  name = path.basename(String(name ?? ""));
  if (!isImage(name)) throw new Error("That isn't an image Typst can show.");
  const bytes = Buffer.from(data);
  await mkdir(dir, { recursive: true });
  const dest = await freePath(dir, name, bytes);
  if (!dest.exists) await writeFile(dest.path, bytes, { flag: "wx" });
  return dest.path;
}
