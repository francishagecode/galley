// LaTeX as Typst: formulas by tex2typst, and around them the commands and environments
// that make up most of a paper. What isn't known stays, in a comment.

import { symbolMap, tex2typst } from "tex2typst";
import { forTex2typst, fromTex2typst, withOwnMacros } from "./latex-macros.js";
import { aroundCode, call, escapeMarkup, settle } from "./paste.js";

const MATH_BLOCKS =
  "equation|displaymath|math|align|alignat|flalign|gather|multline|eqnarray|dmath|split";
const isMathBlock = new RegExp(`^(?:${MATH_BLOCKS})\\*?$`);

// What a "%" can be in without starting a comment, a comment, and what makes groups.
const COMMENTS = new RegExp(
  [
    /\\begin\s*\{(verbatim|lstlisting|minted|alltt)\*?\}[^]*?(?:\\end\s*\{\1\*?\}|$)/,
    /\\(?:url|href|path|nolinkurl)\s*\{[^{}]*\}|\\verb\*?([^a-zA-Z\s*])[^\n]*?\2/,
    /(?<comment>%[^\n]*(?:\n[ \t]*(?!\n))?)|(?<opens>\{|\\begin(?![a-zA-Z]))|(?<closes>\}|\\end(?![a-zA-Z]))/,
    /\\[^]/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "g",
);

/**
 * `source` without the comments in its groups and environments, where one in Typst could
 * take a bracket along, or in all of it.
 */
function withoutComments(source, all = false) {
  let depth = 0;
  return source.replace(COMMENTS, (it, ...rest) => {
    const { comment, opens, closes } = rest.at(-1);
    if (opens) depth++;
    if (closes) depth = Math.max(0, depth - 1);
    return comment && (all || depth) ? "" : it;
  });
}

const OPERATORS = new Set(
  "arccos arcsin arctan arg cos cosh cot coth csc deg det dim exp gcd hom inf ker lg lim liminf limsup ln log max min Pr sec sin sinh sup tan tanh".split(" "), // prettier-ignore
);
const known = new Map();

/** Whether tex2typst does more with a command than leave out its backslash. */
function isKnown(name) {
  if (symbolMap.has(name) || OPERATORS.has(name)) return true;
  if (!known.has(name)) {
    let typst = "";
    try {
      typst = tex2typst(`\\${name}{a}{b}`);
    } catch {
      // It needs something else after it.
    }
    known.set(name, !new RegExp(`^${name}\\b`).test(typst));
  }
  return known.get(name);
}

/**
 * A formula: `{ typst, label, failed }`, without the `$`s. `label` is what LaTeX called
 * it, or null. If it can't be read, `typst` is a string that shows it as it was.
 */
export function formula(tex) {
  let label = null;
  let isStrange = false;
  const named = withoutComments(tex, true).replace(
    /\\label\s*\{([^{}]*)\}/g,
    (_, name) => ((label ??= labelName(name)), ""),
  );
  let source = forTex2typst(named)
    .replace(new RegExp(`\\\\(begin|end)\\{(?:${MATH_BLOCKS})\\*?\\}(?:\\{[^{}]*\\})?`, "g"), "")
    .replace(
      /\\operatorname(\*?)\s*\{([^{}]*)\}/g,
      (_, star, name) => `\\operatorname${star}{${name.replace(/\\[,;:! ]/g, " ")}}`,
    ) // prettier-ignore
    // By its name, as the author will know what it means.
    .replace(/\\([a-zA-Z]+)/g, (it, name) => {
      if (isKnown(name)) return it;
      isStrange = true;
      return `\\operatorname{${name}}`;
    })
    .trim();
  // Wikipedia has each of them in braces.
  const inner = /^\{([\s\S]*)\}$/.exec(source)?.[1];
  if (inner !== undefined && !/^[^{}]*\}/.test(inner.replace(/\{[^{}]*\}/g, ""))) source = inner;
  try {
    // Lines and alignment are only for aligned blocks there.
    const lines = /\\\\|(?<!\\)&/.test(source.replace(/\\begin[\s\S]*\\end/g, ""));
    const whole = lines ? `\\begin{aligned}${source}\\end{aligned}` : source.trim();
    return { typst: fromTex2typst(tex2typst(whole).trim()), label, failed: isStrange };
  } catch {
    return { typst: `"${source.replace(/[\\"]/g, "\\$&")}"`, label, failed: true };
  }
}

