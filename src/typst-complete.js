import { snippetCompletion } from "@codemirror/autocomplete";
import { modeAt } from "./typst-language.js";
import { fuzzyScore } from "./ui.js";

// What can be written at the cursor. The engine knows best (see language.js):
// the document's own functions, its labels, a function's parameters. The lists
// here are what's offered when it's busy, and the snippets for common things.

// Functions/elements invoked with `#name(...)` or `#name[...]` in markup,
// and as bare `name(...)` in code blocks.
const FUNCTIONS = [
  // Structure
  ["heading", "heading(level: ${1:1})[${2:Title}]", "Section heading"],
  ["text", "text(size: ${1:12pt})[${2:body}]", "Set text properties"],
  ["par", "par(leading: ${1:0.65em})[${2:body}]", "Paragraph"],
  ["set", "set ${1:text}(${2:})", "Set style rule"],
  ["show", "show ${1:heading}: ${2:it} => ${3:it}", "Show rule"],
  ["let", "let ${1:name} = ${2:value}", "Define binding"],
  ["import", 'import "${1:file.typ}": ${2:*}', "Import module"],
  ["include", 'include "${1:file.typ}"', "Include file"],

  // Blocks
  ["page", 'page(paper: "${1:a4}")[${2:body}]', "Page settings"],
  ["box", "box[${1:body}]", "Inline container"],
  ["block", "block[${1:body}]", "Block container"],
  ["pad", "pad(x: ${1:1em}, y: ${2:1em})[${3:body}]", "Padding"],
  ["align", "align(${1:center})[${2:body}]", "Alignment"],
  ["columns", "columns(${1:2})[${2:body}]", "Multi-column"],
  ["stack", "stack(dir: ${1:ltr})[${2:body}]", "Stack content"],
  ["grid", "grid(\n  columns: (${1:1fr, 1fr}),\n  ${2:content}\n)", "Grid layout"],
  ["place", "place(${1:top + left})[${2:body}]", "Absolute placement"],
  ["hide", "hide[${1:body}]", "Hide content"],
  ["repeat", "repeat[${1:body}]", "Repeat content"],

  // Inline formatting
  ["strong", "strong[${1:body}]", "Bold"],
  ["emph", "emph[${1:body}]", "Italic"],
  ["underline", "underline[${1:body}]", "Underline"],
  ["strike", "strike[${1:body}]", "Strikethrough"],
  ["smallcaps", "smallcaps[${1:body}]", "Small caps"],
  ["sub", "sub[${1:body}]", "Subscript"],
  ["super", "super[${1:body}]", "Superscript"],
  ["highlight", "highlight[${1:body}]", "Highlight"],
  ["raw", 'raw("${1:code}", lang: "${2:rust}")', "Raw text"],
  ["quote", "quote(block: ${1:true})[${2:body}]", "Quotation"],

  // Lists
  ["list", "list[${1:item}]", "Bullet list"],
  ["enum", "enum[${1:item}]", "Numbered list"],
  ["terms", "terms(terms.item[${1:term}][${2:description}])", "Term list"],

  // Refs & navigation
  ["label", 'label("${1:name}")', "Label"],
  ["ref", "ref(<${1:name}>)", "Reference"],
  ["link", 'link("${1:https://}")[${2:text}]', "Hyperlink"],
  ["footnote", "footnote[${1:body}]", "Footnote"],
  ["cite", "cite(<${1:key}>)", "Citation"],
  ["bibliography", 'bibliography("${1:refs.bib}")', "Bibliography"],
  ["outline", "outline()", "Table of contents"],
  ["title", "title[${1:Title}]", "Document title"],

  // Layout breaks
  ["pagebreak", "pagebreak()", "Page break"],
  ["colbreak", "colbreak()", "Column break"],
  ["linebreak", "linebreak()", "Line break"],
  ["parbreak", "parbreak()", "Paragraph break"],
  ["divider", "divider()", "Thematic break"],

  // Embeds
  ["image", 'image("${1:path}")', "Image"],
  ["figure", "figure(\n  ${1:content},\n  caption: [${2:caption}],\n)", "Figure"],
  [
    "table",
    "table(\n  columns: ${1:2},\n  [${2:H1}], [${3:H2}],\n  [${4:a}], [${5:b}],\n)",
    "Table",
  ],
  ["line", "line(length: ${1:100%})", "Line"],
  ["rect", "rect(width: ${1:2cm}, height: ${2:1cm})", "Rectangle"],
  ["circle", "circle(radius: ${1:1cm})", "Circle"],
  ["ellipse", "ellipse(width: ${1:2cm}, height: ${2:1cm})", "Ellipse"],
  ["polygon", "polygon(${1:(0pt, 0pt), (1cm, 0pt), (0pt, 1cm)})", "Polygon"],
  [
    "curve",
    "curve(\n  curve.move((${1:0pt}, ${2:0pt})),\n  curve.line((${3:1cm}, ${4:1cm})),\n)",
    "Curve (lines and Béziers)",
  ],

  // Math (in code position)
  ["math.equation", "math.equation(${1:body})", "Math equation"],

  // State / metadata
  ["counter", 'counter("${1:name}")', "Counter"],
  ["state", 'state("${1:name}", ${2:initial})', "State"],
  ["context", "context ${1:counter(page).get().first()}", "Contextual content"],
  ["locate", "context locate(<${1:label}>).page()", "Page of a label"],
  ["query", "query(${1:selector})", "Query"],
  ["measure", "measure(${1:content})", "Measure"],

  // Utility
  ["lorem", "lorem(${1:50})", "Lorem ipsum"],
  ["repr", "repr(${1:value})", "Debug repr"],
  ["eval", 'eval("${1:expr}")', "Evaluate"],
  ["read", 'read("${1:file}")', "Read file"],

  // Bundle export: several output files from one project
  ["document", 'document("${1:index.html}")[${2:body}]', "Output document (bundle)"],
  ["asset", 'asset("${1:styles.css}", read("${2:styles.css}"))', "Output asset (bundle)"],
];

