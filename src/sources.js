/**
 * Adding a source to a project's bibliography from its DOI. doi.org knows it as
 * BibTeX, but not quite as Typst reads it, nor as anyone would like to have it
 * in their file, so it's read and written anew. (Tested in tests/sources.test.js.)
 */

import { slug } from "./refer.js";
import { resolvePath, stringsIn } from "./references.js";
import { typstLanguage } from "./typst-language.js";

// What publishers have after the DOI in the address of a paper.
const AFTER_DOI =
  /(?:\/(?:full|pdf|epdf|pdfdirect|abstract|abs|html|xml|meta|fulltext|full-text|summary|references|figures|issuetoc)|\.(?:pdf|full|abstract|html))$/i;

/** Without what ends a sentence, or closes a bracket that was opened before it. */
function withoutEnd(doi) {
  for (;;) {
    const count = (sign) => doi.split(sign).length;
    const closes = [")(", "><", "]["].some(
      ([close, open]) => doi.endsWith(close) && count(close) > count(open),
    );
    if (!closes && !/[.,;:!?'’”}]$/.test(doi)) return doi;
    doi = doi.slice(0, -1);
  }
}

const doiIn = (text) => /\b10\.\d{4,9}(?:\.\d+)*\/[^\s"]+/.exec(text)?.[0] ?? null;

function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The DOI in `text`: on its own, in an address, or an arXiv number's; null without one. */
export function findDoi(text) {
  const plain = text.trim();
  const arxiv =
    /\barxiv(?:\.org\/(?:abs|pdf|html)\/|:\s*)([\w.-]+?\/?\d{4,7}(?:\.\d{4,5})?)(?:v\d+)?\b/i;
  const number = arxiv.exec(plain)?.[1];
  if (number) return `10.48550/arXiv.${number}`;
  const address = /\bhttps?:\/\/([^\s/]+)\/([^\s"]*)/i.exec(plain);
  const [path, ...query] = (address?.[2] ?? "").split(/[?#&]/);
  // In an address it's in the path, or a part of what comes after.
  const inAddress = [path, ...query].map((part) => doiIn(decoded(part))).find(Boolean);
  if (!inAddress) {
    const doi = doiIn(plain)?.replace(/<\/?[a-z]+>.*$/i, "");
    return doi ? withoutEnd(doi) : null;
  }
  let doi = withoutEnd(inAddress);
  if (/(?:^|\.)doi\.org$/i.test(address[1])) return doi;
  while (AFTER_DOI.test(doi)) doi = doi.replace(AFTER_DOI, "");
  return doi.replace(/^(10\.1101\/[\d.]+)v\d+$/, "$1"); // a version of a preprint
}

/** Whether `text` is nothing but a DOI or an address with one. */
export function isJustDoi(text) {
  const plain = text.trim();
  if (/\s/.test(plain.replace(/^(?:doi|arxiv):\s*/i, ""))) return false;
  const doi = findDoi(plain);
  return (
    doi !== null && (/^(?:https?:|arxiv:)/i.test(plain) || plain.replace(/^doi:\s*/i, "") === doi)
  );
}

/**
 * Reads the first entry of `text` as `{ type, key, fields }`, with the fields'
 * text as it's written between its braces or quotes; null if there's none.
 */
export function readEntry(text) {
  const start = /@(\w+)\s*\{\s*([^,\s]*)\s*,/.exec(text);
  if (!start) return null;
  const fields = new Map();
  let at = start.index + start[0].length;
  for (;;) {
    const name = /^[\s,]*([\w-]+)\s*=\s*/.exec(text.slice(at));
    if (!name) break;
    at += name[0].length;
    const open = text[at];
    const from = at;
    let value;
    if (open === "{" || open === '"') {
      let depth = 0;
      for (at++; at < text.length; at++) {
        if (text[at] === "\\") at++;
        else if (depth === 0 && text[at] === (open === "{" ? "}" : '"')) break;
        else if (text[at] === "{") depth++;
        else if (text[at] === "}") depth--;
      }
      if (at >= text.length) return null; // it was cut off
      value = text.slice(from + 1, at++);
    } else {
      value = /^[^\s,}]*/.exec(text.slice(at))[0];
      at += value.length;
    }
    fields.set(name[1].toLowerCase(), value.replace(/\s+/g, " ").trim());
  }
  return { type: start[1].toLowerCase(), key: start[2], fields };
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
// What nobody cites by, or that says the same as another.
const LEFT_OUT = new Set(["copyright", "keywords", "abstract", "language"]);
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Publishers send titles as they have them for the web: `H<sub>2</sub>O &amp; more`. */
const plainText = (value) =>
  value
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/&(\w+);/g, (all, name) => NAMED[name] ?? all)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/(^|[^\\])([&%#])/g, "$1\\$2")
    // A price, rather than math: `$` next to a space, or before a number that isn't closed.
    .replace(/\\\$|\$(?=\S)((?:[^$\\]|\\.)*?\S)?\$(?!\d)|\$/g, (all) => (all === "$" ? "\\$" : all))
    .replace(/\s+/g, " ")
    .trim();

/** A key none of `taken` has: who wrote it first and when, as in `shannon1948`. */
export function sourceKey({ fields }, taken) {
  const who = fields.get("author") ?? fields.get("editor") ?? "";
  const [first] = who.split(/\s+and\s+/);
  const last = first.includes(",") ? first.split(",")[0] : first.split(" ").at(-1);
  const year = /\d{4}/.exec(fields.get("year") ?? fields.get("date") ?? "")?.[0] ?? "";
  const name = slug(last) || slug(fields.get("title") ?? "").split("-")[0] || "source";
  const key = name + year;
  if (!taken.includes(key)) return key;
  // The way they're told apart in a text: 1948a, 1948b.
  for (let n = 0; ; n++) {
    const next = `${key}${year ? "" : "-"}${n < 26 ? String.fromCharCode(97 + n) : n}`;
    if (!taken.includes(next)) return next;
  }
}

/** Writes an entry (as `readEntry` has it) with `key`, a field to a line. */
export function writeEntry({ type, fields }, key) {
  const lines = [];
  for (const [name, value] of fields) {
    const again = name === "url" && /^https?:\/\/(dx\.)?doi\.org\//i.test(value);
    if (!value || LEFT_OUT.has(name) || again) continue;
    const month = name === "month" && value.slice(0, 3).toLowerCase();
    if (month) {
      if (MONTHS.includes(month)) lines.push(`  month = ${month},`);
    } else if (name === "year") {
      // Anything else, "n.d." for one, makes the whole file unreadable to Typst.
      const year = /\d{4}/.exec(value)?.[0];
      if (year) lines.push(`  year = {${year}},`);
    } else {
      const address = name === "url" || name === "doi";
      lines.push(`  ${name} = {${address ? value : plainText(value)}},`);
    }
  }
  return `@${type}{${key},\n${lines.join("\n")}\n}\n`;
}

/** What's in the bibliography `text`: `{ key, doi }`, without what can't be read. */
export function entriesIn(text) {
  const starts = [...text.matchAll(/^\s*@\w+\s*\{/gm)].map(({ index }) => index);
  const entries = starts.map((from, i) => readEntry(text.slice(from, starts[i + 1])));
  return entries
    .filter((entry) => entry?.key)
    .map(({ key, fields }) => ({ key, doi: fields.get("doi") ?? "" }));
}

const bareDoi = (doi) =>
  doi
    .replace(/^.*?(?=10\.)/, "")
    .replace(/\\([_&%#$])/g, "$1")
    .toLowerCase();

/** The same source, however its DOI is written. */
export const sameDoi = (a, b) => bareDoi(a) === bareDoi(b);

/**
 * What the document at `main` is made of, as far as its text says: `files`, those it
 * includes and imports with it, `named`, the paths its #bibliography has, and `hasOne`,
 * whether there is such a thing. `read(path)` resolves to a file's text. Paths are
 * relative to the project.
 */
export async function documentParts(main, read) {
  const files = new Set([main]);
  const named = new Set();
  let hasOne = false;
  for (const file of files) {
    const text = await read(file).catch(() => "");
    for (const { written, call, name } of stringsIn(text)) {
      const path = written.startsWith("@") ? null : resolvePath(written, file);
      if (!path) continue;
      if ((call === "include" || call === "import") && /\.typ$/i.test(path)) files.add(path);
      else if (call === "bibliography" && !name) named.add(path);
    }
    hasOne ||= callsBibliography(text);
  }
  return { files, named, hasOne: hasOne || named.size > 0 };
}

function callsBibliography(text) {
  const calls = [...text.matchAll(/(?<!\bset\s+)\bbibliography\(/g)];
  if (!calls.length) return false;
  const tree = typstLanguage.parser.parse(text);
  const isCode = ({ index }) => !/comment|raw|string/.test(tree.resolveInner(index, 1).name);
  return calls.some(isCode);
}
