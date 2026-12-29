// Which document a file is part of. A project can have several, say one for each book
// in a series. A chapter shows in the one that includes it, where the rules are that it's
// set by, and not on its own. Paths are relative to the project, with "/" between folders.

import { resolvePath, stringsIn, writePath } from "./references.js";
import { typstLanguage } from "./typst-language.js";

/** The files that `text`, of `file`, takes in, each with how: "include" or "import". */
function partsIn(text, file) {
  const parts = new Map();
  for (const { written, call } of stringsIn(text)) {
    if ((call !== "include" && call !== "import") || written.startsWith("@")) continue;
    const path = resolvePath(written, file);
    if (path && parts.get(path) !== "include") parts.set(path, call);
  }
  return parts;
}

/**
 * The documents `file` is part of, the nearest first: the files that include it, or
 * include one that does, and that nothing includes in turn. Imports count where there's
 * no include, as for a file of styles. `texts` are the project's Typst files, by path.
 */
export function documentsWith(file, texts) {
  const known = new Map();
  const partsOf = (path) => {
    if (!known.has(path)) known.set(path, partsIn(texts.get(path), path));
    return known.get(path);
  };
  const above = (path) => {
    const name = path.split("/").at(-1);
    // Reading them all closely would take long in a project with many.
    const others = [...texts.keys()].filter((it) => it !== path && texts.get(it).includes(name));
    const by = (how) => others.filter((it) => partsOf(it).get(path) === how);
    const including = by("include");
    return including.length ? including : by("import");
  };

  const documents = [];
  const seen = new Set([file]);
  for (const path of seen) {
    const over = above(path);
    if (!over.length && path !== file) documents.push(path);
    for (const it of over) seen.add(it);
  }
  const steps = (document) => writePath(document, file).split("/").length;
  return documents.sort((a, b) => steps(a) - steps(b));
}

/** Whether `text` includes a file by a name that's put together, so only Typst knows which. */
export function includesUnknown(text) {
  const places = [...text.matchAll(/\binclude\b(?!\s*"[^"\\\n]*"(?!\s*\+))/g)];
  if (!places.length) return false;
  const tree = typstLanguage.parser.parse(text);
  return places.some(({ index }) => tree.resolveInner(index, 1).name === "keyword");
}
