// Tests what the phone's interface reads out of Typst sources, and writes in them.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

globalThis.window ??= { galley: { platform: "android" } };
globalThis.navigator ??= {};
const { callAround, closingBracket, splitArguments } = await import("../src/mobile/code.js");
const { parseTable, printTable } = await import("../src/mobile/table.js");
const { entriesIn, labelsIn } = await import("../src/mobile/refs.js");
const { countWords, streakOf } = await import("../src/mobile/stats.js");
const { addNote, tidyNote } = await import("../src/mobile/notes.js");
const { nameFrom } = await import("../src/mobile/names.js");
const { slug } = await import("../src/mobile/insert.js");
const { languageOf, sentencesOf } = await import("../src/mobile/spoken.js");

describe("reading calls", () => {
  test("a bracket closes past strings, comments and raw text", () => {
    const close = (text) => closingBracket(text, 0);
    assert.equal(close("(a, (b), [c])x"), 12);
    assert.equal(close('(")", b)'), 7);
    assert.equal(close("[a `]` b]"), 8);
    assert.equal(close("[it's \"open]"), 11); // quotes are just text in content
    assert.equal(close("[a \\] b]"), 7);
    assert.equal(close("[https://x.org]"), 14);
    assert.equal(close("(a /* ) */)"), 10);
    assert.equal(close("(a"), -1);
  });

  test("arguments are split at the commas between them", () => {
    assert.deepEqual(splitArguments('a, b: (1, 2), [c, d], "e, f",'), [
      "a",
      "b: (1, 2)",
      "[c, d]",
      '"e, f"',
    ]);
    assert.deepEqual(splitArguments(""), []);
    assert.equal(splitArguments("(a"), null);
  });

  test("the call around a place is the innermost", () => {
    const text = "#figure(table(columns: 2, [a], table(columns: 1, [b])))";
    const inner = callAround(text, "table", text.indexOf("[b]"));
    assert.equal(text.slice(inner.from, inner.to), "table(columns: 1, [b])");
    const outer = callAround(text, "table", text.indexOf("[a]"));
    assert.equal(outer.from, 8);
    assert.equal(callAround("#mytable(1)", "table", 9), null);
  });
});

describe("tables", () => {
  const round = (source) => printTable(parseTable(source));

  test("a table reads into rows and prints back the same", () => {
    const source =
      "\n  columns: 2,\n  align: (left, right,),\n  table.header([*Name*], [*Age*]),\n  [Ada], [36],\n  [Bob], [7],\n";
    const table = parseTable(source);
    assert.deepEqual(table.cells[1], ["Ada", "36"]);
    assert.equal(table.header, true);
    assert.deepEqual(table.align, ["left", "right"]);
    assert.equal(round(source), source);
  });

  test("settings it doesn't know are kept", () => {
    const table = parseTable("columns: (1fr, auto), stroke: none, [a], [b]");
    assert.deepEqual(table.named, ["columns: (1fr, auto)", "stroke: none"]);
    assert.match(printTable(table), /columns: \(1fr, auto\),\n {2}stroke: none,/);
  });

  test("one alignment is for every column", () => {
    const table = parseTable("columns: 2, align: center, [a], [b]");
    assert.deepEqual(table.align, ["center", "center"]);
    assert.match(printTable(table), /\n {2}align: center,\n/);
  });

  test("a short last row is filled up", () => {
    assert.deepEqual(parseTable("columns: 2, [a], [b], [c]").cells[1], ["c", ""]);
  });

  test("what a grid can't show is left alone", () => {
    assert.equal(parseTable("columns: 2, table.cell(colspan: 2)[a]"), null);
    assert.equal(parseTable("columns: 2, ..rows"), null);
    assert.equal(parseTable("[a], [b]"), null);
  });
});

describe("references", () => {
  test("labels say what they're on", () => {
    const source = [
      "= Results <results>",
      "$ a + b $ <sum>",
      "#figure(",
      '  image("a.png"),',
      "  caption: [A *big* cat],",
      ") <cat>",
      "// <commented>",
      "```",
      "<raw>",
      "```",
    ].join("\n");
    assert.deepEqual(labelsIn(source), [
      { name: "results", kind: "Heading", detail: "Results" },
      { name: "sum", kind: "Equation", detail: "a + b" },
      { name: "cat", kind: "Figure", detail: "A *big* cat" },
    ]);
  });

  test("sources come out of BibTeX and Hayagriva", () => {
    const bib = "@comment{x,}\n@article{knuth84,\n  title = {Literate Programming},\n}\n";
    assert.deepEqual(entriesIn(bib, "refs.bib"), [
      { name: "knuth84", kind: "Source", detail: "Literate Programming" },
    ]);
    const yaml = "# Books\nharry:\n  type: Book\n  title: Harry Potter\nother:\n  type: Web\n";
    assert.deepEqual(
      entriesIn(yaml, "refs.yml").map((entry) => [entry.name, entry.detail]),
      [
        ["harry", "Harry Potter"],
        ["other", ""],
      ],
    );
  });

  test("a label is made of a caption", () => {
    assert.equal(slug("  Zoë's trip, to the Sea! "), "zoe-s-trip-to-the-sea");
    assert.equal(slug("Ein sehr langer Titel für eine einzige Abbildung hier"), "ein-sehr-langer-titel-fur-eine-einzige-a"); // prettier-ignore
  });
});

