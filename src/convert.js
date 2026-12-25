// Markdown and LaTeX as Typst, for what's pasted or selected. What does the work is
// only loaded then.

import { aroundCode, call, settle, toTypst } from "./paste.js";

// Commands and formulas that nothing but LaTeX has. What can be long has a limit, as
// these are for any text that's pasted.
const LATEX = [
  /\\[a-zA-Z]{2,}\*?\s*(?:\[[^\]\n]{0,200}\])?\{/,
  /\\begin\{[a-z]+\*?\}/i,
  /\$[^$]{0,500}?\\[a-zA-Z]{2,}[^$]{0,500}\$/,
];
const IN_LATEX_ONLY = /\\(?:begin|(?:sub)*section|chapter|item|cite\w*|ref|textbf|textit|emph|documentclass|usepackage)\b/; // prettier-ignore
const CODE = /^[ \t]*`{3,}|(?<!`)`[^`'\n]+`(?!`)/m;
// Typst has brackets like these too: "the king \[sic\]".
const TEX_BRACKETS = /\\\(((?:[^\\]|\\[^()])+)\\\)|\\\[((?:[^\\]|\\[^[\]])+)\\\]/g;

/** Whether what's between `\(` and `\)`, or `\[` and `\]`, is a formula. */
function isFormula([, inText, alone]) {
  const inner = inText ?? alone;
  if (/[=^_+<>]|\\[a-zA-Z]/.test(inner) || /^\s[^]*\s$/.test(inner)) return true;
  return inText !== undefined && /[a-zA-Z0-9]/.test(inner) && !/[a-zA-Z]{3}/.test(inner);
}

// What only Typst has. In an address, a "#" follows something.
const TYPST = [
  /^[ \t]*#(?:let|set|show|import|include)\b/m,
  /(?<![\\\w&/])#[a-zA-Z][\w-]{0,50}(?:\.[\w-]{1,50}){0,5}[([]/,
];

