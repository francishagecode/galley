// Names for projects that were started without one: read out of what's in them.
import { proseOf } from "./stats.js";

const LONGEST = 48;

/**
 * What to call a document: its first heading, or the words it begins with. Empty
 * while there's nothing to go by.
 */
export function nameFrom(source) {
  const heading = /^=+[ \t]+(.*\S)/m.exec(source)?.[1];
  const plain = (text) =>
    proseOf(text)
      .replace(/^\s*(?:=+|[-+/]|\d+\.)(?=\s|$)/gm, " ")
      .replace(/\\(.)/g, "$1")
      .replace(/[*_[\]]/g, "");
  const line = (text) =>
    plain(text)
      .split("\n")
      .map((each) => each.replace(/\s+/g, " ").trim())
      .find((each) => /[\p{L}\p{N}]/u.test(each)) ?? "";
  const name = (heading && line(heading)) || line(source);
  if (name.length <= LONGEST) return name.replace(/[.,:;]+$/, "");
  const cut = name.slice(0, LONGEST + 1);
  return cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : LONGEST).trim();
}