/** A formula with its `$`s, `display`ed on a line of its own or in the text. */
export function equation(tex, display) {
  const { typst, label, failed } = formula(tex);
  const space = display ? (typst.includes("\n") ? "\n" : " ") : "";
  const text = `$${space}${typst || " "}${space}$${display && label ? ` <${label}>` : ""}`;
  return { text, failed };
}

/** A name as labels can have it. */
const labelName = (name) =>
  name
    .trim()
    .replace(/[^\p{L}\p{N}_:.-]+/gu, "-")
    .replace(/[:.]+$/, "");

const reference = (name) => `@${labelName(name)}`;
const references = (names) => names.split(",").map(reference).join(" ");

/** A citation, with what it has in brackets: `[before][after]`, or only what's after. */
function citation(names, given) {
  const after = given.at(-1);
  const before = given.length > 1 && given[0] ? `${given[0]} ` : "";
  return `${before}${references(names)}${after ? `[${after}]` : ""}`;
}

/** One that's part of the sentence. */
function prose(names, given) {
  const all = names.split(",").map(labelName);
  return all
    .map((name, i) => {
      const after = i === all.length - 1 && given.at(-1);
      return call(`#cite(<${name}>, form: "prose"${after ? `, supplement: [${after}]` : ""})`);
    })
    .join(" ");
}

const LENGTH =
  /(?:^|,)\s*width\s*=\s*(?:([\d.]*)\s*\\(?:text|line|column)width|([\d.]+\s*(?:cm|mm|in|pt|em)))\s*(?:,|$)/;

function image(file, given) {
  const [, part, length] = LENGTH.exec(given.at(-1) ?? "") ?? [];
  const share = part === undefined ? null : Number(part || 1) * 100;
  const width = share ? `${Number(share.toFixed(1))}%` : length?.replace(/\s/g, "");
  return call(`#image("${file}"${width ? `, width: ${width}` : ""})`);
}

/** `text` indented by `by`, but for its first line. */
const indented = (text, by = "  ") => text.replace(/\n(?=[^\n])/g, `\n${by}`);
const content = (text) => (text.includes("\n") ? `[\n  ${indented(text)}\n]` : `[${text}]`);

/** `it` between two `mark`s, or in `#name[…]` where those would be part of a word. */
const marked = (mark, name) => (it, inWord) => {
  const [, before, text, after] = /^(\s*)([^]*?)(\s*)$/.exec(it);
  if (!text) return it;
  const isPlain = !(inWord && !after) && !text.includes("\n\n") && !text.startsWith(mark);
  return before + (isPlain ? `${mark}${text}${mark}` : call(`#${name}[${text}]`)) + after;
};
const called = (name) => (it) => call(`#${name}[${it}]`);
const heading = (level) => (it) => `\n${"=".repeat(level)} ${it.trim().replace(/\s+/g, " ")}`;

// Commands with one argument, which is text itself.
const AROUND = {
  ...{ textbf: marked("*", "strong"), textit: marked("_", "emph") },
  ...{ emph: marked("_", "emph"), textsl: marked("_", "emph") },
  ...{ underline: called("underline"), uline: called("underline"), sout: called("strike") },
  ...{ textsc: called("smallcaps"), textsuperscript: called("super") },
  ...{ textsubscript: called("sub"), footnote: called("footnote") },
  ...{ chapter: heading(1), section: heading(1), subsection: heading(2) },
  ...{ subsubsection: heading(3), paragraph: heading(4), subparagraph: heading(5) },
  title: (it) => `#set document(title: [${it}])\n#align(center, text(17pt)[*${it.trim()}*])`,
  author: (it) => `#align(center)[${it.replace(/\s+,/g, ",")}]`,
  date: (it) => `#align(center)[${it}]`,
  ...Object.fromEntries(
    ["text", "textrm", "textnormal", "textsf", "mbox", "hbox"].map((name) => [name, (it) => it]),
  ),
};

