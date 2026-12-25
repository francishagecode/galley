/**
 * Commands of LaTeX that stand for others: the author's own (`\newcommand`), and those of
 * formulas that tex2typst has no name for.
 */

// More than this comes of commands that go around in circles, not of a document.
const MOST = 2_000_000;
const DEEPEST = 10;

/** Where the group that opens at `at` ends (after its "}"), or -1. */
function groupEnd(text, at) {
  if (text[at] !== "{") return -1;
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** What a command takes at `at`, as LaTeX does: a group, a command or a letter. */
function argument(text, at) {
  while (/\s/.test(text[at] ?? "")) at++;
  const end = groupEnd(text, at);
  if (end > 0) return { value: text.slice(at + 1, end - 1), end };
  const [value] = /^(?:\\(?:[a-zA-Z]+|.)|#\d|[^{}\\])/s.exec(text.slice(at, at + 60)) ?? [];
  return value ? { value, end: at + value.length } : null;
}

const DEFINITIONS =
  /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*(?:\{\s*\\([a-zA-Z]+)\s*\}|\\([a-zA-Z]+))\s*(?:\[(\d)\]\s*(?:\[([^\]]*)\])?\s*)?(?=\{)|\\DeclareMathOperator(\*?)\s*\{?\s*\\([a-zA-Z]+)\s*\}?\s*(?=\{)|\\def\s*\\([a-zA-Z]+)((?:#\d)*)\s*(?=\{)/g;

// What's read as what it's called, whatever it's made to look like.
const STAYS = new Set(
  "section subsection subsubsection chapter part paragraph item caption label ref cite title author date maketitle begin end emph footnote".split(" "), // prettier-ignore
);
const AS_IT_IS =
  /(\\begin\s*\{(?:verbatim|lstlisting|minted|alltt)\*?\}[^]*?(?:\\end\s*\{(?:verbatim|lstlisting|minted|alltt)\*?\}|$)|\\verb\*?(?:\|[^|\n]*\||\+[^+\n]*\+|![^!\n]*!))/;

/** `source` with the commands that it defines (also those `before` it) written out. */
export function withOwnMacros(source, before = "") {
  if (!/\\(?:(?:re)?newcommand|providecommand|def|Declare)/.test(before + source)) return source;
  const { macros } = ownMacros(before);
  // Code stays as it is, which is every other piece.
  const pieces = source.split(AS_IT_IS).map((piece, i) => {
    if (i % 2) return piece;
    const own = ownMacros(piece);
    for (const [name, macro] of own.macros) macros.set(name, macro);
    return own.source;
  });
  for (const name of macros.keys()) if (STAYS.has(name)) macros.delete(name);
  return pieces.map((piece, i) => (i % 2 ? piece : expand(piece, macros))).join("");
}

/**
 * Takes the commands that `source` defines out of it, as `{ source, macros }`: what each
 * is written as by its name, `{ body, takes, standard }`, where `standard` is what its first
 * argument is when none is given.
 */
function ownMacros(source) {
  const macros = new Map();
  let rest = "";
  let at = 0;
  for (const match of source.matchAll(DEFINITIONS)) {
    if (match.index < at) continue;
    const from = match.index + match[0].length;
    const end = groupEnd(source, from);
    const line = source.slice(source.lastIndexOf("\n", match.index - 1) + 1, match.index);
    if (end < 0 || /(?<!\\)%/.test(line)) continue;
    const [, braced, bare, takes, standard, star, operator, defined, params] = match;
    const body = source.slice(from + 1, end - 1).replace(/(?<!\\)%.*\n?[ \t]*/g, "");
    if (operator) macros.set(operator, { body: `\\operatorname${star}{${body}}`, takes: 0 });
    else {
      const count = Number(takes ?? 0) || (params?.length ?? 0) / 2;
      macros.set(braced ?? bare ?? defined, { body, takes: count, standard });
    }
    rest += source.slice(at, match.index);
    // Nothing is left of its line.
    at = line.trim() || source[end] !== "\n" ? end : end + 1;
  }
  return { source: rest + source.slice(at), macros };
}

/** `text` with what `macros` stand for in their place. */
function expand(text, macros, depth = 0, budget = { left: MOST }) {
  if (!macros.size || depth > DEEPEST) return text;
  const names = /\\(?:([a-zA-Z]+)[ \t]*|.)/gs;
  let out = "";
  let at = 0;
  for (let match; (match = names.exec(text)); ) {
    const macro = macros.get(match[1]);
    if (!macro) continue;
    const given = [];
    let end = match.index + match[0].length;
    if (macro.takes && macro.standard !== undefined) {
      const [bracket, value] = /^\s*\[([^\]]*)\]/.exec(text.slice(end, end + 500)) ?? ["", null];
      given.push(value ?? macro.standard);
      end += bracket.length;
    }
    while (given.length < macro.takes) {
      const next = argument(text, end);
      if (!next) break;
      given.push(next.value);
      end = next.end;
    }
    if (given.length < macro.takes) continue;
    const isSpaced = /\\xspace\s*$/.test(macro.body);
    if (isSpaced && !macro.takes) end = match.index + match[1].length + 1;
    // One that has its own name in it means what that was before.
    const others = new Map(macros);
    others.delete(match[1]);
    const inIt = given.map((it) => expand(it, macros, depth + 1, budget));
    let said = expand(macro.body.replace(/\\xspace\s*$/, ""), others, depth + 1, budget).replace(
      /#(\d)/g,
      (_, n) => inIt[n - 1] ?? "",
    );
    budget.left -= said.length + 1;
    if (budget.left < 0) return text;
    // The space that a command ends with is only there to end its name.
    if (!macro.takes && /\\[a-zA-Z]+$/.test(said)) said += " ";
    out += text.slice(at, match.index) + said;
    at = end;
    names.lastIndex = end;
  }
  return out + text.slice(at);
}

const macro = (takes, body) => ({ takes, body });
const all = (names, make) => names.split(" ").map((name) => [name, make(name)]);

// Typst's functions that have no command in tex2typst go through it inside of another one.
const CALLED = /hat\(op\("@(\w+)"\)\s*/g;
const viaHat = (name) => macro(1, `\\hat{\\operatorname{@${name}}{#1}}`);

const IN_FORMULAS = new Map([
  ...all("mbox hbox textnormal textrm textup textsf", () => macro(1, "\\text{#1}")),
  ["textbf", macro(1, "\\mathbf{\\text{#1}}")],
  ["textit", macro(1, "\\mathit{\\text{#1}}")],
  ["texttt", macro(1, "\\mathtt{\\text{#1}}")],
  ["bm", macro(1, "\\boldsymbol{#1}")],
  ["stackrel", macro(2, "\\overset{#1}{#2}")],
  ...all("mathbbm mathds", () => macro(1, "\\mathbb{#1}")),
  ...all("boxed smash mathnormal ensuremath", () => macro(1, "{#1}")),
  ...all("cfrac", () => macro(2, "\\frac{#1}{#2}")),
  ["xrightarrow", macro(1, "\\overset{#1}{\\longrightarrow}")],
  ["xleftarrow", macro(1, "\\overset{#1}{\\longleftarrow}")],
  // Typst has brackets grow by themselves.
  ...all(
    "big Big bigg Bigg bigl Bigl biggl Biggl bigr Bigr biggr Biggr bigm Bigm middle scriptstyle scriptscriptstyle displaystyle textstyle limits nolimits nonumber notag allowbreak small footnotesize scriptsize tiny large normalsize",
    () => macro(0, ""),
  ),
  ...all("vphantom color tag label", () => macro(1, "")),
  ...all("enspace thinspace hskip", () => macro(0, "\\,")),
  ["check", viaHat("caron")],
  ["widecheck", viaHat("caron")],
  ["breve", viaHat("breve")],
  ["acute", viaHat("acute")],
  ["grave", viaHat("grave")],
  ["mathring", viaHat("circle")],
  ...all("phantom hphantom", () => viaHat("hide")),
  ["bcancel", macro(1, "\\cancel{#1}")],
  ["underbar", macro(1, "\\underline{#1}")],
  ["lnot", macro(0, "\\neg")],
  ["impliedby", macro(0, "\\Longleftarrow")],
  ["lt", macro(0, "<")],
  ["gt", macro(0, ">")],
  ...all("argmax argmin", (name) =>
    macro(0, `\\operatorname*{${name.slice(0, 3)} ${name.slice(3)}}`),
  ),
  ...all("sgn tr Tr rank diag arcsinh arccosh arctanh sech csch", (name) =>
    macro(0, `\\operatorname{${name}}`),
  ),
  ["varlimsup", macro(0, "\\limsup")],
  ["varliminf", macro(0, "\\liminf")],
  // From the package "physics".
  ["abs", macro(1, "\\left|#1\\right|")],
  ["norm", macro(1, "\\left\\|#1\\right\\|")],
  ["qty", macro(1, "\\left(#1\\right)")],
  ["dv", macro(2, "\\frac{\\mathrm{d}#1}{\\mathrm{d}#2}")],
  ["pdv", macro(2, "\\frac{\\partial #1}{\\partial #2}")],
  ...Object.entries({
    ...{ wp: "℘", beth: "ℶ", square: "□", blacksquare: "■", Box: "□", Diamond: "◇", surd: "√" },
    ...{ digamma: "ϝ", amalg: "⨿", coloneqq: "≔", eqqcolon: "≕", bowtie: "⋈", degree: "°" },
  }).map(([name, sign]) => [name, macro(0, sign)]),
]);

/** A formula with the commands in it that tex2typst doesn't know written with others. */
export const forTex2typst = (tex) =>
  expand(tex, IN_FORMULAS)
    // The old way: the rest of the group is in it.
    .replace(/\\(cal|bf|rm|it|sf|tt)(?![a-zA-Z])\s*([^{}]*)(?=\}|$)/g, "\\math$1{$2}")
    // What's under or over nothing isn't so for what's before it.
    .replace(/\{\s*\}(?=\s*[_^])/g, "\\operatorname{@none}");

// What Typst called them before, and what stands alone.
const RENAMED = { alef: "aleph", "#LaTeX": '"LaTeX"', "#TeX": '"TeX"' };

/** `typst`, a formula, with the names that Typst has now, and no calls that aren't meant. */
function named(typst) {
  const text = typst
    .replace(/\b(dot|minus|times|plus)\.circle\b/g, "$1.o")
    .replace(/(?<![\w.])(?:alef|#LaTeX|#TeX)(?![a-zA-Z])/g, (it) => RENAMED[it])
    .replace(/#none(?=[_^])|op\("@none"\)/g, '""')
    .replace(/^(?=[_^])/, '""');
  // "in(a, b]" would be a call that never ends.
  const open = [];
  const spaces = [];
  for (const { 0: sign, index } of text.matchAll(/"(?:\\.|[^"\\])*"|\\.|[()[\]{}]/gs)) {
    if ("([{".includes(sign)) open.push({ sign, index });
    else if (")]}".includes(sign)) {
      const from = open.pop();
      if (from?.sign === "(" && sign !== ")") spaces.push(from.index);
    }
  }
  spaces.push(...open.filter(({ sign }) => sign === "(").map(({ index }) => index));
  let out = text;
  for (const at of spaces.sort((a, b) => b - a)) {
    if (/[\p{L}\p{N}]/u.test(out[at - 1] ?? "")) out = `${out.slice(0, at)} ${out.slice(at)}`;
  }
  return out;
}

/** What tex2typst made of it, with the calls that went through it as something else. */
export function fromTex2typst(typst) {
  let text = named(typst.replace(CALLED, "$1("));
  // That one isn't of formulas, and takes a formula with its "$"s.
  for (let at = text.length; (at = text.lastIndexOf("hide(", at - 1)) >= 0; ) {
    let depth = 0;
    const ends = [...text.slice(at).matchAll(/"(?:\\.|[^"\\])*"|\\.|[()]/g)].find(([sign]) => {
      if (sign === "(") depth++;
      return sign === ")" && --depth === 0;
    });
    if (!ends) break;
    const end = at + ends.index;
    text = `${text.slice(0, at)}#hide($${text.slice(at + 5, end)}$)${text.slice(end + 1)}`;
    if (at === 0) break;
  }
  return text;
}
