// How a project keeps its media in Git. The choice lives in the project itself,
// as a marked block in .gitattributes or .gitignore, so it travels with the
// repository and works the same in any other Git program:
//
//   "git"    in the repository, like the text
//   "lfs"    in Git LFS: the repository holds small pointers to them
//   "local"  kept out of Git, on this computer only
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const MEDIA_MODES = ["git", "lfs", "local"];

const IMAGES = ["png", "jpg", "jpeg", "gif", "webp", "tif", "tiff", "bmp", "heic", "avif"];
const DOCUMENTS = ["pdf", "psd", "ai", "eps", "indd", "afphoto", "afdesign", "kra", "xcf"];
const RECORDINGS = ["mp4", "mov", "webm", "mp3", "wav", "flac"];
const FONTS = ["ttf", "otf", "ttc", "woff", "woff2"];

// SVG is text, usually small, and worth comparing line by line, so it stays in
// the repository when the rest goes to LFS.
const LFS_TYPES = [...IMAGES, ...DOCUMENTS, ...RECORDINGS, ...FONTS];
const LOCAL_TYPES = [...IMAGES, "svg", ...DOCUMENTS, ...RECORDINGS];
const MEDIA = new Set([...LFS_TYPES, "svg"]);

const extension = (file) => path.extname(file).slice(1).toLowerCase();

export const isMedia = (file) => MEDIA.has(extension(file));

const START = "# Media, set by Galley (Git > Repository settings)";
const END = "# End of media";
const LFS = "filter=lfs diff=lfs merge=lfs -text";

// Git's patterns are case-sensitive, and cameras like .JPG.
const bothCases = (types) => types.flatMap((type) => [`*.${type}`, `*.${type.toUpperCase()}`]);

const readText = (file) =>
  readFile(file, "utf8").catch((e) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });

/** `text` split into what's outside the marked block and the block's own lines. */
export function splitBlock(text) {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
  const from = lines.indexOf(START);
  const to = from < 0 ? -1 : lines.indexOf(END, from);
  if (to < 0) return { rest: text ?? "", block: null };
  const before = lines.slice(0, from).join("\n").trimEnd();
  const after = lines.slice(to + 1).join("\n");
  const rest = before && after.trim() ? `${before}\n${after}` : before ? `${before}\n` : after;
  return { rest: rest.trim() ? rest : "", block: lines.slice(from + 1, to) };
}

function joinBlock(rest, block) {
  if (!block) return rest;
  const before = rest.trimEnd();
  return `${before ? `${before}\n\n` : ""}${START}\n${block.join("\n")}\n${END}\n`;
}

/** Writes `text`, or removes the file when nothing's left; whether it changed. */
async function put(file, text, was) {
  if (text === (was ?? "")) return false;
  if (text) await writeFile(file, text);
  else await rm(file, { force: true });
  return true;
}

/** Types sent to LFS besides the usual ones, from the block's lines. */
function extraTypes(block) {
  const usual = new Set(bothCases(LFS_TYPES));
  return (block ?? [])
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((pattern) => pattern?.startsWith("*.") && !usual.has(pattern))
    .map((pattern) => pattern.slice(2).toLowerCase());
}

/** The mode written in the project's files, or null when there's no block. */
export async function writtenMode(root) {
  const attributes = splitBlock(await readText(path.join(root, ".gitattributes")));
  if (attributes.block) return "lfs";
  const ignored = splitBlock(await readText(path.join(root, ".gitignore")));
  return ignored.block ? "local" : null;
}

/**
 * Writes `mode` into the project's files. `alsoLfs` are files whose types go to
 * LFS as well. Resolves to the files that changed, relative to `root`.
 */
export async function writeMode(root, mode, alsoLfs = []) {
  const attributesFile = path.join(root, ".gitattributes");
  const ignoreFile = path.join(root, ".gitignore");
  const attributesText = await readText(attributesFile);
  const ignoreText = await readText(ignoreFile);
  const attributes = splitBlock(attributesText);

  let { rest } = attributes;
  let block = null;
  if (mode === "lfs") {
    const extra = [...extraTypes(attributes.block), ...alsoLfs.map(extension)];
    const types = [...new Set([...LFS_TYPES, ...extra.filter((type) => /^[\w-]+$/.test(type))])];
    block = bothCases(types).map((pattern) => `${pattern} ${LFS}`);
  } else {
    // Rules `git lfs track` wrote for media would still send it there.
    rest = rest
      .split("\n")
      .filter((line) => {
        const [pattern, ...attrs] = line.trim().split(/\s+/);
        return !(attrs.includes("filter=lfs") && pattern.startsWith("*.") && isMedia(pattern));
      })
      .join("\n");
    if (!rest.trim()) rest = "";
  }

  const changed = [];
  if (await put(attributesFile, joinBlock(rest, block), attributesText)) {
    changed.push(".gitattributes");
  }
  const ignored = mode === "local" ? bothCases(LOCAL_TYPES) : null;
  if (await put(ignoreFile, joinBlock(splitBlock(ignoreText).rest, ignored), ignoreText)) {
    changed.push(".gitignore");
  }
  return changed;
}

/** Whether `file` holds an LFS pointer instead of the media it stands for. */
export async function isPointer(file, size) {
  if (size > 1024) return false;
  const text = await readFile(file, "latin1").catch(() => "");
  return text.startsWith("version https://git-lfs.github.com/spec/");
}
