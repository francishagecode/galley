// What's said when a document is read aloud: its sentences without the markup, each
// with its place in the source, so the one that's heard can be shown.

// Stand-ins of the same length, so places in the text stay what they are.
const GONE = "\uE000"; // markup: nothing, not even a gap
const MATH = "\uE001";

const LONGEST = 3000; // what Android's voices take in one go is 4000 characters
const LONGEST_FORMULA = 40; // before it's only called one

const blank = (match) => match.replace(/[^\n]/g, " ");
const gone = (match) => GONE.repeat(match.length);

/** `source` with everything that isn't said masked. */
function mask(source) {
  return (
    source
      .replace(/^[ \t]*(`{3,})[\s\S]*?\1`*/gm, blank)
      .replace(/\/\*[\s\S]*?\*\//g, blank)
      .replace(/(^|[^:\\])(\/\/.*)$/gm, (_, before, comment) => before + blank(comment))
      .replace(/^\s*#(?:let|set|show|import|include)\b[^\n]*(?:\n[ \t)\]}][^\n]*)*/gm, blank)
      .replace(/(?<!\\)\$(?:\\.|[^$\\])*\$/g, (math) => MATH.repeat(math.length))
      .replace(/https?:\/\/[^\s\])"]+/g, blank)
      .replace(/<[\p{L}\p{N}_:.-]+>/gu, blank)
      .replace(/#(?:for|while|if|context)\b[^\n[{]*/g, blank)
      .replace(/(?:#|(?<=\s))\{[^{}]*\}/g, blank)
      // Functions, but not the text in brackets after them.
      .replace(
        /#[\p{L}_][\p{L}\p{N}_.-]*(?:\((?:[^()"]|"[^"]*"|\((?:[^()"]|"[^"]*"|\([^()]*\))*\))*\))?;?/gu,
        gone,
      )
      .replace(/@([\p{L}\p{N}_][\p{L}\p{N}_:.-]*)/gu, (_, key) => GONE + key.replace(/[_:-]/g, " "))
      .replace(/\\([^\s\w])/g, `${GONE}$1`)
      .replace(/\\(?=\s)/g, " ")
      .replace(/^([ \t]*)(=+|[-+/])(?=[ \t])/gm, (_, space, marker) => space + blank(marker))
      .replace(/---/g, " — ")
      .replace(/--/g, `–${GONE}`)
      .replace(/~/g, " ")
      .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|[*`[\]]/gu, GONE)
  );
}

/** A short formula the way one would say it; the voice knows the signs. */
function sayMath(math) {
  const inside = math.slice(1, -1).trim();
  if (inside.length > LONGEST_FORMULA || /[\n&{}]/.test(inside)) return " equation ";
  return ` ${inside.replace(/["_^()\\]/g, " ").replace(/\.eq\b/g, " =")} `;
}

/** The paragraphs, headings and items of `text`, as `[from, to]`. */
function* blocksOf(source, text) {
  let from = null;
  let at = 0;
  for (const line of source.split("\n")) {
    const to = at + line.length;
    const empty = !text.slice(at, to).replaceAll(GONE, "").trim();
    const heading = /^\s*=+\s/.test(line);
    if (from !== null && (empty || heading || /^\s*(?:[-+/]|\d+\.)\s/.test(line))) {
      yield [from, at - 1];
      from = null;
    }
    if (heading) yield [at, to];
    else if (!empty) from ??= at;
    at = to + 1;
  }
  if (from !== null) yield [from, source.length];
}

/** Where the sentences of `text`, which has no line breaks, start and end. */
function* cut(segmenter, text) {
  let from = 0;
  let to = 0;
  for (const { segment, index } of segmenter.segment(text)) {
    const sofar = text.slice(from, to).replaceAll(GONE, "").trim();
    // "Dr." isn't one, "1." goes with its item, and `"Go!" they said` is one.
    const goesOn =
      /^(?:\p{Lu}\p{L}{0,3}|\d+)\.$/u.test(sofar) || /^[\s\uE000]*\p{Ll}/u.test(segment);
    if (sofar && !goesOn) {
      yield [from, to];
      from = index;
    }
    to = index + segment.length;
  }
  if (to > from) yield [from, to];
}

/** The sentences of a Typst document: `{ from, to, text }`, with `text` to be said. */
export function sentencesOf(source, language) {
  const text = mask(source);
  const segmenter = new Intl.Segmenter(language, { granularity: "sentence" });
  const sentences = [];
  for (const [start, end] of blocksOf(source, text)) {
    // A line that ends isn't the end of a sentence.
    const block = text.slice(start, end).replace(/\n/g, " ");
    for (const [first, last] of cut(segmenter, block)) {
      const segment = block.slice(first, last);
      const from = start + first + segment.match(/^[\s\uE000]*/)[0].length;
      const to = start + first + segment.replace(/[\s\uE000]+$/, "").length;
      const said = text
        .slice(from, to)
        .replace(/\uE001+/g, (run, i) => sayMath(source.slice(from + i, from + i + run.length)))
        .replaceAll(GONE, "")
        .replace(/\s+/g, " ")
        .replace(/ (?=[.,;:!?)])/g, "")
        .trim();
      if (!/[\p{L}\p{N}]/u.test(said)) continue;
      for (let i = 0; i < said.length; i += LONGEST) {
        sentences.push({ from, to, text: said.slice(i, i + LONGEST) });
      }
    }
  }
  return sentences;
}

/** The language a document says it's in, such as "fr". */
export const languageOf = (source) =>
  source.match(/^\s*#set\s+text\([^)]*\blang:\s*"([a-z]{2,3})"/m)?.[1] ?? null;
