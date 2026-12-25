import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Text } from "@codemirror/state";
import { culpritOf, definedIn, distance, fixesFor, importFix, nearest } from "../src/fixes.js";

const docOf = (text) => Text.of(text.split("\n"));

/** `text` with the changes of a fix made. */
const make = (text, { changes }) =>
  changes
    .toSorted((a, b) => b.from - a.from)
    .reduce((now, { from, to, insert }) => now.slice(0, from) + insert + now.slice(to), text);

/** What the fixes of a problem with what's between « and » make of the text. */
function fixed(marked, message, { hints = [], options = [] } = {}) {
  const from = marked.indexOf("«");
  const to = marked.indexOf("»") - 1;
  const text = marked.replace(/[«»]/g, "");
  const problem = { message, hints, from, to };
  const doc = docOf(text);
  const culprit = culpritOf(problem, doc);
  return fixesFor(problem, doc, { culprit, options }).map((fix) => make(text, fix));
}

const options = (kind, ...labels) => labels.map((label) => ({ kind, label }));

describe("nearest names", () => {
  it("counts letters added, left out, changed and swapped", () => {
    assert.equal(distance("alhpa", "alpha"), 1);
    assert.equal(distance("colums", "columns"), 1);
    assert.equal(distance("sqroot", "sqrt"), 2);
    assert.equal(distance("", "abc"), 3);
    assert.ok(distance("abcdefgh", "zyxwvuts", 2) > 2);
  });

  it("are few, and near for how long the name is", () => {
    assert.deepEqual(nearest("widht", ["width", "height", "weight"]), ["width"]);
    assert.deepEqual(nearest("emhp", ["emph", "ema", "text"]), ["emph"]);
    assert.deepEqual(nearest("xy", ["x", "xi", "y"]), []);
    assert.deepEqual(nearest("title", ["title", "tile"]), ["tile"]);
    assert.deepEqual(nearest("nothing", ["like", "it"]), []);
  });
});

describe("fixes for a problem", () => {
  it("change a name to the one that was meant", () => {
    const names = options("func", "emph", "text", "strong");
    assert.deepEqual(
      fixed("a #«emhp»[x]", "unknown variable: emhp", { options: names }),
      ["a #emph[x]"], // prettier-ignore
    );
    assert.deepEqual(
      fixed("#rect(«widht: 1cm»)", "unexpected argument: widht", {
        options: options("param", "width", "height"),
      }),
      ["#rect(width: 1cm)"],
    );
    assert.deepEqual(
      fixed("#(1, 2).«x.maped»(f)", "type array has no method `maped`", {
        options: options("func", "map", "len"),
      }),
      ["#(1, 2).x.map(f)"],
    );
    assert.deepEqual(
      fixed("see «@sec:into».", "label `<sec:into>` does not exist in the document", {
        options: options("label", "sec:intro", "fig:a"),
      }),
      ["see @sec:intro."],
    );
    assert.deepEqual(
      fixed("#«link(<sec:into>)[x]»", "label `<sec:into>` does not exist in the document", {
        options: options("label", "sec:intro"),
      }),
      ["#link(<sec:intro>)[x]"],
    );
    assert.deepEqual(
      fixed('#set text(font: «("A", "Libertinus Serf")»)', "unknown font family: libertinus serf", {
        options: options("font", '"Libertinus Serif"', '"DejaVu Sans"'),
      }),
      ['#set text(font: ("A", "Libertinus Serif"))'],
    );
  });

  it("know what things are called elsewhere", () => {
    assert.deepEqual(fixed("#«bold»[x]", "unknown variable: bold"), ["#strong[x]"]);
    assert.deepEqual(fixed("#counter(«headin»)", "unknown variable: headin"), [
      "#counter(heading)",
    ]);
    const hints = [
      "if you meant to display multiple letters as is, try adding spaces between each letter: `l e q`",
      'or if you meant to display this as text, try placing it in quotes: `"leq"`',
    ];
    assert.deepEqual(fixed("$ x «leq» 2 $", "unknown variable: leq", { hints }), [
      "$ x <= 2 $",
      "$ x l e q 2 $",
      '$ x "leq" 2 $',
    ]);
    const params = options("param", "fill", "size");
    assert.deepEqual(
      fixed("#text(«color: red»)[x]", "unexpected argument: color", { options: params }),
      ["#text(fill: red)[x]"],
    );
    assert.deepEqual(fixed("#f(«color: red»)", "unexpected argument: color"), []);
  });

  it("find a file by its name, wherever it is", () => {
    const paths = options("path", "../img/photo.svg", "lib.typ", "img/other.svg");
    const missing = "file not found (searched at /p/photo.svg)";
    assert.deepEqual(fixed('#image(«"photo.svg"»)', missing, { options: paths }), [
      '#image("../img/photo.svg")',
    ]);
    assert.deepEqual(fixed('#image(«"img/foto.svg"»)', missing, { options: paths }), [
      '#image("../img/photo.svg")',
    ]);
    assert.deepEqual(fixed("#image(«name»)", missing, { options: paths }), []);
  });

  it("take the version of a package there is", () => {
    const message = "package found, but version 0.0.9 does not exist (latest is 0.5.3)";
    assert.deepEqual(fixed('#import «"@preview/cetz:0.0.9"»: *', message), [
      '#import "@preview/cetz:0.5.3": *',
    ]);
    const packages = options("package", '"@preview/cetz:0.5.2"', '"@preview/cetz:0.5.1"');
    const none = "package specification is missing version";
    assert.deepEqual(fixed('#import «"@preview/cetz"»', none, { options: packages }), [
      '#import "@preview/cetz:0.5.2"',
    ]);
  });

  it("do what the message or a hint says", () => {
    assert.deepEqual(
      fixed('#text(weight: «"blod"»)[x]', 'expected integer, "thin", "bold", or "black"'),
      ['#text(weight: "bold")[x]'],
    );
    const length = "expected relative length or fraction, found integer";
    assert.deepEqual(fixed("#h(«1»)", length), ["#h(1pt)"]);
    assert.deepEqual(fixed("#h(«1 + n»)", length), []);
    assert.deepEqual(fixed("#h(«12px»)", "invalid number suffix: `px`"), ["#h(12pt)"]);
    assert.deepEqual(fixed("#if «x = 2» [a]", "expected boolean, found none"), ["#if x == 2 [a]"]);
    assert.deepEqual(
      fixed("a«]»", "unexpected closing bracket", { hints: ["try using a backslash escape: \\]"] }),
      ["a\\]"],
    );
    const hash = "the character `#` is not valid in code";
    assert.deepEqual(fixed("#f(«#»g(1))", hash, { hints: ["try removing the `#`"] }), ["#f(g(1))"]);
    const context = "can only be used when context is known";
    assert.deepEqual(fixed("#«here()».page()", context), ["#context here().page()"]);
    assert.deepEqual(fixed("#let x = «here()»", context), []);
  });

  it("turn Markdown into Typst", () => {
    assert.deepEqual(fixed("a\n#«» Title\nb", "expected expression"), ["a\n= Title\nb"]);
    assert.deepEqual(fixed("#«#» Title", "the character `#` is not valid in code"), ["== Title"]);
    assert.deepEqual(fixed("#let a =«»", "expected expression"), []);
    const stars = "no text within stars";
    assert.deepEqual(fixed("**a** «**»b** c", stars), ["**a** *b* c"]);
    assert.deepEqual(fixed("**a** **b«**» c", stars), ["**a** *b* c"]);
    assert.deepEqual(fixed("a «**» b", stars), []);
  });

  it("aren't offered when the text has changed since", () => {
    assert.equal(
      culpritOf({ message: "unknown variable: emhp", from: 1, to: 5 }, docOf("#emph[x]")),
      null,
    );
    assert.deepEqual(
      fixesFor({ message: "unknown variable: a", from: 9, to: 12 }, docOf("#a")),
      [],
    );
  });
});

