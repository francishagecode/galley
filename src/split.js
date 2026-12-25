/**
 * Moving a section to a file of its own, which the file it was in includes. The
 * engine says what it needs of the rest (`ties` in engine/src/names.rs). (Tested
 * in tests/split.test.js.)
 */

import { slug } from "./refer.js";
import { resolvePath, updateReferences } from "./references.js";

const INCLUDED = /#include\s+"([^"\\\n]+)"/g;

/**
 * A path for the section called `title` of `file`, that no file in `files` has:
 * in the folder the last file it includes is in, or beside it.
 */
export function pathForSection(title, text, file, files) {
  const taken = new Set(files.map((path) => path.toLowerCase()));
  const included = [...text.matchAll(INCLUDED)]
    .map(([, written]) => resolvePath(written, file))
    .filter((path) => files.includes(path));
  const folder = (included.at(-1) ?? file).split("/").slice(0, -1);
  const name = slug(title) || "section";
  for (let n = 1; ; n++) {
    const path = [...folder, `${name}${n > 1 ? `-${n}` : ""}.typ`].join("/");
    if (!taken.has(path.toLowerCase())) return path;
  }
}

/** The text of `to`, the new file for `section` out of `file`, with the `imports` it needs. */
export function sectionFile({ section, imports, file, to, files }) {
  const text = `${imports.length ? `${imports.join("\n")}\n\n` : ""}${section}\n`;
  const edits = updateReferences(text, file, { from: file, to, files });
  return edits.reduceRight(
    (done, edit) => done.slice(0, edit.from) + edit.insert + done.slice(edit.to),
    text,
  );
}

/**
 * What wouldn't be the same afterwards, for people to read; "" if nothing. `paths` are
 * those that can't be changed to fit (see `loosePaths`).
 */
export function whatBreaks({ uses, gives, rules, paths = [] }, name) {
  const list = (names) =>
    new Intl.ListFormat("en").format(names.slice(0, 5).map((it) => `“${it}”`)) +
    (names.length > 5 ? " and more" : "");
  const broken = [];
  if (uses.length) {
    broken.push(
      `It uses ${list(uses)}, which ${name} defines. An included file can't see that: move it to another file first, and import it from there.`,
    );
  }
  if (gives.length)
    broken.push(`${list(gives)}, defined in it, wouldn't be there for what follows.`);
  if (rules) broken.push("Its set and show rules would no longer apply to what follows.");
  if (paths.length) {
    broken.push(
      `From another folder, ${list(paths)} may not be found. Its other paths are changed.`,
    );
  }
  return broken.join("\n\n");
}