// How the rest of a group looks, and the command that does the same.
const SWITCHES = {
  ...{ bf: "textbf", bfseries: "textbf", it: "textit", itshape: "textit", em: "emph" },
  ...{ sl: "textsl", slshape: "textsl", sc: "textsc", scshape: "textsc" },
};

// Those whose argument is a name, an address or the like.
const NAMED = {
  ...{ cite: citation, citep: citation, parencite: citation, autocite: citation },
  ...{ citet: prose, textcite: prose, footcite: (...it) => call(`#footnote[${citation(...it)}]`) },
  ...{ ref: reference, eqref: reference, autoref: reference, cref: references, Cref: references },
  label: (name) => ` <${labelName(name)}>`,
  url: (url) => (/^https?:\/\/\S+$/.test(url) ? url : call(`#link("${url}")`)),
  includegraphics: image,
  texttt: (it) => (it.includes("`") ? call(`#raw("${it}")`) : `\`${it}\``),
  input: (file) => `#include "${file.replace(/\.tex$/, "")}.typ"`,
  bibliography(files) {
    const names = files.split(",").map((it) => `"${it.trim().replace(/(\.bib)?$/, ".bib")}"`);
    return `#bibliography(${names.length > 1 ? `(${names.join(", ")})` : names[0]})`;
  },
};
NAMED.include = NAMED.input;
NAMED.addbibresource = NAMED.bibliography;

