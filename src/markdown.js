// Markdown, as Typst. What's copied out of a chat, a notes app or a README tends to
// be Markdown, with the math in LaTeX; this makes the Typst of it that one would
// have written by hand.

/** Whether `text` is likely Markdown, and wouldn't be the same as Typst anyway. */
export function looksLikeMarkdown(text) {
  if (/^#(?:set|let|show|import|include|[a-z]+[[(])/m.test(text) || /^=+ \S/m.test(text)) {
    return false;
  }
  return (
    /^#{1,6} +\S/m.test(text) ||
    /(?:^|[^\w*\\])\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*/m.test(text) ||
    /\[[^\]\n]+\]\((?:https?:|mailto:|[./#\w-])[^)\s]*\)/.test(text) ||
    TABLE_RULE.test(text) ||
    /^> \S/m.test(text) ||
    /\\\(.+?\\\)|\\\[[\s\S]+?\\\]|\$[^$\n]*\\[a-z]+[^$\n]*\$/.test(text)
  );
}

const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/m;
const ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;
const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*).*$/;
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;

/** The Typst for a text in Markdown, with its headings `under` levels down. */
export function fromMarkdown(source, { under = 0 } = {}) {
  const links = new Map();
  const notes = new Map();
  const lines = source
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => {
      const note = /^ {0,3}\[\^([^\]]+)\]:\s*(.*)$/.exec(line);
      if (note) notes.set(note[1], note[2]);
      const link = !note && /^ {0,3}\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s+["'(].*)?$/.exec(line);
      if (link) links.set(link[1].toLowerCase(), link[2]);
      return !note && !link;
    });
  return blocks(lines, { links, notes, under }).join("\n").replace(/\n+$/, "\n");
}

function blocks(lines, refs) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent, marks, language] = fence;
      const end = lines.findIndex(
        (each, j) => j > i && each.trim().startsWith(marks) && !each.trim().slice(marks.length),
      );
      const code = lines.slice(i + 1, end < 0 ? undefined : end);
      const quotes = "`".repeat(Math.max(3, longestRun(code.join("\n")) + 1));
      out.push(`${indent}${quotes}${language}`, ...code, `${indent}${quotes}`);
      i = end < 0 ? lines.length : end;
      continue;
    }

    // Math on lines of its own: $$ … $$ or \[ … \].
    const math = /^\s*(\$\$|\\\[)(.*)$/.exec(line);
    if (math) {
      const close = math[1] === "$$" ? "$$" : "\\]";
      const body = [];
      let j = i;
      let rest = math[2];
      while (!rest.includes(close) && j + 1 < lines.length) {
        body.push(rest);
        rest = lines[++j];
      }
      if (rest.includes(close)) {
        body.push(rest.slice(0, rest.indexOf(close)));
        const after = rest.slice(rest.indexOf(close) + 2).trim();
        out.push(`$ ${fromLatex(body.join("\n").trim())} $${after && ` ${inline(after, refs)}`}`);
        i = j;
        continue;
      }
    }

    if (/^ {0,3}>/.test(line)) {
      const quoted = [];
      for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) {
        quoted.push(lines[i].replace(/^ {0,3}> ?/, ""));
      }
      i--;
      const inside = blocks(quoted, refs).map((each) => each && `  ${each}`);
      out.push("#quote(block: true)[", ...inside, "]");
      continue;
    }

    if (line.includes("|") && TABLE_RULE.test(lines[i + 1] ?? "")) {
      const rows = [cells(line)];
      const rule = cells(lines[i + 1]);
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      i--;
      out.push(...table(rows, rule, refs));
      continue;
    }

    const heading = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (heading) {
      out.push(`${"=".repeat(heading[1].length + refs.under)} ${unbold(inline(heading[2], refs))}`);
      continue;
    }
    const under =
      line.trim() && !ITEM.test(line) && /^ {0,3}(=+|-{2,})\s*$/.exec(lines[i + 1] ?? "");
    if (under) {
      out.push(
        `${"=".repeat((under[1][0] === "=" ? 1 : 2) + refs.under)} ${unbold(inline(line.trim(), refs))}`,
      );
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push("#line(length: 100%)");
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      const [, indent, , number, text] = item;
      const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
      const mark = number ? `${number}.` : "-";
      const box = task ? (task[1] === " " ? "☐ " : "☑ ") : "";
      out.push(`${indent}${mark} ${box}${inline((task ? task[2] : text).trim(), refs)}`);
      continue;
    }

    const indent = /^\s*/.exec(line)[0];
    // Two spaces at the end, or a backslash, are a line break.
    const breaks = lines[i + 1]?.trim() && /(?: {2,}|\\)$/.test(line);
    const text = inline(line.trim().replace(/\\$/, ""), refs);
    // What was plain text there may be a list or a heading here.
    out.push(indent + text.replace(/^([=/+-]+)(?=\s|$)/, "\\$1") + (breaks ? " \\" : ""));
  }
  return out;
}

