// Keeping the paths written in a project's files right when files move:
// `#include "chapters/one.typ"`, `image("../img/a.png")` and the like. Paths
// here are relative to the project, with "/" between folders.

import { typstLanguage } from "./typst-language.js";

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

// What reads the files it's given the paths of. With a name, only that argument is one.
const READS = new Set(
  "include import image read csv json toml yaml cbor xml plugin bibliography attach embed".split(
    " ",
  ),
);
const NAMED_READS = { raw: ["theme", "syntaxes"], bibliography: ["style"] };

/** What `text` calls around `at`: `image` for the place in `image(("a.png"|`, or null. */
function callAround(text, at) {
  const least = Math.max(0, at - 2000);
  let depth = 0;
  for (let i = at - 1; i >= least; i--) {
    const ch = text[i];
    if (ch === '"') {
      do i--;
      while (i > least && (text[i] !== '"' || text[i - 1] === "\\"));
    } else if (")]}".includes(ch)) depth++;
    else if ("([{".includes(ch) && depth) depth--;
    else if ("[{".includes(ch)) return null;
    else if (ch === "(") {
      const name = /[\p{L}_][\p{L}\p{N}_-]*$/u.exec(text.slice(Math.max(0, i - 80), i));
      if (name) return name[0]; // or it's an array, in what's called
    }
  }
  return null;
}

/**
 * The strings in the code of `text`, not in its prose, comments or raw text: `{ from,
 * to, written, call, name, isPath }`. `call` is the function that gets it (or `include`
 * and `import`), `name` the argument's, and `isPath` whether that's read as a path.
 */
export function stringsIn(text) {
  const found = [];
  typstLanguage.parser.parse(text).iterate({
    enter(node) {
      if (node.name !== "string") return;
      const [from, to] = [node.from + 1, node.to - 1];
      const written = text.slice(from, to);
      if (to <= from || text[node.to - 1] !== '"' || /[\\\n]/.test(written)) return;
      const before = text.slice(Math.max(0, node.from - 80), node.from);
      const call =
        /\b(include|import)\s+$/.exec(before)?.[1] ?? callAround(text, node.from) ?? null;
      const name = /([\p{L}_][\p{L}\p{N}_-]*)\s*:\s*$/u.exec(before)?.[1] ?? null;
      const isPath = name ? Boolean(NAMED_READS[call]?.includes(name)) : READS.has(call);
      found.push({ from, to, written, call, name, isPath });
    },
  });
  return found;
}

/**
 * The edits (`{ from, to, insert, expect }`) that keep `text`, of the project file
 * `file`, naming the same files after `from` was moved to `to`. `files` are all
 * of the project's files before the move: a string that isn't one of them is no
 * path, and stays.
 */
export function updateReferences(text, file, { from, to, files }) {
  const now = movedPath(file, from, to);
  // Nothing in it is about what moves.
  if (now === file && !text.includes(from.split("/").at(-1))) return [];
  const known = files instanceof Set ? files : new Set(files);
  const edits = [];
  for (const { from: start, written, isPath } of stringsIn(text)) {
    const target = resolvePath(written, file);
    if (!target || !known.has(target)) continue;
    const moved = movedPath(target, from, to);
    // What another function gets is read from where that function is, and it stays.
    if (moved === target && (!isPath || resolvePath(written, now) === target)) continue;
    const insert = writePath(moved, now, written.startsWith("/"));
    if (insert !== written) {
      edits.push({ from: start, to: start + written.length, insert, expect: written });
    }
  }
  return edits;
}

/**
 * The paths in `text`, of `file`, that `updateReferences` can't see to when it goes to
 * another folder: those put together from pieces, and those that go to other functions.
 */
export function loosePaths(text, file, files) {
  const known = new Set(files);
  const loose = stringsIn(text).filter(({ from, to, written, isPath }) => {
    if (written.startsWith("/") || written.startsWith("@")) return false;
    if (!isPath) return known.has(resolvePath(written, file));
    return /^"\s*\+/.test(text.slice(to, to + 10)) || /\+\s*"$/.test(text.slice(from - 10, from));
  });
  return [...new Set(loose.map(({ written }) => written))];
}