// Math-mode shortcuts: typed as bare identifiers between `$...$`. Typst
// already resolves most of these on its own, but offering them in the
// completion popup makes them discoverable.
const MATH_SYMBOLS = [
  // Greek lower
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "zeta",
  "eta",
  "theta",
  "iota",
  "kappa",
  "lambda",
  "mu",
  "nu",
  "xi",
  "omicron",
  "pi",
  "rho",
  "sigma",
  "tau",
  "upsilon",
  "phi",
  "chi",
  "psi",
  "omega",
  // Greek upper
  "Alpha",
  "Beta",
  "Gamma",
  "Delta",
  "Epsilon",
  "Zeta",
  "Eta",
  "Theta",
  "Iota",
  "Kappa",
  "Lambda",
  "Mu",
  "Nu",
  "Xi",
  "Omicron",
  "Pi",
  "Rho",
  "Sigma",
  "Tau",
  "Upsilon",
  "Phi",
  "Chi",
  "Psi",
  "Omega",
  // Operators & relations
  "plus.minus",
  "minus.plus",
  "times",
  "div",
  "dot",
  "ast",
  "star",
  "compose",
  "bullet",
  "plus.o",
  "minus.o",
  "times.o",
  "dot.o",
  "lt.eq",
  "gt.eq",
  "eq.not",
  "approx",
  "equiv",
  "prop",
  "tilde.op",
  "tilde.eq",
  "subset",
  "supset",
  "subset.eq",
  "supset.eq",
  "in",
  "in.not",
  "in.rev",
  "union",
  "inter",
  "without",
  "complement",
  // Big operators
  "sum",
  "product",
  "integral",
  "integral.double",
  "integral.triple",
  "integral.cont",
  "limits",
  "lim",
  "max",
  "min",
  "sup",
  "inf",
  // Calculus
  "dif",
  "partial",
  "nabla",
  // Arrows
  "arrow",
  "arrow.r",
  "arrow.l",
  "arrow.t",
  "arrow.b",
  "arrow.r.long",
  "arrow.l.long",
  "arrow.r.double",
  "arrow.l.double",
  "mapsto",
  // Constants & sets
  "infinity",
  "emptyset",
  "RR",
  "NN",
  "ZZ",
  "QQ",
  "CC",
  // Brackets / delimiters
  "lr",
  "abs",
  "norm",
  "floor",
  "ceil",
  "round",
  // Functions
  "sqrt",
  "root",
  "frac",
  "binom",
  "vec",
  "mat",
  "cases",
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "log",
  "ln",
  "exp",
  "det",
  "gcd",
  "lcm",
  "mod",
  // Style
  "bold",
  "italic",
  "upright",
  "cal",
  "frak",
  "mono",
  "bb",
  "hat",
  "tilde",
  "bar",
  "dot.double",
  "underbrace",
  "overbrace",
  "underline",
  "overline",
];

