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

test("comments, which take nothing along that's after them", () => {
  assert.equal(typst("one % a\n\ntwo %\nthree\n% b"), "one // a\n\ntwo three\n/* b */");
  assert.equal(
    typst("\\textbf{foo % c\n} 5\\% \\url{http://a.b/%20c}"),
    "*foo*  5% http://a.b/%20c",
  );
  assert.equal(typst("\\[ a = b % c\n\\] \\( x % } $ y\n\\)"), "$ a = b $\n$x$");
  assert.equal(
    typst("\\begin{tabular}{ll}\nA & B \\\\ % end\n% C & D \\\\\nE & F % last\n\\end{tabular}"),
    "#table(\n  columns: 2,\n  align: (left, left),\n  [A], [B],\n  [E], [F],\n)",
  );
  const list = "\\begin{itemize}\n\\item a % } here\n% \\item no\n\\item b\n\\end{itemize}";
  assert.equal(typst(list), "- a\n- b");
  assert.equal(typst("\\begin{comment}a */ b\\end{comment}"), "/*a * / b*/");
});

test("words that are only partly bold, and what follows a reference", () => {
  assert.equal(typst("\\textbf{A}bstract, \\emph{de}novo, un\\emph{do}"), "#strong[A]bstract, #emph[de]novo, un#emph[do]"); // prettier-ignore
  assert.equal(typst("\\textbf{a }b, \\textbf{a}, (\\emph{b})"), "*a* b, *a*, (_b_)");
  assert.equal(typst("{\\bf a} {\\it b}c {d}{\\em e}"), "*a* #emph[b]c d#emph[e]");
  assert.equal(
    typst("\\ref{f:a}--\\ref{f:b}, \\ref{c}a. \\ref{d}.b \\ref{e}. \\ref{f}[g]"),
    "#ref(<f:a>)--@f:b, #ref(<c>)a. #ref(<d>);.b @e. #ref(<f>);[g]",
  );
});

test("citations with what's before and after them", () => {
  assert.equal(typst("\\citep[see][p.~5]{s} \\cite[][]{t}x"), "see @s[p.~5] #ref(<t>)x");
  assert.equal(
    typst("\\citet[ch.~\\emph{2}]{a,b}"),
    '#cite(<a>, form: "prose") #cite(<b>, form: "prose", supplement: [ch.~_2_])',
  );
  assert.equal(typst("a\\footcite{x}"), "a#footnote[@x]");
});

test("code stays as it is", () => {
  const code = "def a():\n    pass  \n\n\n% no\ndef b():\n    ```";
  assert.equal(
    typst(`\\begin{verbatim}\n${code}\n\\end{verbatim}\n\n\n\nx`),
    `\`\`\`\`\n${code}\n\`\`\`\`\n\nx`,
  );
});

test("sections, references and links", () => {
  assert.equal(typst("\\section{One}\\label{sec:a}\nText"), "= One <sec:a>\nText");
  assert.equal(typst("\\cite[p.~3]{a, b} \\eqref{eq:x y}"), "@a @b[p.~3] @eq:x-y");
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
    '#figure(\n  image("a.png", width: 3cm),\n  caption: [So *it* is],\n) <f>',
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
      "**In** Typst:\r\n\r\n```typ\r\n#set text(red)\r\n```",
      "a **b** at https://x.y/z#top(1)",
    ],
    latex: [
      ...["\\section{A}", "so \\(x^2\\) is", "\\begin{itemize}", "$\\alpha$", "\\[ a \\]"],
      ...["the \\(n\\) of \\(f(x)\\)", "\\[\nE = m\\\\[2pt] c\n\\]"],
    ],
    null: [
      "= Title\n\n*b* _i_ $a/b$ @c",
      "# comment\nls -l",
      "2 ** 3 ** 4",
      "#let x = [**]\n\n# no",
      '#link("x")[y] \\#1 \\\\ C:\\temp',
      "`**a**`",
      "```md\n# A\n\n**b**\n```",
      "a ---- b",
      "the king \\[sic\\] was \\(quite\\) \\[…\\] #emph[dead] \\[1\\]",
      "It is\n#mitex(`\n  \\frac{1}{2}\n`)\n**so**",
      "- a\n  ```md\n  **b**\n  ```",
      "= A /* **note** */\n// # B\n\n// **c**",
      "#figure(```latex \\section{A} ```)",
    ],
  };
  for (const [language, texts] of Object.entries(cases)) {
    for (const text of texts) assert.equal(String(languageOf(text)), language, text);
  }
  assert.equal(isTexMath("\\frac{a}{b}"), true);
  assert.equal(isTexMath("a \\ b/c"), false);
});
