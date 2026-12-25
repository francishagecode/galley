import {
  StreamLanguage,
  StringStream,
  HighlightStyle,
  foldService,
  indentService,
  matchBrackets,
  syntaxTree,
} from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { ViewPlugin, Decoration } from "@codemirror/view";
import { countColumn, RangeSetBuilder } from "@codemirror/state";

// A mode-aware Typst tokenizer, modelled on the lexer in typst-syntax.
//
// Typst has three syntactic modes (markup, code and math) that nest freely:
// `#` drops from markup or math into code, `[...]` goes back to markup, and
// `$...$` enters math. The parser state keeps a stack of frames, one per open
// mode, so a token is always read in the mode Typst itself would use.
//
// Frames:
//   markup  { t: "m", end: "]" | null, strong, emph, heading, term, depth, fresh }
//   code    { t: "c", end: ")" | "}" | null, embed: null | "atom" | "stmt", ... }
//   math    { t: "$" }
//
// An embedded expression (`#foo.bar(x)[y]`) gets a code frame with no closing
// delimiter. An "atom" frame ends as soon as the next character can't continue
// the expression; a "stmt" frame (`#let`, `#set`, `#if`, ...) runs to the end
// of the line or a `;`.

const IDENT = /^[\p{ID_Start}_][\p{ID_Continue}-]*/u;
const IDENT_START = /[\p{ID_Start}_]/u;
const MATH_IDENT = /^\p{ID_Start}(?:(?!_)\p{ID_Continue})*/u;
const LABEL = /^<[\p{L}\p{N}_:.-]+>/u;
const REF = /^@[\p{L}\p{N}_](?:[\p{L}\p{N}_:.-]*[\p{L}\p{N}_])?/u;
const NUMBER =
  /^(?:0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+|(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(?:pt|mm|cm|in|em|fr|deg|rad|%)?/;
const CODE_OPERATOR = /^(?:=>|==|!=|<=|>=|\+=|-=|\*=|\/=|\.\.|[+\-*/=<>])/;
const MATH_OPERATOR =
  /^(?:<==>|<=>|<->|-->|==>|<==|->|=>|<-|<=|>=|!=|:=|::=|=:|\.\.\.|\|\||\[\||\|\]|[+\-*/=<>!^_&'|~])/;
const KEYWORD_END = "(?![\\p{ID_Continue}-])";
const STMT_KEYWORD = new RegExp(
  `^(?:let|set|show|import|include|if|for|while|return)${KEYWORD_END}`,
  "u",
);
const CODE_KEYWORDS = new Set([
  "let",
  "set",
  "show",
  "import",
  "include",
  "if",
  "else",
  "for",
  "in",
  "while",
  "return",
  "break",
  "continue",
  "context",
  "as",
  "and",
  "or",
  "not",
]);
const CONSTANTS = new Set(["none", "auto", "true", "false"]);
const ELSE_AHEAD = new RegExp(`^\\s*else${KEYWORD_END}`, "u");

const markupFrame = (end) => ({
  t: "m",
  end,
  strong: false,
  emph: false,
  heading: false,
  term: false,
  depth: 0,
  fresh: end !== null,
});
const codeFrame = (end, embed = null) => ({
  t: "c",
  end,
  embed,
  want: false, // embedded atom: expecting a primary expression next
  skipSpace: false, // ... which may come after whitespace (`#context x`)
  dot: false, // last token was a `.` field access
  ctrl: false, // `#if` / `#for` / `#while`: body blocks may be followed by `else`
  pendingBody: false, // a control-flow body just closed
  selector: false, // next identifier follows `set` / `show`
});
const mathFrame = () => ({ t: "$" });

const top = (state) => state.stack[state.stack.length - 1];
const push = (state, frame) => state.stack.push(frame);
const pop = (state) => {
  if (state.stack.length > 1) state.stack.pop();
};
const rest = (stream) => stream.string.slice(stream.pos);
const isWordy = (ch) => !!ch && /[\p{L}\p{N}]/u.test(ch);

// --- Shared token readers -----------------------------------------------

function readBlockComment(stream, state) {
  while (!stream.eol()) {
    if (stream.match("/*")) state.comment++;
    else if (stream.match("*/")) {
      state.comment--;
      if (state.comment === 0) break;
    } else stream.next();
  }
  return "comment";
}

function readComment(stream, state) {
  if (stream.match("//")) {
    stream.skipToEnd();
    return "comment";
  }
  if (stream.match("/*")) {
    state.comment = 1;
    return readBlockComment(stream, state);
  }
  return undefined;
}

function readString(stream, state) {
  while (!stream.eol()) {
    const ch = stream.next();
    if (ch === "\\") {
      stream.next();
      continue;
    }
    if (ch === '"') {
      state.str = false;
      return "string";
    }
  }
  state.str = true; // Typst strings may span lines
  return "string";
}

function openRaw(stream, state) {
  const ticks = stream.match(/^`+/)[0].length;
  if (ticks === 2) return "rawDelim"; // `` is an empty raw span
  state.raw = ticks;
  state.rawLang = ticks >= 3 && !stream.eol() && !/\s/.test(stream.peek());
  return "rawDelim";
}

function readRaw(stream, state) {
  if (state.rawLang) {
    state.rawLang = false;
    if (stream.match(/^[\p{L}\p{N}_+#.-]+/u)) return "rawLang";
  }
  const fence = "`".repeat(state.raw);
  const idx = rest(stream).indexOf(fence);
  if (idx === 0) {
    stream.pos += fence.length;
    state.raw = 0;
    return "rawDelim";
  }
  if (idx > 0) stream.pos += idx;
  else stream.skipToEnd();
  return "raw";
}

// Pop frames up to and including the nearest one closed by `ch`, without
// crossing into a different mode. Returns false if nothing matches.
function closeFrame(state, ch, mode) {
  for (let i = state.stack.length - 1; i > 0; i--) {
    const f = state.stack[i];
    if (f.end === ch) {
      state.stack.length = i;
      return true;
    }
    if (f.t !== mode && f.end !== null) return false;
  }
  return false;
}

function identStyle(stream, f, inParens) {
  const next = stream.peek();
  if (next === "(" || next === "[") return "function";
  if (f.dot) return "property";
  if (inParens && /^\s*:(?!:)/.test(rest(stream))) return "property";
  return "variable";
}

// --- Embedded code (`#...`) ---------------------------------------------

// The start of an expression: called right after `#`, or after `context`.
function primary(stream, state, f) {
  if (f.skipSpace && stream.eatSpace()) return null;
  f.skipSpace = false;

  if (!f.dot && stream.match(STMT_KEYWORD)) {
    const kw = stream.current().replace(/^#/, "");
    f.embed = "stmt";
    f.want = false;
    f.ctrl = kw === "if" || kw === "for" || kw === "while";
    f.selector = kw === "set" || kw === "show";
    return "keyword";
  }
  const id = stream.match(IDENT, false);
  if (id) {
    const name = id[0];
    if (name === "context" && !f.dot) {
      stream.pos += name.length;
      f.skipSpace = true; // stay in `want`
      return "keyword";
    }
    stream.pos += name.length;
    f.want = false;
    if (!f.dot && CONSTANTS.has(name)) return "constant";
    if (!f.dot && (name === "break" || name === "continue")) return "keyword";
    const style = identStyle(stream, f, false);
    f.dot = false;
    return style;
  }

  const ch = stream.peek();
  f.want = false;
  if (ch === "(") return (stream.next(), push(state, codeFrame(")")), "punctuation");
  if (ch === "[") return (stream.next(), push(state, markupFrame("]")), "punctuation");
  if (ch === "{") return (stream.next(), push(state, codeFrame("}")), "punctuation");
  if (ch === "$") return (stream.next(), push(state, mathFrame()), "mathDelim");
  if (ch === '"') return (stream.next(), readString(stream, state));
  if (ch === "`") return openRaw(stream, state);
  if (stream.match(NUMBER)) return "number";

  // Nothing that can start an expression: the `#` stands alone.
  pop(state);
  return stream.current() ? null : undefined;
}

function embedStart(stream, state) {
  stream.next(); // '#'
  push(state, codeFrame(null, "atom"));
  const f = top(state);
  f.want = true;
  const style = primary(stream, state, f);
  return style === undefined ? null : style;
}

// Inside an "atom" embed after a complete primary: only `.field`, `(args)`
// and `[content]`, with no whitespace in between, continue the expression.
function atomContinue(stream, state, f) {
  const ch = stream.peek();
  if (ch === "." && IDENT_START.test(stream.string.charAt(stream.pos + 1))) {
    stream.next();
    f.want = true;
    f.dot = true;
    return "punctuation";
  }
  if (ch === "(") return (stream.next(), push(state, codeFrame(")")), "punctuation");
  if (ch === "[") return (stream.next(), push(state, markupFrame("]")), "punctuation");
  pop(state);
  return undefined;
}

// --- Code mode ----------------------------------------------------------

function codeToken(stream, state, f) {
  if (f.embed === "atom") {
    if (f.want) {
      const style = primary(stream, state, f);
      if (style !== undefined) return style;
      return token(stream, state);
    }
    const style = atomContinue(stream, state, f);
    return style === undefined ? token(stream, state) : style;
  }

  if (f.pendingBody) {
    const m = ELSE_AHEAD.exec(rest(stream));
    if (!m) {
      pop(state);
      return token(stream, state);
    }
    if (stream.eatSpace()) return null;
    stream.pos += 4;
    f.pendingBody = false;
    return "keyword";
  }

  if (stream.eatSpace()) return null;

  const comment = readComment(stream, state);
  if (comment) return comment;

  const ch = stream.peek();
  const selector = f.selector;
  f.selector = false;
  const dot = f.dot;
  f.dot = false;

  if (ch === '"') return (stream.next(), readString(stream, state));
  if (ch === "`") return openRaw(stream, state);
  if (ch === "<" && stream.match(LABEL)) return "label";
  if (/[\d.]/.test(ch) && stream.match(NUMBER)) return "number";

  const id = stream.match(IDENT);
  if (id) {
    const name = id[0];
    if (CONSTANTS.has(name)) return "constant";
    if (!dot && CODE_KEYWORDS.has(name)) {
      if (name === "set" || name === "show") f.selector = true;
      return "keyword";
    }
    f.dot = dot;
    const style = selector ? "function" : identStyle(stream, f, f.end === ")");
    f.dot = false;
    return style;
  }

  if (ch === "." && IDENT_START.test(stream.string.charAt(stream.pos + 1))) {
    stream.next();
    f.dot = true;
    return "punctuation";
  }

  const bodyOpens = f.embed === "stmt" && f.ctrl;
  switch (ch) {
    case "(":
      stream.next();
      push(state, codeFrame(")"));
      return "punctuation";
    case "{":
      stream.next();
      if (bodyOpens) f.pendingBody = true;
      push(state, codeFrame("}"));
      return "punctuation";
    case "[":
      stream.next();
      if (bodyOpens) f.pendingBody = true;
      push(state, markupFrame("]"));
      return "punctuation";
    case "$":
      stream.next();
      push(state, mathFrame());
      return "mathDelim";
    case ")":
    case "}":
    case "]":
      if (!closeFrame(state, ch, "c") && f.embed) {
        // `[#let x = 1]` in plain markup brackets: the bracket belongs to
        // the markup around this embedded expression, which ends here.
        for (let g = top(state); g.t === "c" && g.embed; g = top(state)) pop(state);
        return token(stream, state);
      }
      stream.next();
      return "punctuation";
    case ";":
      stream.next();
      if (f.embed) pop(state);
      return "punctuation";
    case ",":
    case ":":
      stream.next();
      return "punctuation";
  }

  if (stream.match(CODE_OPERATOR)) return "operator";
  stream.next();
  return null;
}

// --- Markup mode --------------------------------------------------------

function textStyle(f) {
  const parts = [];
  if (f.heading) parts.push("heading");
  if (f.strong || f.term) parts.push("strong");
  if (f.emph) parts.push("emph");
  return parts.length ? parts.join(" ") : null;
}

function readLink(stream) {
  const m = rest(stream).match(/^https?:\/\/[^\s<>"[\]{}]+/);
  if (!m) return false;
  let url = m[0];
  const unbalanced = (s) => s.split("(").length < s.split(")").length;
  while (/[.,;:!?'"]$/.test(url) || (url.endsWith(")") && unbalanced(url))) {
    url = url.slice(0, -1);
  }
  stream.pos += url.length;
  return true;
}

function markupToken(stream, state, f) {
  if (stream.eatSpace()) return textStyle(f);

  const atStart = f.fresh || /^\s*$/.test(stream.string.slice(0, stream.pos));
  f.fresh = false;

  if (atStart) {
    if (stream.match(/^=+(?=\s|$)/)) {
      f.heading = true;
      return "headingMark";
    }
    if (stream.match(/^(?:[-+]|\d+\.)(?=\s|$)/)) return "listMark";
    if (stream.match(/^\/(?=\s)/)) {
      f.term = true;
      return "listMark";
    }
  }

  const ch = stream.peek();

  if (ch === "\\") {
    stream.next();
    if (stream.eol() || /\s/.test(stream.peek())) return "escape"; // line break
    if (stream.match(/^u\{[0-9a-fA-F]*\}/)) return "escape";
    stream.next();
    return "escape";
  }

  if (ch === "/") {
    const comment = readComment(stream, state);
    if (comment) return comment;
  }
  if (ch === "h" && readLink(stream)) return "link";
  if (ch === "#") return embedStart(stream, state);
  if (ch === "$") {
    stream.next();
    push(state, mathFrame());
    return "mathDelim";
  }
  if (ch === "`") return openRaw(stream, state);
  if (ch === "<" && stream.match(LABEL)) return "label";
  if (ch === "@" && stream.match(REF)) return "ref";

  if (ch === "*" || ch === "_") {
    const prev = stream.string.charAt(stream.pos - 1);
    const next = stream.string.charAt(stream.pos + 1);
    stream.next();
    if (isWordy(prev) && isWordy(next)) return textStyle(f); // snake_case, 2*3
    if (ch === "*") {
      f.strong = !f.strong;
      return "strongMark";
    }
    f.emph = !f.emph;
    return "emphMark";
  }

  if (f.term && ch === ":") {
    stream.next();
    f.term = false;
    return "listMark";
  }

  if (ch === "[") {
    stream.next();
    f.depth++;
    return textStyle(f);
  }
  if (ch === "]") {
    stream.next();
    if (f.depth > 0) {
      f.depth--;
      return textStyle(f);
    }
    if (f.end === "]") {
      pop(state);
      return "punctuation";
    }
    return textStyle(f);
  }

  if (stream.match(/^(?:---|--|-\?|\.\.\.|~)/)) return "shorthand";

  if (!stream.match(/^[\p{L}\p{N}]+/u)) stream.next();
  return textStyle(f);
}

// --- Math mode ----------------------------------------------------------

function mathToken(stream, state) {
  if (stream.eatSpace()) return null;
  const ch = stream.peek();

  if (ch === "$") {
    stream.next();
    pop(state);
    return "mathDelim";
  }
  if (ch === "\\") {
    stream.next();
    if (!stream.eol() && !/\s/.test(stream.peek())) {
      if (!stream.match(/^u\{[0-9a-fA-F]*\}/)) stream.next();
    }
    return "escape";
  }
  if (ch === "/") {
    const comment = readComment(stream, state);
    if (comment) return comment;
  }
  if (ch === "#") return embedStart(stream, state);
  if (ch === '"') return (stream.next(), readString(stream, state));

  const id = stream.match(MATH_IDENT);
  if (id) {
    // Single letters are variables, even before `(`: `f(x)`, `n(n+1)`.
    if (id[0].length === 1 && !stream.match(/^\.\p{L}/u, false)) return "variable.math";
    stream.match(/^(?:\.\p{L}[\p{L}\p{N}]*)+/u);
    return stream.peek() === "(" ? "function.math" : "mathSymbol";
  }
  if (stream.match(/^\d+(?:\.\d+)?/)) return "number";
  if (stream.match(MATH_OPERATOR)) return "operator";
  stream.next();
  return "punctuation";
}

// --- Driver -------------------------------------------------------------

function paragraphBreak(state) {
  for (let f = top(state); f.t === "c" && f.embed; f = top(state)) pop(state);
  for (const f of state.stack) {
    if (f.t === "m") f.strong = f.emph = f.heading = f.term = false;
  }
}

function startOfLine(stream, state) {
  if (/^\s*$/.test(stream.string)) return paragraphBreak(state);
  // An embedded expression ends at the newline (an `#if` body may still be
  // followed by `else` on the next line).
  for (let f = top(state); f.t === "c" && f.embed; f = top(state)) {
    if (f.pendingBody && ELSE_AHEAD.test(stream.string)) break;
    pop(state);
  }
  for (const f of state.stack) {
    if (f.t !== "m") continue;
    if (f.heading) {
      f.heading = false;
      f.strong = false;
      f.emph = false;
    }
    f.term = false;
  }
}

function token(stream, state) {
  if (state.comment) return readBlockComment(stream, state);
  if (state.raw) return readRaw(stream, state);
  if (state.str) return readString(stream, state);
  const f = top(state);
  if (f.t === "c") return codeToken(stream, state, f);
  if (f.t === "$") return mathToken(stream, state);
  return markupToken(stream, state, f);
}

const typstStream = {
  name: "typst",

  startState() {
    return {
      stack: [markupFrame(null)],
      comment: 0, // nesting depth of /* */
      raw: 0, // backtick count of the open raw span
      rawLang: false,
      str: false,
    };
  },

  copyState(s) {
    return { ...s, stack: s.stack.map((f) => ({ ...f })) };
  },

  token(stream, state) {
    // Every token consumes text, so sol() holds only for a line's first one.
    if (stream.sol() && !state.comment && !state.raw && !state.str) {
      startOfLine(stream, state);
    }
    return token(stream, state);
  },

  // An empty line is a paragraph break: it ends embedded expressions and
  // any unclosed strong/emph.
  blankLine(state) {
    if (!state.comment && !state.raw && !state.str) paragraphBreak(state);
  },

  languageData: {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    // Not `'`, which in prose is an apostrophe.
    closeBrackets: { brackets: ["(", "[", "{", '"', "$"] },
  },

  tokenTable: {
    math: (tag) => tag, // the same colors as in code; see modeAt
    headingMark: t.special(t.heading),
    heading: t.heading,
    listMark: t.list,
    strongMark: t.special(t.strong),
    emphMark: t.special(t.emphasis),
    strong: t.strong,
    emph: t.emphasis,
    escape: t.escape,
    shorthand: t.contentSeparator,
    link: t.link,
    label: t.labelName,
    ref: t.atom,
    raw: t.monospace,
    rawDelim: t.special(t.string),
    rawLang: t.typeName,
    comment: t.comment,
    string: t.string,
    number: t.number,
    constant: t.bool,
    keyword: t.keyword,
    function: t.function(t.variableName),
    variable: t.variableName,
    property: t.propertyName,
    operator: t.operator,
    punctuation: t.punctuation,
    mathDelim: t.special(t.string),
    mathSymbol: t.atom,
  },
};

export const typstLanguage = StreamLanguage.define(typstStream);

// Token classes — actual colors live in styles.css under each theme so a
// single theme switch retints both the chrome and the editor.
export const typstHighlightStyle = HighlightStyle.define([
  { tag: t.heading, class: "tok-heading" },
  { tag: t.list, class: "tok-list" },
  { tag: t.strong, class: "tok-strong" },
  { tag: t.emphasis, class: "tok-emph" },
  { tag: t.special(t.strong), class: "tok-strong-mark" },
  { tag: t.special(t.emphasis), class: "tok-emph-mark" },
  { tag: t.escape, class: "tok-escape" },
  { tag: t.contentSeparator, class: "tok-shorthand" },
  { tag: t.monospace, class: "tok-raw" },
  { tag: t.special(t.string), class: "tok-raw-delim" },
  { tag: t.typeName, class: "tok-raw-lang" },
  { tag: t.string, class: "tok-string" },
  { tag: t.comment, class: "tok-comment" },
  { tag: t.function(t.variableName), class: "tok-function" },
  { tag: t.keyword, class: "tok-keyword" },
  { tag: t.labelName, class: "tok-label" },
  { tag: t.atom, class: "tok-atom" },
  { tag: t.bool, class: "tok-atom" },
  { tag: t.variableName, class: "tok-variable" },
  { tag: t.propertyName, class: "tok-property" },
  { tag: t.number, class: "tok-number" },
  { tag: t.operator, class: "tok-operator" },
  { tag: t.punctuation, class: "tok-punct" },
  { tag: t.link, class: "tok-link" },
]);

// Line decorations: scale heading lines, tag list lines, and tell how far what's
// wrapped of a line is to be indented. Markers stay visible. Lines are classified from
// the syntax tree, so a `= ` inside a raw block or a code argument is never mistaken for
// a heading.
const headingLineDecos = [1, 2, 3, 4, 5, 6].map((n) => Decoration.line({ class: `cm-h${n}` }));
const MOST_HANGING = 40; // columns, so that there's room for the text

// Those of lines that aren't headings, by class and columns: there are only a few.
const hangingDecos = new Map();

function hangingDeco(kind, columns) {
  const key = `${kind} ${columns}`;
  if (!hangingDecos.has(key)) {
    const attributes = { class: kind, style: `--hang: ${Math.min(columns, MOST_HANGING)}` };
    hangingDecos.set(key, Decoration.line({ attributes }));
  }
  return hangingDecos.get(key);
}

function buildLineDecorations(view) {
  const builder = new RangeSetBuilder();
  const { doc, tabSize } = view.state;
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const indent = /^\s*/.exec(line.text)[0].length;
      if (indent < line.length) {
        const start = line.from + indent;
        const node = tree.resolveInner(start, 1);
        const mark = node.from === start ? node.name : "";
        if (mark === "headingMark") {
          const level = Math.min(node.to - node.from, 6);
          builder.add(line.from, line.from, headingLineDecos[level - 1]);
        } else {
          const isItem = mark === "listMark";
          // What an item says starts after its marker and the space there.
          const marker = isItem ? /^\S+\s*/.exec(line.text.slice(indent))[0].length : 0;
          const isTerm = isItem && line.text.charAt(indent) === "/";
          const kind = isTerm ? "cm-list-line cm-term-line" : isItem ? "cm-list-line" : "";
          const start = countColumn(line.text, tabSize, indent);
          // Tabs go to stops that are counted from the text's edge, so that has to be one.
          const beyond = line.text.slice(0, indent).includes("\t") ? marker % tabSize : 0;
          const columns = start + marker - beyond;
          if (columns) builder.add(line.from, line.from, hangingDeco(`cm-hang ${kind}`, columns));
        }
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

export const typstWysiwygPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildLineDecorations(view);
    }
    update(u) {
      const { startState: before, state } = u;
      const isRead = syntaxTree(before) !== syntaxTree(state);
      if (u.docChanged || u.viewportChanged || isRead || before.tabSize !== state.tabSize) {
        this.decorations = buildLineDecorations(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

// CodeMirror calls "variable" and "property" by these names.
const CODE_TOKENS = new Set([
  ...["variableName", "propertyName", "function", "keyword", "constant", "punctuation"],
]);

/**
 * What's being written just before `pos`: "code", "math", "string", "comment",
 * "raw" or "markup", which is also the answer between two words of code.
 */
export function modeAt(state, pos) {
  const { name, from, to } = syntaxTree(state).resolveInner(pos, -1);
  if (name === "string") {
    const closed = to === pos && to - from > 1 && state.sliceDoc(pos - 1, pos) === '"';
    return closed ? "code" : "string";
  }
  if (name === "comment") return "comment";
  if (name.startsWith("raw")) return "raw";
  if (name === "mathSymbol" || name.endsWith(".math")) return "math";
  return CODE_TOKENS.has(name) ? "code" : "markup";
}

/**
 * The same for what would be written at `pos`, also where there's nothing yet:
 * after `#let x = ` it's "code". It reads the document up to there, so it's for
 * doing something once, not for every key.
 */
export function modeForInsert(state, pos) {
  const reading = typstStream.startState();
  const last = state.doc.lineAt(pos);
  let kind = null;
  const read = (text) => {
    if (!text) return typstStream.blankLine(reading);
    const stream = new StringStream(text, state.tabSize, 2);
    while (!stream.eol()) {
      stream.start = stream.pos;
      kind = typstStream.token(stream, reading);
    }
  };
  for (const line of state.doc.iterLines(1, last.number)) read(line);
  read(`${state.sliceDoc(last.from, pos)}x`); // something that could be in any of them
  if (kind === "comment" || kind === "string") return kind;
  if (kind?.startsWith("raw")) return "raw";
  return { m: "markup", c: "code", $: "math" }[top(reading).t];
}

/**
 * The headings of a document (its lines) that aren't inside of anything, each
 * `{ from, level }` with where its line starts. Reads all of it.
 */
export function topHeadings(lines) {
  const reading = typstStream.startState();
  const headings = [];
  let from = 0;
  for (const text of lines) {
    if (!text) typstStream.blankLine(reading);
    const mark = /^(\s*)(=+)(?=\s|$)/.exec(text);
    const stream = new StringStream(text, 2, 2);
    while (!stream.eol()) {
      stream.start = stream.pos;
      const kind = typstStream.token(stream, reading);
      const starts = kind === "headingMark" && stream.start === mark?.[1].length;
      if (starts && reading.stack.length === 1) headings.push({ from, level: mark[2].length });
    }
    from += text.length + 1;
  }
  return headings;
}

/** Whether what's at `pos` is defined somewhere: a name, a reference or an imported file. */
export function isName(state, pos) {
  const tree = syntaxTree(state);
  return [-1, 1].some((side) => {
    const { name, from, to } = tree.resolveInner(pos, side);
    if (name === "string") return /^"(@|.*\.typ"$)/.test(state.sliceDoc(from, to));
    return /^(variable|function|ref|mathSymbol)/.test(name);
  });
}

/** The level of the heading that starts on `line`, or 0. */
function headingLevel(state, line) {
  const indent = /^\s*/.exec(line.text)[0].length;
  const mark = /^=+(?=\s|$)/.exec(line.text.slice(indent))?.[0];
  if (!mark) return 0;
  const tree = syntaxTree(state);
  if (tree.length < line.to) return mark.length; // not parsed this far yet
  const node = tree.resolveInner(line.from + indent, 1);
  return node.name === "headingMark" ? node.to - node.from : 0;
}

// What folds: a section, up to the next heading of its level or above, and a
// bracket left open at the end of a line, up to the one that closes it.
export const typstFolding = foldService.of((state, from, to) => {
  const line = state.doc.lineAt(from);
  const level = headingLevel(state, line);
  if (level) {
    let last = line;
    for (let n = line.number + 1; n <= state.doc.lines; n++) {
      const next = state.doc.line(n);
      const other = headingLevel(state, next);
      if (other && other <= level) break;
      if (next.text.trim()) last = next;
    }
    return last.to > to ? { from: to, to: last.to } : null;
  }
  const open = /[([{]\s*$/.exec(line.text);
  if (!open) return null;
  const match = matchBrackets(state, line.from + open.index, 1, { maxScanDistance: 20000 });
  if (!match?.matched || match.end.from <= to) return null;
  return { from: line.from + open.index + 1, to: match.end.from };
});

/** After Enter behind an opening bracket of code, a line goes in one step. */
export const typstIndent = indentService.of((context) => {
  const { state, simulatedBreak: at } = context;
  if (at == null) return undefined;
  const line = state.doc.lineAt(at);
  const before = line.text.slice(0, at - line.from).trimEnd();
  if (!/[([{]$/.test(before)) return undefined;
  const bracket = syntaxTree(state).resolveInner(line.from + before.length, -1);
  if (bracket.name !== "punctuation") return undefined; // it's only text
  return context.lineIndent(line.from, -1) + context.unit;
});

// Exposed for tests: run the tokenizer over a document without an editor.
export const typstStreamSpec = typstStream;