const longestRun = (text) => Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
const unbold = (text) => /^\*([^*]+)\*$/.exec(text)?.[1] ?? text;

function cells(line) {
  const text = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(^|[^\\])\|$/, "$1");
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));
}

function table(rows, rule, refs) {
  const columns = rule.length;
  const align = rule.map((cell) =>
    /^:-+:$/.test(cell) ? "center" : /-:$/.test(cell) ? "right" : "left",
  );
  const row = (each) =>
    Array.from({ length: columns }, (_, i) => `[${inline(each[i] ?? "", refs)}]`).join(", ");
  return [
    "#table(",
    `  columns: ${columns},`,
    ...(align.some((side) => side !== "left") ? [`  align: (${align.join(", ")},),`] : []),
    `  table.header(${row(rows[0])}),`,
    ...rows.slice(1).map((each) => `  ${row(each)},`),
    ")",
  ];
}

/* ---------------------------------------------------------------------
   Within a line
   --------------------------------------------------------------------- */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "~" };
const string = (text) => `"${text.replace(/["\\]/g, "\\$&")}"`;
const escape = (text) =>
  text
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name) => ENTITIES[name])
    .replace(/[\\#$@*_`~[\]]|<(?=[\p{L}_])|\/(?=[/*])/gu, "\\$&");

function inline(text, refs) {
  // What's done is kept out of the way of what's still to do, as numbers in a
  // character nobody types.
  const done = [];
  const keep = (typst) => `\uE000${done.push(typst) - 1}\uE001`;
  const restore = (each) => {
    let out = each;
    while (/\uE000/.test(out)) out = out.replace(/\uE000(\d+)\uE001/g, (_, i) => done[i]);
    return out;
  };

  let out = text
    .replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (_, marks, code) =>
      keep(marks.length === 1 ? `\`${code}\`` : `#raw(${string(code.trim())})`),
    )
    .replace(/\\\((.+?)\\\)/g, (_, tex) => keep(`$${fromLatex(tex.trim())}$`))
    .replace(/\$\$(.+?)\$\$/g, (_, tex) => keep(`$${fromLatex(tex.trim())}$`))
    // Money isn't math: "$5 and $10".
    .replace(
      /(^|[^\\\w$])\$(?=\S)([^$]*[^\s\\$])\$(?![\d\w])/g,
      (_, before, tex) => before + keep(`$${fromLatex(tex)}$`),
    )
    .replace(/\\([!-/:-@[-`{-~])/g, (_, c) => keep(escape(c)))
    .replace(/<br\s*\/?>/gi, () => keep(" \\ "))
    .replace(/\[\^([^\]]+)\]/g, (whole, name) =>
      refs.notes.has(name) ? keep(`#footnote[${inline(refs.notes.get(name), refs)}]`) : whole,
    )
    .replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g, (_, alt, src) =>
      keep(image(alt, src)),
    )
    .replace(
      /\[((?:[^[\]]|\[[^\]]*\])+)\]\(\s*<?((?:[^()\s>]|\([^()\s]*\))+)>?(?:\s+["'][^)]*["'])?\s*\)/g,
      (_, label, url) => keep(link(url, label, refs)),
    )
    .replace(/\[([^\]]+)\]\[([^\]]*)\]/g, (whole, label, ref) => {
      const url = refs.links.get((ref || label).toLowerCase());
      return url ? keep(link(url, label, refs)) : whole;
    })
    .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, (_, url) => keep(url))
    .replace(/https?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?'"*_]/g, (url) => keep(url));

  // Bold, italic and struck through; inside a word Typst needs the function.
  const mark = (pattern, sign, name) => {
    out = out.replace(pattern, (whole, inner, at, all) => {
      const word = /[\p{L}\p{N}]/u;
      const inWord = word.test(all[at - 1] ?? "") || word.test(all[at + whole.length] ?? "");
      if (sign && !inWord) return keep(sign) + inner + keep(sign);
      return keep(`#${name}[`) + inner + keep("]");
    });
  };
  out = out.replace(/\*\*\*(?=\S)([^*]+?)(?<=\S)\*\*\*/g, "**_$1_**");
  mark(/\*\*(?=\S)((?:[^*]|\*(?!\*))+?)(?<=\S)\*\*(?!\*)/g, "*", "strong");
  mark(/(?<![\p{L}\p{N}])__(?=\S)([^_]+?)(?<=\S)__(?![\p{L}\p{N}])/gu, "*", "strong");
  mark(/\*(?=\S)([^*]+?)(?<=\S)\*/g, "_", "emph");
  mark(/(?<![\p{L}\p{N}])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}])/gu, "_", "emph");
  mark(/~~(?=\S)([^~]+?)(?<=\S)~~/g, null, "strike");
  return restore(escape(out));
}

