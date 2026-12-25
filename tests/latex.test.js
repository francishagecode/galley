import assert from "node:assert/strict";
import test from "node:test";
import { isTexMath, languageOf } from "../src/convert.js";
import { formula, latexToTypst } from "../src/latex.js";

const typst = (source) => latexToTypst(source).text;

test("formulas, with their labels, and what can't be read as it was", () => {
  assert.deepEqual(formula("\\frac{a}{b}"), { typst: "a/b", label: null, failed: false });
  assert.equal(formula("{\\displaystyle x_{1}}").typst, "x_1");
  assert.equal(formula("{a}^{b}").typst, "a^b");
  assert.equal(formula("\\begin{align*} a &= b \\\\ &= c \\end{align*}").typst, "a &= b \\ &= c");
  assert.equal(formula("\\frac{a}{").failed, true);
  assert.equal(typst("\\begin{equation}E = 1 \\label{eq:e}\\end{equation}"), "$ E = 1 $ <eq:e>");
  assert.equal(typst("a \\( x \\) b \\[ y \\] c"), "a $x$ b\n$ y $\nc");
});

test("text, with what's special in Typst kept as text", () => {
  assert.equal(typst("\\textbf{a \\emph{b}} \\texttt{c\\_d}"), "*a _b_* `c_d`");
  assert.equal(typst("5\\% of \\$5 \\& a*b, c@d.e \\#1"), "5% of \\$5 & a*b, c\\@d.e \\#1");
  assert.equal(typst("``Quoted'' and `so'"), "\"Quoted\" and 'so'");
  assert.equal(
    typst('Caf\\\'e, \\"{u}, \\c{c}, \\v s, na\\"{\\i}ve \\ss'),
    "Café, ü, ç, š, naïve ß",
  );
  assert.equal(typst("a % note\nb"), "a // note\nb");
  assert.equal(typst("one\\\\two~three"), "one \\\ntwo~three");
  assert.equal(typst("\\foo{bar} x"), "/* \\foo */bar x");
});

test("sections, references and links", () => {
  assert.equal(typst("\\section{One}\\label{sec:a}\nText"), "= One <sec:a>\nText");
  assert.equal(typst("\\cite[p.~3]{a, b} \\eqref{eq:x y}"), "@a @b @eq:x-y");
  assert.equal(typst("\\href{http://x.y/a\\_b}{\\emph{z}}"), '#link("http://x.y/a_b")[_z_]');
});

test("lists within lists", () => {
  const list = "\\begin{itemize}\\item a\\begin{enumerate}\\item b\\item c\\end{enumerate}\\item d\\end{itemize}"; // prettier-ignore
  assert.equal(typst(list), "- a\n  + b\n  + c\n- d");
  assert.equal(typst("\\begin{description}\\item[T] x\\end{description}"), "/ T: x");
});

test("figures and tables", () => {
  assert.equal(
    typst(
      "\\begin{figure}[ht]\\centering\\includegraphics[width=3cm]{a.png}\\caption{So \\textbf{it} is}\\label{f}\\end{figure}",
    ),
    '#figure(\n  image("a.png"),\n  caption: [So *it* is],\n) <f>',
  );
  assert.equal(
    typst(
      "\\begin{tabular}{|l|*{2}{r|}}\\hline a & b & c \\\\ \\multicolumn{2}{c}{d \\& e} & {f & g} \\\\ \\hline\\end{tabular}",
    ),
    "#table(\n  columns: 3,\n  align: (left, right, right),\n  [a], [b], [c],\n  table.cell(colspan: 2)[d & e], [f & g],\n)",
  );
});

test("any piece of a document is read to its end", () => {
  const source =
    "\\documentclass{a}\\title{T {x}}\\begin{document}\\section{A}$$a$$ \\[b\\] \\(c\\) $d$ \\begin{tabular}{l|p{3cm}}a&b\\\\\\end{tabular}\\begin{figure}\\caption{q}\\end{figure}\\begin{itemize}\\item[x] y {\\bf z}\\end{itemize}\\verb|a|%c\n\\'e \\c c ``q'' \\begin{lstlisting}[language=C]\nx\n\\end{lstlisting}\\end{document}";
  for (let from = 0; from < source.length; from++) {
    for (const to of [source.length, from + 7, from + 30]) latexToTypst(source.slice(from, to));
  }
});

test("Markdown and LaTeX are told from Typst and from code", () => {
  const cases = {
    markdown: [
      "# Title\n\nText",
      "a **b** c",
      "see [x](https://y.z)",
      "- [ ] do",
      "| a | b |\n|---|:-:|\n| 1 | 2 |",
      "## Sub",
    ],
    latex: ["\\section{A}", "so \\(x^2\\) is", "\\begin{itemize}", "$\\alpha$", "\\[ a \\]"],
    null: [
      "= Title\n\n*b* _i_ $a/b$ @c",
      "# comment\nls -l",
      "2 ** 3 ** 4",
      "#let x = [**]\n\n# no",
      '#link("x")[y] \\#1 \\\\ C:\\temp',
      "`**a**`",
      "```md\n# A\n\n**b**\n```",
      "a ---- b",
    ],
  };
  for (const [language, texts] of Object.entries(cases)) {
    for (const text of texts) assert.equal(String(languageOf(text)), language, text);
  }
  assert.equal(isTexMath("\\frac{a}{b}"), true);
  assert.equal(isTexMath("a \\ b/c"), false);
});