const MARKDOWN = [
  // A comment in a script looks like a heading too, but rarely has a line to itself.
  /(?:^|\n[ \t]*\n)#{1,6} (?=[^\n]*[^\s#])[^\n]*(?:\n[ \t]*(?:\n|$)|$)/,
  /(?:^|[^*\\])\*\*(?=[^\s*])[^*\n]*[^\s*]\*\*(?!\*)/,
  /\[[^\]\n]{1,300}\]\((?:https?:|mailto:|\.{0,2}\/|#)[^)\s]*\)/,
  /^[ \t]*[-*+] \[[ xX]\] /m,
  /\|[^|\n]*\n[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/m,
];

const TEX_IN_HTML = "annotation[encoding='application/x-tex'], math[alttext]";

const ENOUGH = 50_000; // characters to tell by

/** What `text` is written in: "markdown", "latex", or null when it's neither or unclear. */
export function languageOf(text) {
  const start = text.slice(0, ENOUGH).replace(/\r\n?/g, "\n");
  const outside = start
    .replace(/(?<!`)(`{3,})(?!`)[^]*?\1/g, "")
    .replace(/`(?:[^`\n]|\n(?![ \t]*\n))*`/g, "")
    .replace(/\/\*[^]{0,2000}?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
  if (/^[ \t]*\\(?:documentclass|documentstyle|begin\s*\{document\})/m.test(outside))
    return "latex";
  if (TYPST.some((it) => it.test(outside))) return null;
  if (MARKDOWN.some((it) => it.test(outside))) return "markdown";
  if (IN_LATEX_ONLY.test(outside)) return "latex";
  const hasFormulas = LATEX.some((it) => it.test(outside)) || outside.matchAll(TEX_BRACKETS).some(isFormula); // prettier-ignore
  // Chats write their formulas like LaTeX, and their code like Markdown.
  return hasFormulas ? (CODE.test(start) ? "markdown" : "latex") : null;
}

/** Whether `html` has formulas that say what they are in TeX. */
export const hasTex = (html) => /application\/x-tex|<math[^>]*\salttext=/i.test(html);

/** Whether `text` in a formula is TeX rather than Typst. */
export const isTexMath = (text) => /\\[a-zA-Z]{2,}|\\[()[\]]|\\begin\{/.test(text);

/**
 * Holds pieces of Typst while what's around them is converted: `put(typst)` gives the
 * text that stands for one, and `fill(text)` puts them back.
 */
function placeholders() {
  const pieces = [];
  return {
    put: (typst) => `\ue000${pieces.push(typst) - 1}\ue001`,
    fill(text) {
      const filled = text.replace(/([ \t]*)\ue000(\d+)\ue001/g, (_, space, i, at) => {
        const piece = pieces[i];
        if (!piece.startsWith("\n")) return space + piece;
        // One by itself stays in the item of the list that it's in.
        const line = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
        const [, before, mark] = /^([ \t]*)((?:[-+]|\d+\.) +)?/.exec(line + space);
        const indent = before + (mark ? "  " : "");
        return piece.replaceAll("\n", `\n${indent}`);
      });
      const tidy = (it) => it.replace(/(?<![ \t])[ \t]+(?=\n)/g, "").replace(/\n{3,}/g, "\n\n");
      return settle(aroundCode(filled, tidy)).trim();
    },
  };
}

/** An address as a path of a file; one with a "%" of its own stays as it is. */
function pathOf(address) {
  try {
    return decodeURI(address);
  } catch {
    return address;
  }
}

async function markdownToTypst(source) {
  const [{ Marked }, { equation }] = await Promise.all([import("marked"), import("./latex.js")]);
  const held = placeholders();
  let failed = 0;
  const math = (tex, display) => {
    const { text, failed: bad } = equation(tex, display);
    if (bad) failed++;
    return held.put(display ? `\n${text}\n` : text);
  };
  const extension = (name, level, starts, pattern, displayed = level === "block") => ({
    name,
    level,
    start: (src) => starts.exec(src)?.index,
    tokenizer(src) {
      const match = pattern.exec(src);
      return match && { type: name, raw: match[0], tex: match[1] ?? match[2] };
    },
    renderer: ({ tex }) => (level === "block" ? `<p>${math(tex, true)}</p>` : math(tex, displayed)),
  });
  const marked = new Marked({
    gfm: true,
    extensions: [
      extension(
        "mathBlock",
        "block",
        /(?<=\n) {0,3}(?:\$\$|\\\[)/,
        /^ {0,3}(?:\$\$((?:(?!\$\$|\n[ \t]*\n)[^])+)\$\$|\\\[((?:(?!\\\]|\n[ \t]*\n)[^])+)\\\])[ \t]*(?:\n|$)/,
      ),
      // With a space inside of them, these aren't just brackets. It goes on after other text.
      extension("mathAfter", "inline", /\\\[/, /^\\\[(\s(?:(?!\\\]|\n[ \t]*\n)[^])+\s)\\\]/, true),
      // "$5 and $6" isn't a formula, nor is "$HOME/$USER".
      extension(
        "mathInline",
        "inline",
        /\$|\\\(/,
        /^(?:\$\$?(?=\S)((?:\\[\s\S]|[^$\\])*?(?:\\[^\s]|[^\s\\]))\$\$?(?!\d|[A-Z]{2})|\\\(([\s\S]+?)\\\))/,
      ),
    ],
  });
  // What a file says about itself before it begins.
  const [about, inner] = /^\s*---[ \t]*\r?\n([^]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source) ?? [
    "",
    "",
  ];
  const isAbout = /^[\w-]+:/.test(inner);
  const html = marked.parse(isAbout ? source.slice(about.length) : source);
  const { body } = new DOMParser().parseFromString(html, "text/html");
  for (const box of body.querySelectorAll("input[type=checkbox]")) {
    box.replaceWith(box.checked ? "☑ " : "☐ ");
  }
  for (const image of body.querySelectorAll("img")) {
    const [from, alt] = [image.getAttribute("src") ?? "", image.alt.trim()];
    const isHere = !/^[a-z][a-z+.-]*:/i.test(from);
    const about = alt && `, alt: ${JSON.stringify(alt)}`;
    const typst = isHere
      ? `#image(${JSON.stringify(pathOf(from))}${about})`
      : `#link(${JSON.stringify(from)})[${alt.replace(/[[\]#*_$@<\\`]/g, "\\$&") || from}]`;
    image.replaceWith(held.put(call(typst)));
  }
  const text = toTypst(body, { always: true });
  const kept = isAbout ? `/*\n${inner.replaceAll("*/", "* /")}\n*/\n\n` : "";
  return text && { text: kept + held.fill(text), failed };
}

/** Formatted text with formulas, such as those of Wikipedia and of chats. */
async function texHtmlToTypst(html) {
  const { equation } = await import("./latex.js");
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const held = placeholders();
  let failed = 0;
  for (const it of body.querySelectorAll(TEX_IN_HTML)) {
    if (!body.contains(it)) continue; // it was in one before
    const tex = it.getAttribute("alttext") ?? it.textContent;
    const whole = it.closest(".katex-display, .mwe-math-element, mjx-container") ?? it.closest(".katex") ?? it.closest("math"); // prettier-ignore
    if (!whole) continue;
    const display =
      whole.matches(".katex-display") ||
      it.closest("math")?.getAttribute("display") === "block" ||
      whole.querySelector("math[display=block]") !== null;
    const { text, failed: bad } = equation(tex, display);
    if (bad) failed++;
    whole.replaceWith(held.put(display ? `\n${text}\n` : text));
  }
  const text = toTypst(body, { always: true });
  return text && { text: held.fill(text), failed };
}

/**
 * `source` in Typst: `{ text, failed }`, with how many formulas couldn't be read, or null
 * if there's nothing in it. `from` is "markdown", "latex", "math" (a formula without its
 * `$`s) or "html" with formulas in TeX.
 */
export async function convert(source, from) {
  if (from === "markdown") return markdownToTypst(source);
  if (from === "html") return texHtmlToTypst(source);
  const { formula, latexToTypst } = await import("./latex.js");
  if (from === "latex") return latexToTypst(source);
  const bare = source.trim().replace(/^(?:\$\$?|\\\(|\\\[)([\s\S]*?)(?:\$\$?|\\\)|\\\])$/, "$1");
  const { typst, failed } = formula(bare);
  return { text: typst, failed: Number(failed) };
}