function link(url, label, refs) {
  const text = inline(label, refs);
  return url === label ? url : `#link(${string(url)})[${text}]`;
}

function image(alt, src) {
  if (/^[a-z]+:/i.test(src)) return `#link(${string(src)})[${escape(alt || src)}]`;
  const call = `image(${string(src)})`;
  return alt ? `#figure(${call}, caption: [${escape(alt)}])` : `#${call}`;
}

/* ---------------------------------------------------------------------
   Math
   --------------------------------------------------------------------- */

// Commands that are called something else in Typst. Others keep their name:
// \alpha is `alpha`, \sum is `sum`.
const NAMES = {
  "cdot": "dot", "times": "times", "div": "div", "pm": "plus.minus", "mp": "minus.plus",
  "leq": "<=", "le": "<=", "geq": ">=", "ge": ">=", "neq": "!=", "ne": "!=", "ll": "<<", "gg": ">>",
  "approx": "approx", "equiv": "equiv", "sim": "tilde.op", "simeq": "tilde.eq", "cong": "tilde.equiv", "propto": "prop",
  "to": "->", "rightarrow": "->", "longrightarrow": "-->", "leftarrow": "<-", "gets": "<-", "leftrightarrow": "<->",
  "Rightarrow": "=>", "implies": "==>", "Longrightarrow": "==>", "Leftarrow": "arrow.l.double", "Leftrightarrow": "<=>", "iff": "<==>", "mapsto": "|->", "uparrow": "arrow.t", "downarrow": "arrow.b",
  "infty": "infinity", "int": "integral", "iint": "integral.double", "iiint": "integral.triple", "oint": "integral.cont", "prod": "product",
  "in": "in", "notin": "in.not", "nexists": "exists.not", "imath": "dotless.i", "jmath": "dotless.j", "bmod": "mod", "ni": "in.rev", "subset": "subset", "subseteq": "subset.eq", "supset": "supset", "supseteq": "supset.eq",
  "cup": "union", "cap": "inter", "bigcup": "union.big", "bigcap": "inter.big", "setminus": "without", "emptyset": "emptyset", "varnothing": "emptyset",
  "land": "and", "wedge": "and", "lor": "or", "vee": "or", "neg": "not", "lnot": "not", "oplus": "plus.o", "otimes": "times.o",
  "ldots": "...", "dots": "...", "cdots": "dots.c", "vdots": "dots.v", "ddots": "dots.down",
  "langle": "chevron.l", "rangle": "chevron.r", "lfloor": "floor.l", "rfloor": "floor.r", "lceil": "ceil.l", "rceil": "ceil.r", "lvert": "|", "rvert": "|", "mid": "|", "vert": "|", "|": "||", "Vert": "||", "lVert": "||", "rVert": "||", "parallel": "parallel", "perp": "perp",
  "epsilon": "epsilon.alt", "varepsilon": "epsilon", "phi": "phi.alt", "varphi": "phi", "vartheta": "theta.alt", "varrho": "rho.alt", "varsigma": "sigma.alt",
  "ell": "ell", "hbar": "planck", "Re": "Re", "Im": "Im", "aleph": "aleph", "circ": "compose", "bullet": "bullet", "star": "star", "ast": "ast", "dagger": "dagger", "prime": "prime", "therefore": "therefore", "because": "because", "degree": "degree", "angle": "angle",
  "quad": "quad", "qquad": "wide", ",": "thin", ";": "med", ":": "med", " ": "space", "!": "",
  "{": "{", "}": "}", "%": "%", "&": "\\&", "#": "\\#", "$": "\\$", "_": "\\_", "\\": "\\",
}; // prettier-ignore

