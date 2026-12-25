// Keeping the paths written in a project's files right when files move:
// `#include "chapters/one.typ"`, `image("../img/a.png")` and the like. Paths
// here are relative to the project, with "/" between folders.

const folderOf = (file) => file.split("/").slice(0, -1);

/** The project file `written` names in `file`, or null when it leaves the project. */
export function resolvePath(written, file) {
  const parts = written.startsWith("/") ? [] : folderOf(file);
  for (const part of written.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.join("/");
}

/** How `file` names `target`: from the project's top if `absolute`, else from its own folder. */
export function writePath(target, file, absolute = false) {
  if (absolute) return `/${target}`;
  const from = folderOf(file);
  const to = target.split("/");
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
  return [...from.slice(same).map(() => ".."), ...to.slice(same)].join("/");
}

/** Where `file` is once `from` (a file or folder) is at `to`. */
export function movedPath(file, from, to) {
  if (file === from) return to;
  return file.startsWith(`${from}/`) ? to + file.slice(from.length) : file;
}

/**
 * The edits (`{ from, to, insert, expect }`) that keep `text`, of the project file
 * `file`, naming the same files after `from` was moved to `to`. `files` are all
 * of the project's files before the move: text in quotes that isn't one of
 * them is no path, and stays.
 */
export function updateReferences(text, file, { from, to, files }) {
  const known = files instanceof Set ? files : new Set(files);
  const now = movedPath(file, from, to);
  const edits = [];
  for (const match of text.matchAll(/"((?:[^"\\\n]|\\.)+)"/g)) {
    const written = match[1];
    if (written.includes("\\")) continue; // Typst paths have none, on any system
    const target = resolvePath(written, file);
    if (!target || !known.has(target)) continue;
    const moved = movedPath(target, from, to);
    if (moved === target && resolvePath(written, now) === target) continue;
    const insert = writePath(moved, now, written.startsWith("/"));
    if (insert !== written) {
      const start = match.index + 1;
      edits.push({ from: start, to: start + written.length, insert, expect: written });
    }
  }
  return edits;
}