// Those that are something by themselves.
const ALONE = {
  ...{ LaTeX: "LaTeX", TeX: "TeX", ldots: "...", dots: "...", textellipsis: "..." },
  ...{ textbackslash: "\\\\", textasciitilde: "\\~", textbar: "|", textdegree: "°" },
  ...{ newpage: "#pagebreak()", clearpage: "#pagebreak()", pagebreak: "#pagebreak()" },
  and: ", ", // between authors
  ...{ newline: " \\\n", linebreak: " \\\n", tableofcontents: "#outline()", S: "§" },
  ...{
    quad: call("#h(1em)"),
    qquad: call("#h(2em)"),
    par: "\n\n",
    textendash: "--",
    textemdash: "---",
  },
  ...{ ss: "ß", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", o: "ø", O: "Ø", aa: "å", AA: "Å", l: "ł" },
};

// Those that say nothing here.
const NOTHING = new Set([
  ...["maketitle", "centering", "noindent", "indent", "small", "large", "Large", "footnotesize"],
  ...["normalsize", "scriptsize", "bigskip", "medskip", "smallskip", "hfill", "vfill", "protect"],
  ...["toprule", "midrule", "bottomrule", "hline", "appendix", "frontmatter", "mainmatter"],
  ...["backmatter", "raggedright", "itshape", "bfseries", "sloppy", "printbibliography"],
]);
const NOTHING_WITH = { vspace: 1, hspace: 1, bibliographystyle: 1, cline: 1, cmidrule: 1, usepackage: 1, documentclass: 1, pagestyle: 1, thispagestyle: 1, setlength: 2, setcounter: 2, addtolength: 2 }; // prettier-ignore

const ACCENTS = {
  ...{ "'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303" },
  ...{ "=": "\u0304", ".": "\u0307", c: "\u0327", v: "\u030c", u: "\u0306", H: "\u030b" },
  ...{ r: "\u030a", k: "\u0328", d: "\u0323", b: "\u0331" },
};

/** Reads LaTeX from the start to the end, or to the end of a group or environment. */
class Reader {
  failed = 0; // formulas that couldn't be read
  /** `last` is what's before it, and `joins` whether a word goes on after it. */
  constructor(source, { last = "", joins = false } = {}) {
    this.source = source;
    this.at = 0;
    this.last = last; // the end of what's been read
    this.joins = joins;
  }

  /** What `pattern` (sticky) matches here, which is passed then; or null. */
  take(pattern) {
    pattern.lastIndex = this.at;
    const match = pattern.exec(this.source);
    if (match) this.at = pattern.lastIndex;
    return match;
  }

  /** The text in the braces that come next, as it's written; null if there are none. */
  group() {
    const start = this.at;
    this.take(/\s*/y);
    if (this.source[this.at] !== "{") {
      this.at = start;
      return null;
    }
    const from = ++this.at;
    for (let depth = 1; this.at < this.source.length; this.at++) {
      const ch = this.source[this.at];
      if (ch === "\\") this.at++;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) return this.source.slice(from, this.at++);
    }
    return this.source.slice(from);
  }

  options = () => this.take(/\s*\[([^\]]*)\]/y)?.[1] ?? null;

  /** Whether what's next would be one word with what comes before it. */
  isBeforeWord() {
    if (this.at >= this.source.length) return this.joins;
    return /^(?:[\p{L}\p{N}]|\{|\\[^a-zA-Z\s\\])/u.test(this.source.slice(this.at, this.at + 3));
  }

  /** `source` read on its own. */
  read(source, around) {
    const reader = new Reader(source, around);
    const text = reader.text();
    this.failed += reader.failed;
    return text;
  }

  math(tex, display) {
    const { text, failed } = equation(tex, display);
    if (failed) this.failed++;
    if (!display) return text;
    this.take(/[ \t]*\n?/y);
    return `\n${text}\n`;
  }

  text() {
    const out = [];
    let plain = "";
    const add = (typst) => {
      if (!typst) return;
      out.push(typst);
      this.last = typst;
    };
    const flush = () => {
      if (plain) add(escapeMarkup(plain));
      plain = "";
    };
    const put = (typst) => {
      flush();
      add(typst);
    };
    while (this.at < this.source.length) {
      let match;
      if ((match = this.take(/\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\]/y))) {
        put(this.math(match[1] ?? match[2], true));
      } else if ((match = this.take(/\$((?:\\[\s\S]|[^$\\])+)\$|\\\(([\s\S]*?)\\\)/y))) {
        put(this.math(match[1] ?? match[2], false));
      } else if ((match = this.take(/%(.*)(\n[ \t]*(?!\n))?/y))) {
        // By itself at the end of a line, it only keeps the line's end from being a space.
        const said = match[1].trim();
        const isLast = this.at === this.source.length && !match[2];
        // An address would go on in the comment.
        const space = /\S$/.test(plain || (out.at(-1) ?? "")) ? " " : "";
        if (said && isLast) put(`${space}/* ${said.replaceAll("*/", "* /")} */`);
        else if (said) put(`// ${said}\n`);
      } else if ((match = this.take(/``([\s\S]*?)''/y))) {
        put(`"${this.read(match[1])}"`);
      } else if ((match = this.take(/`([^`'\n]*)'/y))) {
        put(`'${this.read(match[1])}'`);
      } else if ((match = this.take(/\\([a-zA-Z]+)(\*?)/y))) {
        flush();
        put(this.command(match[1], match[0]));
      } else if ((match = this.take(/\\([\s\S])/y))) {
        const [, ch] = match;
        if (Object.hasOwn(ACCENTS, ch)) put(this.accent(ch));
        else if (ch === "\\") put(this.lineBreak());
        else if (ch === "-") put("-?");
        else plain += /[,;:! \n]/.test(ch) ? " " : ch === "/" || ch === "@" ? "" : ch;
      } else if (this.source[this.at] === "{") {
        flush();
        put(this.braces(this.group()));
      } else if ((match = this.take(/[~}]/y))) {
        if (match[0] === "~") put("~");
      } else plain += this.source[this.at++];
    }
    flush();
    return out.join("");
  }

  /** What's in braces, which may start with how all of it looks: `{\bf this}`. */
  braces(inner) {
    const [start, name] = /^\s*\\([a-z]+)(?![a-zA-Z])\s*/.exec(inner) ?? [];
    const around = { last: this.last, joins: this.isBeforeWord() };
    if (!Object.hasOwn(SWITCHES, name ?? "")) return this.read(inner, around);
    const isInWord = /[\p{L}\p{N}]$/u.test(this.last) || around.joins;
    return AROUND[SWITCHES[name]](this.read(inner.slice(start.length)), isInWord);
  }

  lineBreak() {
    this.options(); // some more space
    this.take(/[ \t]*\n?/y);
    return " \\\n";
  }

  accent(kind) {
    const on = this.group() ?? this.take(/\s*(\\?[a-zA-Z])/y)?.[1] ?? "";
    if (!on && kind === "^") return "^";
    if (!on && kind === "~") return "\\~";
    const [letter = "", ...rest] = on.replace(/^\\(?=[ij]$)/, "");
    return `${letter}${letter && ACCENTS[kind]}`.normalize("NFC") + rest.join("");
  }

  command(name, whole) {
    if (name === "begin") return this.environment(this.group() ?? "");
    if (name === "end") return (this.group(), "");
    if (NOTHING.has(name)) return (this.take(/[ \t]*/y), "");
    if (Object.hasOwn(NOTHING_WITH, name)) {
      this.options();
      for (let i = 0; i < NOTHING_WITH[name]; i++) this.group();
      return "";
    }
    if (Object.hasOwn(ALONE, name)) {
      this.take(/\{\}|[ \t]+(?=[a-zA-Z])/y);
      return ALONE[name];
    }
    if (Object.hasOwn(AROUND, name)) {
      this.options();
      const isAfterWord = /[\p{L}\p{N}]$/u.test(this.last);
      const inner = this.read(this.group() ?? "");
      return AROUND[name](inner, isAfterWord || this.isBeforeWord());
    }
    if (Object.hasOwn(NAMED, name)) {
      const given = [];
      for (let it; (it = this.options()) !== null; ) given.push(it);
      const isCited = /cite/.test(name);
      const about = isCited ? given.map((it) => this.read(it).trim()) : given;
      const said = NAMED[name]((this.group() ?? "").replace(/\\([_#%&])/g, "$1"), about);
      return /^@|\s@[^\s@]+$/.test(said) ? this.notJoined(said) : said;
    }
    if (name === "href") {
      const url = (this.group() ?? "").replace(/\\([_#%&])/g, "$1");
      return call(`#link("${url}")[${this.read(this.group() ?? "")}]`);
    }
    if (name === "verb") {
      const mark = this.source[this.at];
      const end = this.source.indexOf(mark, this.at + 1);
      if (end > 0) {
        const code = this.source.slice(this.at + 1, end);
        this.at = end + 1;
        return NAMED.texttt(code);
      }
    }
    if (Object.hasOwn(ACCENTS, name) && /\s*\{|\s+[a-zA-Z]/y.test(this.source.slice(this.at))) {
      return this.accent(name);
    }
    this.options();
    const said = this.group();
    return `/* ${whole} */${said === null ? "" : this.read(said)}`;
  }

  /** `said`, which ends with a reference, so that what's next isn't a part of its name. */
  notJoined(said) {
    const next = this.source.slice(this.at, this.at + 3);
    if (!/^(?:[.:]*[\p{L}\p{N}_-]|\[)/u.test(next)) return said;
    return said.replace(/@([^\s@[\]]+)$/, (_, name) => call(`#ref(<${name}>)`));
  }

  environment(name) {
    const end = this.endOf(name);
    let inner = this.source.slice(this.at, end.from);
    this.at = end.to;
    const kind = name.replace("*", "");
    if (isMathBlock.test(name)) {
      // Only a whole formula can have a label, so that's what each line with one is then.
      if ((inner.match(/\\label\b/g) ?? []).length > 1) {
        const lines = split(inner, /\\\\(?:\s*\[[^\]]*\])?/y).filter((it) => it.trim());
        return lines.map((it) => this.math(it.replace(/(?<!\\)&/g, " "), true)).join("");
      }
      return this.math(`\\begin{${kind}}${inner}\\end{${kind}}`, true);
    }
    if (/^(?:verbatim|lstlisting|minted|alltt)$/.test(kind)) {
      const [, options, code] = /^((?:\s*\[[^\]]*\]|\{[^}]*\})*)[ \t]*\n?([\s\S]*?)\s*$/.exec(
        inner,
      );
      const language = /language=\s*(\w+)|\{(\w+)\}/.exec(options);
      const said = (language?.[1] ?? language?.[2] ?? "").toLowerCase();
      const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((it) => it.length));
      const fence = "`".repeat(longest + 1);
      return `\n${fence}${said}\n${code}\n${fence}\n`;
    }
    if (kind === "comment") return `\n/*${inner.replaceAll("*/", "* /")}*/\n`;
    if (/^(?:itemize|enumerate|description)$/.test(kind)) return this.list(kind, inner);
    if (kind === "longtable" && /\\caption\b/.test(inner)) {
      return this.figure(`\\begin{tabular}${inner}\\end{tabular}`);
    }
    if (/^(?:tabular|tabularx|tabulary|longtable)$/.test(kind)) return `#${this.table(inner)}`;
    if (/^(?:sub)?(?:figure|table)$|^wrapfigure$/.test(kind)) return this.figure(inner);
    if (kind === "minipage") {
      inner = inner.replace(/^\s*(?:\[[^\]]*\])*\s*\{[^}]*\}/, "");
      return /\\caption\b/.test(inner) ? this.figure(inner) : `\n\n${this.read(inner).trim()}\n\n`;
    }
    const text = this.read(inner.replace(/^\s*\[[^\]]*\]/, "")).trim();
    if (kind === "document") return text;
    if (kind === "center") return `\n#align(center)${content(text)}\n`;
    if (kind === "quote" || kind === "quotation") return `\n#quote(block: true)${content(text)}\n`;
    if (kind === "abstract") return `\n*Abstract.* ${text}\n`;
    if (kind === "thebibliography") return `\n/* thebibliography */\n${text}\n`;
    return `\n/* ${name} */ ${text}\n`;
  }

  /** Where the environment that has begun ends: `{ from, to }` of its `\end`. */
  endOf(name) {
    const escaped = name.replace(/[*]/g, "\\*");
    const edges = new RegExp(`\\\\(begin|end)\\s*\\{${escaped}\\}`, "g");
    edges.lastIndex = this.at;
    let depth = 1;
    for (let edge; (edge = edges.exec(this.source)); ) {
      depth += edge[1] === "begin" ? 1 : -1;
      if (!depth) return { from: edge.index, to: edges.lastIndex };
    }
    return { from: this.source.length, to: this.source.length };
  }

  list(kind, inner) {
    const items = split(inner.replace(/^\s*\[[^\]]*\]/, ""), /\\item(?![a-zA-Z])/y).slice(1);
    const lines = items.map((item) => {
      const [, term, said] = /^\s*(?:\[([^\]]*)\])?([\s\S]*)$/.exec(item);
      // A list within it needs no line between.
      const text = indented(
        aroundCode(this.read(said).trim(), (it) => it.replace(/\n\s*\n(?=[-+/] )/g, "\n")),
      );
      if (kind === "description") return `/ ${this.read(term ?? "").trim()}: ${text}`;
      return `${kind === "enumerate" ? "+" : "-"} ${text}`;
    });
    return `\n${lines.join("\n")}\n`;
  }

  /** A table's call, without the `#`. */
  table(inner) {
    const reader = new Reader(inner);
    reader.options();
    let spec = reader.group() ?? "";
    // The one with a width has it before the columns.
    if (/^\s*\{/.test(inner.slice(reader.at))) spec = reader.group() ?? spec;
    const bare = spec.replace(/[@!><]\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
    const kinds = bare.replace(/\*\{(\d+)\}\{([^{}]*)\}/g, (_, n, it) => it.repeat(Number(n)));
    const aligned = [...kinds.replace(/\{[^{}]*\}/g, "").matchAll(/[lcrpmbXLCR]/g)];
    const ALIGN = { l: "left", c: "center", r: "right", L: "left", C: "center", R: "right" };
    const align = aligned.map(([it]) => ALIGN[it] ?? "left");
    const rules = /\\(?:hline|toprule|midrule|bottomrule)(?![a-zA-Z])|\\c(?:line|midrule)(?:\([^)]*\))?\s*\{[^}]*\}|\\end(?:first|last)?(?:head|foot)(?![a-zA-Z])/g; // prettier-ignore
    // The braces keep a "[" in the row from being how much space goes before it.
    const rows = split(inner.slice(reader.at).replace(rules, "{}"), /\\\\(?:\s*\[[^\]]*\])?/y)
      .map((row) => split(row, /&/y).map((cell) => this.cell(cell)))
      .filter((row) => row.some((cell) => cell !== "[]"));
    const widthOf = (row) =>
      row.reduce(
        (sum, cell) => sum + Number(/^table\.cell\(colspan: (\d+)/.exec(cell)?.[1] ?? 1),
        0,
      );
    const columns = align.length || Math.max(1, ...rows.map(widthOf));
    // Short rows are filled up, or the next one would go on in them.
    const lines = rows.map((row) => {
      const rest = Math.max(0, columns - widthOf(row));
      return `  ${[...row, ...Array(rest).fill("[]")].join(", ")},\n`;
    });
    const how = align.length > 1 ? `  align: (${align.join(", ")}),\n` : "";
    return `table(\n  columns: ${columns},\n${how}${lines.join("")})`;
  }

  cell(source) {
    const [, across, , said] =
      /^\s*\\multicolumn\s*\{(\d+)\}\s*\{([^{}]*)\}\s*\{([\s\S]*)\}\s*$/.exec(source) ?? [];
    if (across) return `table.cell(colspan: ${across})[${this.read(said).trim()}]`;
    return `[${this.read(source).trim()}]`;
  }

  figure(inner) {
    let caption = null;
    let label = null;
    const body = new Reader(inner.replace(/^\s*(?:\[[^\]]*\])?(?:\{[^}]*\})*/, ""));
    let rest = "";
    const parts = [];
    while (body.at < body.source.length) {
      const [, part] = body.take(/\\begin\s*\{(subfigure|subtable|minipage)\}/y) ?? [];
      if (part) {
        parts.push(this.read(`\\begin{${part}}${body.source.slice(body.at, body.endOf(part).to)}`));
        body.at = body.endOf(part).to;
      } else if (body.take(/\\caption(?:\s*\[[^\]]*\])?(?=\s*\{)/y))
        caption = this.read(body.group());
      else if (body.take(/\\label(?=\s*\{)/y)) label = labelName(body.group());
      else rest += body.source[body.at++];
    }
    if (parts.length > 1) {
      const cells = parts.map((it) => `  [\n    ${indented(it.trim(), "    ")}\n  ],\n`).join("");
      rest = `${rest.trim()}\ue003`;
      parts.splice(
        0,
        parts.length,
        `#grid(\n  columns: ${parts.length},\n  gutter: 1em,\n${cells})`,
      );
    } else if (parts.length) rest += "\ue003";
    const said = this.read(rest)
      .replace("\ue003", () => parts[0])
      .trim()
      .replace(/\ue002$/, "");
    // Only what's in it has captions.
    if (parts.length && caption === null && label === null && !this.read(rest.replace("\ue003", "")).trim()) return `\n${said}\n`; // prettier-ignore
    // One call by itself is an argument as it is.
    const isCall = /^#(?:image|table|grid)\([\s\S]*\)$/.test(said) && !/\n(?:#|\S.*\n#)/.test(said);
    const it = isCall ? indented(said.slice(1)) : content(said).replace(/\n/g, "\n  ");
    const words = caption === null ? "" : `  caption: [${caption.trim()}],\n`;
    return `\n#figure(\n  ${it},\n${words})${label ? ` <${label}>` : ""}\n`;
  }
}