// Commands with an argument, or two.
const CALLS = {
  frac: 2, dfrac: 2, tfrac: 2, binom: 2, sqrt: 1, text: 1, textbf: 1, textit: 1, mathrm: 1, operatorname: 1,
  mathbf: 1, boldsymbol: 1, bm: 1, mathbb: 1, mathcal: 1, mathfrak: 1, mathit: 1, mathsf: 1,
  hat: 1, widehat: 1, bar: 1, overline: 1, underline: 1, vec: 1, tilde: 1, widetilde: 1, dot: 1, ddot: 1,
  overbrace: 1, underbrace: 1, overset: 2, underset: 2, stackrel: 2, boxed: 1, pmod: 1,
}; // prettier-ignore

const FUNCTIONS = {
  binom: "binom", sqrt: "sqrt", mathbf: "bold", boldsymbol: "bold", bm: "bold", textbf: "bold", mathcal: "cal", mathfrak: "frak", mathit: "italic", mathsf: "sans",
  hat: "hat", widehat: "hat", bar: "macron", overline: "overline", underline: "underline", vec: "arrow", tilde: "tilde", widetilde: "tilde", dot: "dot", ddot: "dot.double",
  overbrace: "overbrace", underbrace: "underbrace",
}; // prettier-ignore

const MATRICES = { matrix: "#none", pmatrix: '"("', bmatrix: '"["', Bmatrix: '"{"', vmatrix: '"|"', Vmatrix: '"‖"' }; // prettier-ignore