const MATH_SNIPPETS = [
  ["frac", "frac(${1:num}, ${2:den})", "Fraction"],
  ["sqrt", "sqrt(${1:x})", "Square root"],
  ["root", "root(${1:n}, ${2:x})", "n-th root"],
  ["sum", "sum_(${1:i=0})^(${2:n}) ${3:x_i}", "Summation"],
  ["product", "product_(${1:i=0})^(${2:n}) ${3:x_i}", "Product"],
  ["integral", "integral_(${1:a})^(${2:b}) ${3:f(x)} dif ${4:x}", "Integral"],
  ["lim", "lim_(${1:x -> 0}) ${2:f(x)}", "Limit"],
  ["binom", "binom(${1:n}, ${2:k})", "Binomial"],
  ["mat", "mat(\n  ${1:a}, ${2:b};\n  ${3:c}, ${4:d}\n)", "Matrix"],
  ["vec", "vec(${1:a}, ${2:b}, ${3:c})", "Column vector"],
  ["cases", "cases(\n  ${1:expr1} & ${2:cond1},\n  ${3:expr2} & ${4:cond2}\n)", "Cases"],
];

// Compile completion option arrays once.
const snippets = (rows) =>
  rows.map(([label, template, detail]) =>
    snippetCompletion(template, { label, detail, type: "function" }),
  );
const FUNCTION_OPTIONS = snippets(FUNCTIONS);
/** The names of Typst's functions, or most of them. */
export const FUNCTION_NAMES = FUNCTIONS.map(([label]) => label);
const MATH_SNIPPET_OPTIONS = snippets(MATH_SNIPPETS);
const MATH_SNIPPET_NAMES = new Set(MATH_SNIPPETS.map(([label]) => label));
const MATH_OPTIONS = [
  ...MATH_SNIPPET_OPTIONS,
  ...MATH_SYMBOLS.filter((s) => !MATH_SNIPPET_NAMES.has(s)).map((label) => ({
    label,
    type: "constant",
  })),
];

const WORD = /[\p{L}_][\p{L}\p{N}_-]*$/u;
const MATH_WORD = /\p{L}[\p{L}\p{N}]*(?:\.[\p{L}\p{N}]*)*$/u;

/**
 * What the text before `pos` is the start of, to tell what could complete it:
 * `{ kind, from }`, or null where nothing completes while typing. The kinds:
 *
 *   function  a name after `#`, or in code
 *   math      a name in math
 *   field     what follows a dot, in code or math
 *   ref       a label after `@`
 *   string    text in quotes in code: a path, a package or a font, say
 *   any       somewhere else, when completions were asked for
 */
export function completionPlace(state, pos, explicit = false) {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const mode = modeAt(state, pos);

  if (mode === "comment" || mode === "raw") return null;
  if (mode === "string") {
    const quote = before.lastIndexOf('"');
    return quote < 0 ? null : { kind: "string", from: line.from + quote };
  }
  const ref = /@[\p{L}\p{N}_:.-]*$/u.exec(before);
  if (ref && mode !== "code") return { kind: "ref", from: line.from + ref.index + 1 };

  const word = (mode === "math" ? MATH_WORD : WORD).exec(before);
  const from = line.from + (word ? word.index : before.length);
  const prior = before.charAt(from - line.from - 1);
  if (prior === "#") {
    return word || explicit ? { kind: "function", from } : null;
  }
  if (mode === "markup") return explicit ? { kind: "any", from } : null;
  if (prior === "." && !/\d\.$/.test(before)) return { kind: "field", from };
  if (mode === "math") return word || explicit ? { kind: "math", from } : null;
  return word ? { kind: "function", from } : explicit ? { kind: "any", from } : null;
}

