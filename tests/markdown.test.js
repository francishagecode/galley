// Tests turning Markdown, and the LaTeX in it, into Typst.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fromLatex, fromMarkdown, looksLikeMarkdown } from "../src/markdown.js";

const becomes = (markdown, typst) => assert.equal(fromMarkdown(markdown), typst);

describe("telling Markdown", () => {
  test("from its marks", () => {
    for (const text of [
      "# Title\ntext",
      "some **bold** words",
      "a [link](https://typst.app)",
      "| a | b |\n|---|---|\n| 1 | 2 |",
      "> quoted",
      "so \\(x^2\\) it is",
      "and $\\frac{1}{2}$ too",
    ]) {
      assert.ok(looksLikeMarkdown(text), text);
    }
  });

  test("not from Typst, or plain text", () => {
    for (const text of [
      "= Title\nsome *bold* words",
      "#set text(11pt)\n# no",
      '#image("a.png")\n> x',
      "- one\n- two",
      "2 ** 3 ** 4",
      "It cost $5 [maybe] (or $6).",
      "a | b",
    ]) {
      assert.ok(!looksLikeMarkdown(text), text);
    }
  });
});

describe("Markdown as Typst", () => {
  test("headings", () => {
    becomes("# One\n### **Three** ###", "= One\n=== Three");
    becomes("One\n===\n\nTwo\n---", "= One\n\n== Two");
    assert.equal(fromMarkdown("# One", { under: 2 }), "=== One");
  });

  test("emphasis, also inside a word", () => {
    becomes("**bold** *it* __bold__ _it_ ~~no~~", "*bold* _it_ *bold* _it_ #strike[no]");
    becomes(
      "***both*** un**believ**able snake_case_name",
      "*_both_* un#strong[believ]able snake\\_case\\_name",
    );
  });

  test("lists, with tasks and nesting", () => {
    becomes("* a\n  + b\n1) c\n- [ ] d\n- [x] e", "- a\n  - b\n1. c\n- ☐ d\n- ☑ e");
  });

  test("links and pictures", () => {
    becomes(
      "[a *b*](https://x.org/a_(b)) https://x.org/a_b.",
      '#link("https://x.org/a_(b)")[a _b_] https://x.org/a_b.',
    );
    becomes(
      "[a][1] and <https://x.org>\n\n[1]: https://y.org",
      '#link("https://y.org")[a] and https://x.org\n',
    );
    becomes("![A cat](cat.png)", '#figure(image("cat.png"), caption: [A cat])');
  });

  test("code stays as it is", () => {
    becomes("```js\nlet a = `#1`;\n\n\n# x\n```", "```js\nlet a = `#1`;\n\n\n# x\n```");
    becomes("run `a_b #c` or ``a`b``", 'run `a_b #c` or #raw("a`b")');
  });

  test("quotes, rules, notes and breaks", () => {
    becomes("> a **b**\n> c", "#quote(block: true)[\n  a *b*\n  c\n]");
    becomes("a[^1]\n\n---\n\n[^1]: *b*", "a#footnote[_b_]\n\n#line(length: 100%)\n");
    becomes("a  \nb\\\nc", "a \\\nb \\\nc");
  });

  test("tables", () => {
    becomes(
      "| a | **b** |\n|:-:|--|\n| 1 | x \\| y |\n| 2 |",
      "#table(\n  columns: 2,\n  align: (center, left,),\n  table.header([a], [*b*]),\n  [1], [x | y],\n  [2], [],\n)",
    );
  });

  test("what means something to Typst doesn't any more", () => {
    becomes(
      "#1 @me costs $5 or $10, <b> [x] a // b",
      "\\#1 \\@me costs \\$5 or \\$10, \\<b> \\[x\\] a \\// b",
    );
    becomes("= no heading\n+ item", "\\= no heading\n- item");
    becomes("a \\* b &amp; c", "a \\* b & c");
  });
});

describe("LaTeX as Typst", () => {
  const cases = {
    "E = mc^2": "E = m c^2",
    "\\frac{a+b}{2}": "(a + b)/2",
    "\\sum_{i=1}^{n} x_i": "sum_(i = 1)^n x_i",
    "\\sqrt[3]{x} \\leq \\alpha": "root(3, x) <= alpha",
    "\\int_0^\\infty e^{-x^2}\\,dx": "integral_0^infinity e^(- x^2) thin d x",
    "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}": 'mat(delim: "(", a, b; c, d)',
    "\\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}":
      'cases(1 & x > 0, 0 & "otherwise")',
    "\\mathbb{R}^n \\to \\mathbb{R}": "RR^n -> RR",
    "\\left( \\frac{1}{x} \\right)^2": "(1/x)^2",
    "f'(x) = \\operatorname{Var}(X)": 'f\'(x) = op("Var")(X)',
    "\\hat{y}_i := \\mathbf{w}^T x": "hat(y)_i := bold(w)^T x",
  };
  for (const [tex, typst] of Object.entries(cases)) {
    test(tex, () => assert.equal(fromLatex(tex), typst));
  }

  test("in the text and on lines of its own", () => {
    becomes("so \\(a \\le b\\) and $c$", "so $a <= b$ and $c$");
    becomes("$$\na\n$$\n\\[ b \\]", "$ a $\n$ b $");
  });
});
