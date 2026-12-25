// Markdown and LaTeX as Typst, for what's pasted or selected. What does the work is
// only loaded then.

import { toTypst } from "./paste.js";

// Commands and formulas that nothing but LaTeX has. What can be long has a limit, as
// these are for any text that's pasted.
const LATEX = [
  /\\[a-zA-Z]{2,}\*?\s*(?:\[[^\]\n]*\])?\{/,
  /\\begin\{[a-z]+\*?\}/i,
  /\\\([\s\S]{0,500}?[a-zA-Z0-9][\s\S]{0,500}?\\\)/,
  /\\\[[\s\S]{1,1000}?\\\]/,
  /\$[^$]{0,500}?\\[a-zA-Z]{2,}[^$]{0,500}\$/,
];

const MARKDOWN = [
  // A comment in a script looks like a heading too, but rarely has a line to itself.
  /(?:^|\n[ \t]*\n)#{1,6} [^\n]*[^\s#][^\n]*(?:\n[ \t]*(?:\n|$)|$)/,
  /(?:^|[^*\\])\*\*(?=[^\s*])[^*\n]*[^\s*]\*\*(?!\*)/,
  /\[[^\]\n]{1,300}\]\((?:https?:|mailto:|\.{0,2}\/|#)[^)\s]*\)/,
  /^\s*[-*+] \[[ xX]\] /m,
  /\|[^|\n]*\n[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/m,
];

const TEX_IN_HTML = "annotation[encoding='application/x-tex'], math[alttext]";

const ENOUGH = 50_000; // characters to tell by

/** What `text` is written in: "markdown", "latex", or null when it's neither or unclear. */
export function languageOf(text) {
  // A Typst document can say all sorts of things in its code.
  if (/^#(?:let|set|show|import|include)\b/m.test(text)) return null;
  const start = text.slice(0, ENOUGH);
  const outside = start.replace(/^(`{3,})[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
  if (MARKDOWN.some((it) => it.test(outside))) return "markdown";
  if (LATEX.some((it) => it.test(outside))) return "latex";
  return null;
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
    fill: (text) =>
      text
        .replace(/[ \t]*\ue000(\d+)\ue001/g, (whole, i) => {
          const piece = pieces[i];
          return (piece.startsWith("\n") ? "" : /^[ \t]*/.exec(whole)[0]) + piece;
        })
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
  };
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
  const extension = (name, level, starts, pattern) => ({
    name,
    level,
    start: (src) => starts.exec(src)?.index,
    tokenizer(src) {
      const match = pattern.exec(src);
      return match && { type: name, raw: match[0], tex: match[1] ?? match[2] };
    },
    renderer: ({ tex }) => (level === "block" ? `<p>${math(tex, true)}</p>` : math(tex, false)),
  });
  const marked = new Marked({
    gfm: true,
    extensions: [
      extension(
        "mathBlock",
        "block",
        /\$\$|\\\[/,
        /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/,
      ),
      // "$5 and $6" isn't a formula.
      extension(
        "mathInline",
        "inline",
        /\$|\\\(/,
        /^(?:\$\$?(?=\S)((?:\\[\s\S]|[^$\\])*?[^\s\\])\$\$?(?!\d)|\\\(([\s\S]+?)\\\))/,
      ),
    ],
  });
  const { body } = new DOMParser().parseFromString(marked.parse(source), "text/html");
  for (const box of body.querySelectorAll("input[type=checkbox]")) {
    box.replaceWith(box.checked ? "☑ " : "☐ ");
  }
  for (const image of body.querySelectorAll("img")) {
    const [from, alt] = [image.getAttribute("src") ?? "", image.alt.trim()];
    const isHere = !/^[a-z][a-z+.-]*:/i.test(from);
    const about = alt && `, alt: ${JSON.stringify(alt)}`;
    const typst = isHere
      ? `#image(${JSON.stringify(decodeURI(from))}${about})`
      : `#link(${JSON.stringify(from)})[${alt.replace(/[[\]#*_$@<\\`]/g, "\\$&") || from}]`;
    image.replaceWith(held.put(typst));
  }
  const text = toTypst(body, { always: true });
  return text && { text: held.fill(text), failed };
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