describe("importing what's defined in another file", () => {
  const texts = new Map(
    Object.entries({
      "main.typ": '#let note(x) = x\n#include "ch/one.typ"\n',
      "lib/base.typ": "#let helper(x) = x\n#let help = 1\n",
      "lib/all.typ": '#import "base.typ": *\n#let helper = 2',
      "ch/one.typ": "#helper(1) #note[2]",
      "ch/two.typ": "  #let helper = 1\n#let helper-two = 1",
    }),
  );

  it("finds files that have it and don't need this one", () => {
    assert.deepEqual(definedIn("helper", "ch/one.typ", texts), ["lib/base.typ", "lib/all.typ"]);
    assert.deepEqual(definedIn("note", "ch/one.typ", texts), []);
    assert.deepEqual(definedIn("note", "ch/two.typ", texts), ["main.typ"]);
  });

  it("goes with the imports there are", () => {
    const run = (text, at = text.length) => {
      const fix = importFix("helper", "lib/base.typ", docOf(text), "ch/one.typ", at);
      return make(text, { changes: fix.changes.map((it) => ({ to: it.from, ...it })) });
    };
    assert.equal(run("#helper(1)"), '#import "../lib/base.typ": helper\n#helper(1)');
    assert.equal(
      run('#import "../lib/base.typ": help, x as y // these\n#helper(1)'),
      '#import "../lib/base.typ": help, x as y, helper // these\n#helper(1)',
    );
    assert.equal(
      run('// A chapter\n#import "@preview/cetz:0.5.2"\n#set text(red)\nText\n#helper(1)'),
      '// A chapter\n#import "@preview/cetz:0.5.2"\n#import "../lib/base.typ": helper\n' +
        "#set text(red)\nText\n#helper(1)",
    );
    assert.equal(
      run('#import "../lib/base.typ" as base\n#helper(1)'),
      '#import "../lib/base.typ" as base\n#import "../lib/base.typ": helper\n#helper(1)',
    );
    // Imports over several lines, and what only looks like one.
    const added = '#import "../lib/base.typ": helper\n';
    const long = '#import "b.typ": ( // things\n  foo, // a )\n  bar,\n)\n';
    assert.equal(run(`${long}#helper(1)`), `${long}${added}#helper(1)`);
    const raw = '#let shown = ```\n#import "x.typ": y\n```\n';
    assert.equal(run(`${raw}#helper(1)`), `${added}${raw}#helper(1)`);
    const note = '/* #import "x.typ"\n*/\n#let a = [it\'s "5 [x] $[0,1)$ http://x.y]\n';
    assert.equal(run(`${note}${long}\n#helper(1)`), `${note}${long}${added}\n#helper(1)`);
  });
});