/** The Typst for a formula in LaTeX, without its dollars. */
export function fromLatex(tex) {
  let at = 0;

  const space = () => {
    while (/\s/.test(tex[at] ?? "")) at++;
  };

  /** The name after a backslash. */
  function command() {
    const name = /^[a-zA-Z]+\*?|^[\s\S]/.exec(tex.slice(at))?.[0] ?? "";
    at += name.length;
    return name.replace(/\*$/, "");
  }

  /** What's in the braces ahead, unread; or the one token there is. */
  function group() {
    space();
    if (tex[at] === "\\") {
      const from = at++;
      const name = command();
      for (let i = CALLS[name] ?? 0; i > 0; i--) group();
      return tex.slice(from, at);
    }
    if (tex[at] !== "{") return tex[at++] ?? "";
    let depth = 0;
    const from = at + 1;
    for (; at < tex.length; at++) {
      if (tex[at] === "\\") at++;
      else if (tex[at] === "{") depth++;
      else if (tex[at] === "}" && --depth === 0) break;
    }
    return tex.slice(from, at++);
  }

  const words = [];
  const say = (word) => word && words.push(word);
  // `ab` is a name in Typst and two variables in LaTeX; commas part arguments.
  const argument = (text) => fromLatex(text).replace(/[,;]/g, (c) => `\\${c}`);
  const isSimple = (text) => /^(?:[\p{L}\p{N}]|\d+|[a-zA-Z.]+)$/u.test(text);

  while (at < tex.length) {
    const c = tex[at++];
    if (/\s/.test(c)) continue;
    if (c === "^" || c === "_") {
      const inside = fromLatex(group());
      const script = isSimple(inside) ? inside : `(${inside})`;
      words.push(`${words.pop() ?? '""'}${c}${script}`);
    } else if (c === "{") {
      at--;
      say(fromLatex(group()));
    } else if (/\d/.test(c)) {
      const number = /^[\d.]*\d|^/.exec(tex.slice(at))[0];
      at += number.length;
      say(c + number);
    } else if (c === ":" && tex[at] === "=") say((at++, ":="));
    else if (c === "&") say("&");
    else if (c === "~") say("space");
    else if (c === "/") say("\\/");
    else if (c === "'") words.push(`${words.pop() ?? ""}'`);
    else if (c === '"' || c === "#" || c === "$" || c === "@") say(`\\${c}`);
    else if (c !== "\\") say(c);
    else {
      const name = command();
      if (name === "left" || name === "right" || /^[bB]igg?[lrm]?$/.test(name)) {
        space();
        if (tex[at] === ".") at++;
      } else if (name === "begin") {
        const kind = group().replace("*", "");
        const end = tex.indexOf(`\\end{${kind}`, at);
        let body = tex.slice(at, end < 0 ? undefined : end);
        at = end < 0 ? tex.length : tex.indexOf("}", end + 5) + 1;
        if (kind === "array") body = body.replace(/^\s*\{[^}]*\}/, "");
        say(environment(kind, body));
      } else if (name === "limits" || name === "nolimits" || name === "displaystyle") continue;
      else if (name === "sqrt" && tex[at] === "[") {
        const end = tex.indexOf("]", at);
        const index = tex.slice(at + 1, end);
        at = end + 1;
        say(`root(${argument(index)}, ${argument(group())})`);
      } else if (name in CALLS) {
        const args = Array.from({ length: CALLS[name] }, group);
        say(call(name, args));
      } else say(name in NAMES ? NAMES[name] : name);
    }
  }

  function call(name, [first, second]) {
    if (/frac$/.test(name)) {
      const part = (text) => {
        const typst = fromLatex(text);
        return isSimple(typst) ? typst : `(${typst})`;
      };
      return `${part(first)}/${part(second)}`;
    }
    if (name === "text" || name === "textit") return string(first);
    if (name === "mathrm" || name === "operatorname") {
      return /^[a-zA-Z]{2,}$/.test(first) ? `op(${string(first)})` : `upright(${argument(first)})`;
    }
    if (name === "mathbb") return /^[A-Z]$/.test(first) ? first + first : `bb(${argument(first)})`;
    if (name === "boxed") return `#box(stroke: 0.5pt, inset: 4pt)[$${fromLatex(first)}$]`;
    if (name === "pmod") return `(mod ${fromLatex(first)})`;
    if (name === "overset" || name === "stackrel") return `limits(${argument(second)})^(${fromLatex(first)})`; // prettier-ignore
    if (name === "underset") return `limits(${argument(second)})_(${fromLatex(first)})`;
    if (name === "binom") return `binom(${argument(first)}, ${argument(second)})`;
    return `${FUNCTIONS[name]}(${argument(first)})`;
  }

  function environment(kind, body) {
    const rows = body.split(/\\\\(?:\[[^\]]*\])?/).filter((row) => row.trim());
    if (kind === "cases") {
      const lines = rows.map((row) => row.split("&").map(argument).join(" & "));
      return `cases(${lines.join(", ")})`;
    }
    if (kind in MATRICES || kind === "array") {
      const lines = rows.map((row) => row.split("&").map(argument).join(", "));
      return `mat(delim: ${MATRICES[kind] ?? "#none"}, ${lines.join("; ")})`;
    }
    return rows.map((row) => fromLatex(row)).join(" \\\n  "); // aligned, gathered, split
  }

  return join(words);
}

/** Puts spaces where they're needed, or read well, and not elsewhere. */
function join(words) {
  let out = "";
  for (const word of words) {
    const tight = !out || /[([|]$/.test(out) || /^(?:[)\],;.!]|\|$)/.test(word) || (/^[([]$/.test(word) && /(?:(?:^|[^\p{L}])\p{L}'*|"\))$/u.test(out)); // prettier-ignore
    out += (tight ? "" : " ") + word;
  }
  return out;
}
