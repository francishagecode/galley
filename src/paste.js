// Pasting what was copied with its formatting (from a web page, a word processor
// or a spreadsheet) as Typst. It works on what the clipboard has as HTML, parsed.

const HEADING = /^H[1-6]$/;
const SKIPPED = new Set(["STYLE", "SCRIPT", "TITLE", "META", "LINK", "TEMPLATE", "BUTTON", "SVG"]);
const BLOCKS = new Set([
  ...["P", "DIV", "UL", "OL", "LI", "TABLE", "BLOCKQUOTE", "PRE", "HR", "SECTION", "ARTICLE"],
  ...["MAIN", "HEADER", "FOOTER", "FIGURE", "FIGCAPTION", "ASIDE", "NAV", "BODY", "DL", "DT", "DD"],
  ...["H1", "H2", "H3", "H4", "H5", "H6"],
]);

const tagOf = (node) => (node.nodeType === 1 ? node.tagName.toUpperCase() : "");
const isText = (node) => node.nodeType === 3;
const children = (node) => [...node.childNodes].filter((it) => !SKIPPED.has(tagOf(it)));
const quoted = (text) => `"${text.replace(/[\\"]/g, "\\$&")}"`;

/** `text` so that Typst's markup shows it as it is. */
export function escapeMarkup(text) {
  // A bracket is only in the way without its other half.
  const lone = new Set();
  const open = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "[") open.push(i);
    else if (text[i] === "]" && !open.length) lone.add(i);
    else if (text[i] === "]") open.pop();
  }
  for (const i of open) lone.add(i);
  const wordy = (ch) => /[\p{L}\p{N}]/u.test(ch ?? "");
  return text.replace(/[\\#$`~[\]*_@<]|(?<!:)\/\//g, (match, at) => {
    const [before, after] = [text[at - 1], text[at + match.length]];
    if ("[]".includes(match) && !lone.has(at)) return match;
    if ("*_".includes(match) && wordy(before) && wordy(after)) return match;
    if (match === "<" && !wordy(after)) return match;
    if (match === "@" && !wordy(after)) return match;
    return `\\${match}`;
  });
}

// Stands after a call until what follows it is known.
const CALL_END = "\ue002";

/** `typst`, a call in the text, which `settle` keeps from taking in what's after it. */
export const call = (typst) => typst + CALL_END;