describe("words", () => {
  test("only what a reader sees counts", () => {
    assert.equal(countWords("= A title\nIt's _three_ words."), 5);
    assert.equal(countWords("#set text(size: 12pt)\n#let x = 1\nHello // not this\n"), 1);
    assert.equal(countWords("So $a^2 + b^2$ it is <label>"), 4);
    assert.equal(countWords("```\nlet code = 1\n```\nText"), 1);
    assert.equal(countWords("你好 world"), 3);
    assert.equal(countWords("See https://typst.app/docs now"), 3);
  });

  test("a streak lasts until a whole day is missed", () => {
    const days = { "2026-03-01": 4, "2026-03-02": 10, "2026-03-03": 1 };
    assert.equal(streakOf(days, new Date(2026, 2, 3, 23)), 3);
    assert.equal(streakOf(days, new Date(2026, 2, 4, 8)), 3);
    assert.equal(streakOf(days, new Date(2026, 2, 5, 8)), 0);
    assert.equal(streakOf({}), 0);
  });
});

describe("quick notes", () => {
  test("a note is safe to compile, and still reads as typed", () => {
    assert.equal(tidyNote("we're #1 #idea @bob"), "we're \\#1 \\#idea \\@bob");
    assert.equal(tidyNote("costs 5$"), "costs 5\\$");
    assert.equal(tidyNote("*bold* and _it_"), "*bold* and _it_");
    assert.equal(tidyNote("2 * 3"), "2 \\* 3");
    assert.equal(tidyNote("snake_case_name"), "snake_case_name");
    assert.equal(tidyNote("$a^2$ #emph[yes]"), "$a^2$ #emph[yes]");
    assert.equal(tidyNote("see https://a.org/x_y#z @you"), "see https://a.org/x_y#z \\@you");
    assert.equal(tidyNote("open ["), "open \\[");
    assert.equal(tidyNote("and/or // this"), "and/or \\/\\/ this");
  });

  test("the newest note goes on top", () => {
    const start = "// Notes\n\n= Notes\n";
    const one = addNote(start, "Monday", "First");
    assert.equal(one, "// Notes\n\n= Notes\n\n== Monday\nFirst\n");
    const two = addNote(one, "Tuesday", "Second\n");
    assert.equal(two, "// Notes\n\n= Notes\n\n== Tuesday\nSecond\n\n== Monday\nFirst\n");
  });
});

describe("naming a page", () => {
  test("it's called what its title says", () => {
    assert.equal(nameFrom("= The *sea*, again <sea>\n\nText."), "The sea, again");
    assert.equal(nameFrom('#set page(paper: "a4")\n\n== Later\n'), "Later");
    assert.equal(nameFrom("= Notes on `x` and \\#1"), "Notes on x and #1");
  });

  test("without a title, how it begins", () => {
    assert.equal(nameFrom("// a comment\n\nDear Ada.\nHow are you?"), "Dear Ada");
    const long = nameFrom("When the tide goes out it leaves behind a line of shells and weed");
    assert.equal(long, "When the tide goes out it leaves behind a line");
  });

  test("nothing to go by is no name", () => {
    for (const text of ["", "= \n", "=\n\n", "- \n", "#set text(11pt)\n"]) {
      assert.equal(nameFrom(text), "", JSON.stringify(text));
    }
  });
});

describe("reading aloud", () => {
  const said = (source) => sentencesOf(source, "en").map(({ text }) => text);

  test("says the text and not the markup", () => {
    assert.deepEqual(
      said(`#set page(paper: "a5")
#let tide(x) = {
  x + 1
}

= The *tide* <intro>

It rises _twice_ a day, un*believ*ably. See @fig-moon
for why -- or #link("https://example.org/a.b")[this page]. // check
Costs \\$5.

- First, the moon.
- Then the sun!

\`\`\`py
print("no")
\`\`\`
#figure(image("moon.png", width: 50%), caption: [The moon (full)]) <fig-moon>`),
      [
        "The tide",
        "It rises twice a day, unbelievably.",
        "See fig moon for why – or this page.",
        "Costs $5.",
        "First, the moon.",
        "Then the sun!",
      ],
    );
  });

  test("keeps what's one sentence together", () => {
    assert.deepEqual(
      said('Dr. Smith said "go!" and left. Mrs. Low stayed.\n1. One. Two.\n#for i in range(3) [ #i ]'),
      ['Dr. Smith said "go!" and left.', "Mrs. Low stayed.", "1. One.", "Two."],
    ); // prettier-ignore
  });

  test("says short formulas, and that there's a long one", () => {
    assert.deepEqual(said("The height $h = a sin(omega t)$ is known. $ sum_(i=0)^n x_i dot integral_0^1 f(x) dif x $"), [
      "The height h = a sin omega t is known.",
      "equation",
    ]); // prettier-ignore
  });

  test("knows where each sentence is", () => {
    const source = "= One\n\nTwo is *here*. Three\nis there.\n";
    const places = sentencesOf(source, "en").map(({ from, to }) => source.slice(from, to));
    assert.deepEqual(places, ["One", "Two is *here*.", "Three\nis there."]);
  });

  test("finds the language", () => {
    assert.equal(languageOf('#set page("a4")\n#set text(11pt, lang: "fr")'), "fr");
    assert.equal(languageOf("lang"), null);
  });
});