/** Splits `source` where `pattern` (sticky) is, but not within braces or environments. */
function split(source, pattern) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < source.length; ) {
    pattern.lastIndex = at;
    const match = depth === 0 && pattern.exec(source);
    if (match) {
      parts.push(source.slice(from, at));
      at = from = pattern.lastIndex;
      continue;
    }
    const edge = /^\\(begin|end)\s*\{/.exec(source.slice(at, at + 12));
    if (edge) depth += edge[1] === "begin" ? 1 : -1;
    if (source[at] === "{") depth++;
    else if (source[at] === "}") depth--;
    at += source[at] === "\\" ? (edge ? edge[0].length - 1 : 2) : 1;
  }
  parts.push(source.slice(from));
  return parts;
}

// Typst has "Figure" in front of a reference by itself, unless it's given something else.
const AFTER_ITS_NAME =
  /((?:\b(?:fig(?:ure|s|\.)?|figs\.|tab(?:le|\.)|sec(?:tion|s\.|\.)|eqn?s?\.?|equation|chapter|chap\.|appendix|abb(?:ildung|\.)|tabelle|abschnitt|kapitel|gleichung|gl\.|tableau|chapitre)(?:e?s|n|en)?|§)(?:~| )\(?)(@[\p{L}\p{N}_:.-]*[\p{L}\p{N}_-])(?!\[)/giu;

/** What has numbers in LaTeX, and needs them here for the references to it in `typst`. */
function numbering(typst) {
  const referred = new Set([...typst.matchAll(/(?:@|#ref\(<)([\p{L}\p{N}_:.-]*[\p{L}\p{N}_-])/gu)].map(([, name]) => name)); // prettier-ignore
  const isReferred = (label) => [...typst.matchAll(label)].some(([, name]) => referred.has(name));
  const headings = isReferred(/^=+ .*<([^<>\s]+)>$/gm) ? '#set heading(numbering: "1.1")\n' : "";
  const formulas = isReferred(/\$ <([^<>\s]+)>/g) ? '#set math.equation(numbering: "(1)")\n' : "";
  return headings || formulas ? `${headings}${formulas}\n` : "";
}

/** `source` in Typst, as `{ text, failed }`, with how many formulas couldn't be read. */
export function latexToTypst(source) {
  source = source.replace(/\r\n?/g, "\n");
  const body = /\\begin\s*\{document\}([\s\S]*?)(?:\\end\s*\{document\}|$)/.exec(source);
  // The title is given before the document begins.
  const before = body ? withoutComments(source.slice(0, body.index), true) : "";
  const reader = new Reader(withoutComments(withOwnMacros(body ? body[1] : source, before)));
  let head = "";
  for (const name of ["title", "author", "date"]) {
    const given = new RegExp(`\\\\${name}(?=\\s*\\{)`, "y");
    for (let at = 0; (at = before.indexOf(`\\${name}`, at)) >= 0; at++) {
      const part = new Reader(before);
      part.at = at;
      if (part.take(given)) head += `${AROUND[name](reader.read(part.group()))}\n`;
    }
  }
  const typst = settle(`${head}${reader.text()}`).replace(AFTER_ITS_NAME, "$1$2[]");
  const text = aroundCode(`${numbering(typst)}${typst}`, (it) =>
    it.replace(/(?<![ \t])[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n"),
  );
  // The space around it is as it was.
  const [start] = /^\s*/.exec(source);
  const end = source.slice(source.trimEnd().length);
  return { text: `${start}${text.trim()}${text.trim() ? end : ""}`, failed: reader.failed };
}