/** Ends the calls in `text` that would go on otherwise: `#emph[a];(b)`. */
export const settle = (text) =>
  text.replace(/\ue002(?=[([]|\.\p{L})/gu, ";").replaceAll(CALL_END, "");

/** Whether `text` can be bold as `*text*`, which begins or ends a comment beside a "/". */
export const canBeStarred = (text) => !/^[/*]|[/*]$/.test(text);

const CODE_BLOCK = /(?<!`)(`{3,})[^]*?\1/g;

/** `text`, Typst, with `change` done to what's between its blocks of code. */
export function aroundCode(text, change) {
  let out = "";
  let from = 0;
  for (const block of text.matchAll(CODE_BLOCK)) {
    out += change(text.slice(from, block.index)) + block[0];
    from = block.index + block[0].length;
  }
  return out + change(text.slice(from));
}

/** What `mark` of the style an element has: Google Docs has no other bold or italics. */
function styled(node, mark) {
  const style = node.getAttribute?.("style") ?? "";
  if (mark === "bold") return /font-weight:\s*(?:bold|[6-9]00)/i.exec(style) !== null;
  if (mark === "italic") return /font-style:\s*italic/i.test(style);
  return false;
}
const unstyled = (node, mark) =>
  mark === "bold" && /font-weight:\s*(?:normal|[1-4]00)/i.test(node.getAttribute?.("style") ?? "");

/** `inner` between two `mark`s, or in `#name[…]` where those would be part of a word. */
function wrap(inner, mark, name) {
  const [, before, text, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
  if (!text) return inner;
  return { before, text, after, mark, name };
}

/** Puts pieces (strings, and what `wrap` gave) together. */
function join(pieces) {
  let out = "";
  pieces.forEach((piece, i) => {
    if (typeof piece === "string") return void (out += piece);
    const { before, text, after, mark, name } = piece;
    const next = pieces[i + 1];
    const following =
      after || (typeof next === "string" ? next : (next?.before ?? "") + (next?.text ?? ""));
    const touches = /[\p{L}\p{N}/]$/u.test(out + before) || /^[\p{L}\p{N}/]/u.test(following);
    const marked = mark && !touches && !text.includes("\n\n") && canBeStarred(text);
    out += before + (marked ? `${mark}${text}${mark}` : call(`#${name}[${text}]`)) + after;
  });
  return out;
}

function inline(nodes, marks = {}) {
  return join(
    nodes.map((node) => {
      if (isText(node)) return escapeMarkup(node.textContent.replace(/[ \t\r\n]+/g, " "));
      const tag = tagOf(node);
      if (!tag) return "";
      if (tag === "BR") return " \\\n";
      if (tag === "IMG") return "";
      if (tag === "CODE" || tag === "KBD" || tag === "SAMP" || tag === "TT") {
        const code = node.textContent;
        if (!code.trim()) return code;
        return /`|\n/.test(code) ? call(`#raw(${quoted(code)})`) : `\`${code}\``;
      }
      const bold = !unstyled(node, "bold") && (/^(?:B|STRONG)$/.test(tag) || styled(node, "bold"));
      const italic = /^(?:I|EM|CITE|DFN)$/.test(tag) || styled(node, "italic");
      const inner = inline(children(node), {
        bold: marks.bold || bold,
        italic: marks.italic || italic,
      });
      if (!inner.trim()) return inner;
      if (tag === "A") {
        const href = node.getAttribute("href") ?? "";
        if (!/^(?:https?|mailto):/i.test(href)) return inner;
        const plain = node.textContent.trim();
        if (plain === href) return href;
        return call(`#link(${quoted(href)})[${inner.trim()}]`);
      }
      if (tag === "SUP") return call(`#super[${inner.trim()}]`);
      if (tag === "SUB") return call(`#sub[${inner.trim()}]`);
      if (tag === "U" || tag === "INS") return wrap(inner, null, "underline");
      if (tag === "S" || tag === "DEL" || tag === "STRIKE") return wrap(inner, null, "strike");
      let out = inner;
      if (italic && !marks.italic) out = wrap(out, "_", "emph");
      if (bold && !marks.bold)
        out = wrap(typeof out === "string" ? out : join([out]), "*", "strong");
      return out;
    }),
  );
}

/** At the start of a line, some characters make a heading or a list. */
const startOfLine = (text) =>
  text.replace(/^(?:=+|[-+/]|\d+\.)(?=\s)/gm, (mark) => {
    const last = mark.length - 1;
    return `${mark.slice(0, last)}\\${mark[last]}`;
  });

const paragraph = (nodes) =>
  startOfLine(
    inline(nodes)
      .replace(/ *(\\\n) */g, " $1")
      .replace(/^(?:\s|\\\n)+|(?:\s|\\\n)+$/g, "")
      .replace(/ {2,}/g, " "),
  );

const indent = (text, by) => text.replace(/\n(?=[^\n])/g, `\n${" ".repeat(by)}`);

function list(node) {
  const mark = tagOf(node) === "OL" ? "+" : "-";
  const items = [];
  for (const child of children(node)) {
    // Google Docs has nested lists beside the items rather than in them.
    if (/^[OU]L$/.test(tagOf(child)) && items.length) {
      items[items.length - 1] += `\n  ${indent(list(child), 2)}`;
    } else if (tagOf(child) === "LI") {
      const [first = "", ...rest] = blocks(children(child));
      const more = rest.map((it) => (/^[-+] /.test(it) ? `\n  ` : `\n\n  `) + indent(it, 2));
      items.push(`${mark} ${indent(first, 2)}${more.join("")}`);
    }
  }
  return items.join("\n");
}

function table(node) {
  const rows = [];
  const collect = (from) => {
    for (const child of children(from)) {
      if (tagOf(child) === "TR") rows.push(child);
      else if (/^T(?:HEAD|BODY|FOOT)$/.test(tagOf(child))) collect(child);
    }
  };
  collect(node);
  const cellsOf = (row) => children(row).filter((it) => /^T[DH]$/.test(tagOf(it)));
  const span = (cell, name) => Math.max(1, Number.parseInt(cell.getAttribute(name), 10) || 1);
  const grid = rows.map(cellsOf).filter((cells) => cells.length);
  if (!grid.length) return "";
  const columns = Math.max(
    ...grid.map((cells) => cells.reduce((sum, cell) => sum + span(cell, "colspan"), 0)),
  );
  // One cell is no table, but text that was laid out with one.
  if (columns === 1 && grid.length === 1) return blocks(children(grid[0][0])).join("\n\n");
  const spans = grid.flat().some((cell) => span(cell, "rowspan") > 1);
  const write = (cells) => {
    const out = cells.map((cell) => {
      const [across, down] = [span(cell, "colspan"), span(cell, "rowspan")];
      const text = blocks(children(cell)).join("\n\n");
      const args = [across > 1 && `colspan: ${across}`, down > 1 && `rowspan: ${down}`].filter(
        Boolean,
      );
      return args.length ? `table.cell(${args.join(", ")})[${text}]` : `[${text}]`;
    });
    // Short rows are filled up, or the next one would go on in them.
    const width = cells.reduce((sum, cell) => sum + span(cell, "colspan"), 0);
    if (!spans) for (let i = width; i < columns; i++) out.push("[]");
    return out.join(", ");
  };
  const isHead = (cells) => cells.every((cell) => tagOf(cell) === "TH");
  const [first, ...rest] = grid;
  const lines = isHead(first)
    ? [`table.header(${write(first)})`, ...rest.map(write)]
    : grid.map(write);
  return `#table(\n  columns: ${columns},\n${lines.map((line) => `  ${indent(line, 2)},\n`).join("")})`;
}

const hasBlocks = (node) =>
  children(node).some((it) => BLOCKS.has(tagOf(it)) || (tagOf(it) && hasBlocks(it)));

function block(node) {
  const tag = tagOf(node);
  if (HEADING.test(tag)) {
    const text = paragraph(children(node)).replace(/\s*\\?\n\s*/g, " ");
    return text ? [`${"=".repeat(Number(tag[1]))} ${text}`] : [];
  }
  if (tag === "UL" || tag === "OL") return [list(node)].filter(Boolean);
  if (tag === "TABLE") return [table(node)].filter(Boolean);
  if (tag === "HR") return ["#line(length: 100%)"];
  if (tag === "PRE") {
    const code = node.textContent.replace(/\n$/, "");
    const named = [node, ...children(node)].map((it) => it.getAttribute?.("class") ?? "").join(" ");
    const [, language = ""] = /\blang(?:uage)?-([\w+-]+)/.exec(named) ?? [];
    const ticks = "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    return [`${ticks}${language}\n${code}\n${ticks}`];
  }
  if (tag === "BLOCKQUOTE") {
    const inner = blocks(children(node)).join("\n\n");
    return inner ? [`#quote(block: true)[${inner}]`] : [];
  }
  return blocks(children(node));
}

/** The paragraphs, lists and so on in `nodes`, each as Typst. */
function blocks(nodes) {
  const out = [];
  let run = [];
  const flush = () => {
    const text = paragraph(run);
    if (text) out.push(text);
    run = [];
  };
  for (const node of nodes) {
    const tag = tagOf(node);
    if (!BLOCKS.has(tag) && !(tag && hasBlocks(node))) {
      run.push(node);
      continue;
    }
    flush();
    out.push(...block(node));
  }
  flush();
  return out;
}

const RICH = [
  ...[
    "table",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "blockquote",
    "a[href]",
    "b",
    "strong",
  ],
  ...["i", "em", "u", "s", "del", "strike", "sup", "sub", "code", "[style*='font-weight']"],
  "[style*='italic']",
].join(",");

/**
 * What `body` (a parsed document's) is in Typst, or null when its plain text says
 * as much: without formatting, or if it's code, whose colors mean nothing here. With
 * `always` it's converted all the same.
 */
export function toTypst(body, { always = false } = {}) {
  const outer = children(body).filter((it) => !isText(it) || it.textContent.trim());
  const [first] = outer;
  if (!first) return null;
  const isCode = (node) =>
    /^(?:PRE|CODE)$/.test(tagOf(node)) ||
    /font-family:[^;]*(?:mono|courier|consolas|menlo)/i.test(node.getAttribute?.("style") ?? "");
  if (!always && outer.length === 1 && isCode(first)) return null;
  if (!always && !body.querySelector(RICH)) return null;
  return settle(blocks(outer).join("\n\n")) || null;
}

/**
 * `url`, as pasted over `selected` text, as a link on it; null if it isn't a link,
 * or the text can't be in one.
 */
export function linkOn(url, selected) {
  const to = url.trim();
  if (!/^(?:https?:\/\/|mailto:)[^\s"<>]+$/i.test(to)) return null;
  // Over another address, or several paragraphs, it's to take their place.
  if (!selected.trim() || /^\s*https?:|\n\s*\n/i.test(selected)) return null;
  let depth = 0;
  for (const [ch] of selected.matchAll(/\\.|[[\]]/gs)) {
    if (ch === "[") depth++;
    else if (ch === "]" && --depth < 0) return null;
  }
  if (depth) return null;
  const [, before, text, after] = /^(\s*)(.*?)(\s*)$/s.exec(selected);
  return `${before}#link("${to.replaceAll("\\", "\\\\")}")[${text}]${after}`;
}

/** What `toTypst` says of HTML as the clipboard has it. */
export const htmlToTypst = (html) =>
  toTypst(new DOMParser().parseFromString(html, "text/html").body);