const VALID = {
  function: /^[\p{L}\p{N}_-]*$/u,
  field: /^[\p{L}\p{N}_-]*$/u,
  math: /^[\p{L}\p{N}.]*$/u,
  ref: /^[\p{L}\p{N}_:.-]*$/u,
  string: /^"[^"]*$/,
};

/** The completions known without asking the engine, for a `completionPlace`. */
export function knownCompletions(place) {
  const options =
    place.kind === "math" ? MATH_OPTIONS : place.kind === "function" ? FUNCTION_OPTIONS : null;
  return options && { from: place.from, options, validFor: VALID[place.kind] };
}

const TYPES = {
  syntax: "keyword",
  func: "function",
  param: "property",
  path: "text",
  package: "namespace",
  font: "text",
  symbol: "constant",
};

/**
 * The engine's completions (see `complete` in engine/src/ide.rs) as CodeMirror
 * wants them. Where there's a snippet above for the same thing, that's what is
 * inserted, since it has the arguments one usually wants.
 */
export function engineCompletions({ from, options }, place) {
  if (!options.length) return null;
  const known = new Map((knownCompletions(place)?.options ?? []).map((o) => [o.label, o]));
  const seen = new Set();
  const list = [];
  for (const { kind, label, apply, detail, symbol } of options) {
    if (seen.has(label)) continue;
    seen.add(label);
    const same = from === place.from && kind === "func" ? known.get(label) : null;
    const type = TYPES[kind] ?? kind;
    if (same?.apply) {
      list.push({ ...same, type, info: detail ?? undefined });
      continue;
    }
    // A sentence goes beside the list; a value or a symbol fits in it.
    const sentence = kind === "syntax" || kind === "func" || kind === "type" || kind === "param";
    const option = {
      label,
      type,
      detail: symbol ?? (sentence ? undefined : (detail ?? undefined)),
      info: sentence ? (detail ?? undefined) : undefined,
      // Names in the document come before general syntax.
      boost: kind === "syntax" ? -1 : 0,
    };
    list.push(apply == null ? option : snippetCompletion(apply, option));
  }
  if (place.kind === "math") {
    // The engine lists what's after the last dot; whole names only fit if
    // there's none yet.
    if (from === place.from) for (const o of known.values()) if (!seen.has(o.label)) list.push(o);
    return { from, options: list, validFor: VALID.field };
  }
  if (place.kind === "ref") return labelCompletions(from, list, place.typed ?? "");
  return { from, options: list, validFor: VALID[place.kind] };
}

/** Labels are found by what they're on, or a source's title, as well. */
function labelCompletions(from, all, typed) {
  const filtered = (typed) => ({
    from,
    options: matchingLabels(all, typed),
    filter: false,
    getMatch: ({ label }) => {
      const at = label.toLowerCase().indexOf(typed.toLowerCase());
      return typed && at >= 0 ? [at, at + typed.length] : [];
    },
    update(_current, start, end, { state }) {
      const typed = state.sliceDoc(start, end);
      return VALID.ref.test(typed) ? { ...filtered(typed), from: start } : null;
    },
  });
  return filtered(typed);
}

/**
 * The `options` that fit what's typed, best first: labels that start with it,
 * have a part that does, or have it somewhere; then those whose text has words
 * that start with its parts; and labels with its letters in that order.
 */
export function matchingLabels(options, typed) {
  if (!typed) return options;
  const query = typed.toLowerCase();
  const parts = query.split(/[_:.-]+/).filter(Boolean);
  const rank = ({ label, detail }) => {
    const name = label.toLowerCase();
    if (name.startsWith(query)) return 0;
    const at = name.indexOf(query);
    if (at > 0) return /[_:.-]/.test(name[at - 1]) ? 1 : 2;
    const words = detail?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (parts.length && parts.every((part) => words.some((word) => word.startsWith(part))))
      return 3;
    return fuzzyScore(query, name) >= 0 ? 4 : Infinity;
  };
  const ranked = options.map((option) => [rank(option), option]).filter(([r]) => r < Infinity);
  return ranked.sort(([a], [b]) => a - b).map(([, option]) => option);
}
