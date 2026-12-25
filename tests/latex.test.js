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
      "Use \\(n\\) here:\n\n```python\n# 50% \\n\n```",
      "so `f(x)` is \\(x^2\\)",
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

test("the author's own commands are written out, but not in code", () => {
  const paper = [
    "\\newcommand{\\R}{\\mathbb{R}}",
    "% \\newcommand{\\R}{wrong}",
    "\\newcommand{\\norm}[1]{\\lVert #1 \\rVert}",
    "\\newcommand{\\pair}[2][0]{(#1, #2)}",
    "\\DeclareMathOperator{\\Hom}{Hom}",
    "\\def\\sq#1{#1^2}",
    "\\newcommand{\\app}{\\textsc{Galley}\\xspace}",
    "\\begin{document}",
    "In \\app: $\\norm{\\norm{x}} \\in \\R$, $\\pair{a} \\pair[b]{c}$, $\\Hom + \\sq y$, \\verb|\\R|",
    "\\end{document}",
  ].join("\n");
  const { text, failed } = latexToTypst(paper);
  assert.equal(
    text.trim(),
    'In #smallcaps[Galley]: $|| || x || || in RR$, $(0, a)(b, c)$, $op("Hom") + y^2$, `\\R`',
  );
  assert.equal(failed, 0);
  // Ones that go around in circles come to an end.
  assert.match(typst("\\newcommand{\\aa}{\\bb}\\newcommand{\\bb}{\\aa} \\bb end"), /end$/);
});

test("formulas have what tex2typst doesn't know, and what's left is counted", () => {
  assert.equal(typst("$x \\mbox{ if } \\bm{y}$"), '$x " if " bold(y)$');
  assert.equal(typst("$\\big( \\check{a+b} \\Big)$"), "$(caron(a + b))$");
  assert.equal(typst("$\\phantom{x}y \\Box$"), "$#hide($x$) y □$");
  assert.equal(latexToTypst("$\\foo{x}$").failed, 1);
});

test("what's referred to has numbers, and names once", () => {
  const paper =
    "\\section{A}\\label{s}\n\\begin{align}a \\label{e:1}\\\\ b \\label{e:2}\\end{align}\n";
  assert.equal(
    typst(`${paper}Section~\\ref{s}, \\ref{s}, \\eqref{e:2}`),
    '#set heading(numbering: "1.1")\n#set math.equation(numbering: "(1)")\n\n' +
      "= A <s>\n\n$ a $ <e:1>\n\n$ b $ <e:2>\nSection~@s[], @s, @e:2",
  );
  assert.ok(!typst(paper).includes("#set"));
  assert.equal(typst("\\bibliography{a,b.bib}"), '#bibliography(("a.bib", "b.bib"))');
});

test("calls end where they did, and rows are as long as the others", () => {
  assert.equal(typst("\\textsc{Sat}(x) \\textsc{a}. b"), "#smallcaps[Sat];(x) #smallcaps[a]. b");
  const table = typst(
    "\\begin{tabular}{lll}a & b & c \\\\ \\hline\n[x] \\\\ \\multicolumn{2}{l}{y}\\end{tabular}",
  );
  assert.match(
    table,
    /\[a\], \[b\], \[c\],\n {2}\[\\?\[x\\?\]\], \[\], \[\],\n {2}table\.cell\(colspan: 2\)\[y\], \[\],/,
  );
  const parts = "\\begin{subfigure}{1cm}a\\caption{A}\\label{f:a}\\end{subfigure}";
  const figure = typst(`\\begin{figure}${parts}${parts}\\caption{Both}\\end{figure}`);
  assert.match(figure, /columns: 2,[^]*caption: \[A\],\n +\) <f:a>[^]*caption: \[Both\],\n\)$/);
});

test("formulas have the names that Typst has now, and nothing that it takes for a call", () => {
  assert.equal(typst("$a \\otimes b \\odot c$ $\\aleph$"), "$a times.o b dot.o c$ $aleph$");
  assert.equal(typst("k$_{u}$ and $^{2}$, ${}_{a}b$"), 'k$""_u$ and $""^2$, $""_a b$');
  assert.equal(typst("$t \\in(a, b]$"), "$t in (a, b]$");
  assert.equal(typst("${\\cal A} + {\\bf x}$"), "$cal(A) + upright(bold(x))$");
});

test("bold beside a slash, which would begin or end a comment", () => {
  assert.equal(
    typst("and/\\textbf{or}, \\textbf{\\foo a}"),
    "and/#strong[or], #strong[/* \\foo */ a]",
  );
});

test("theorems, algorithms, and labels where people put them", () => {
  const paper =
    "\\newtheorem{thm}{Theorem}\\section{A}\n\\label{s}\n" +
    "\\begin{thm}[Euler]\\label{t}So $a$.\\end{thm}\n\\begin{proof}Yes.\\end{proof}\n" +
    "\\begin{algorithm}\\caption{\\label{g}Steps}x\\end{algorithm}\nThm~\\ref{t}, \\ref{g}, \\ref{s}";
  const text = typst(paper);
  assert.match(text, /^#set heading\(numbering: "1\.1"\)/);
  assert.match(text, /\*Theorem\* \(Euler\)\*\.\* So \$a\$\.[^]*supplement: \[Theorem\][^]*\) <t>/);
  assert.match(text, /\n\*Proof\.\* Yes\.\n/);
  assert.match(text, /supplement: \[Algorithm\],\n {2}caption: \[Steps\],\n\) <g>/);
  assert.match(text, /Thm~@t\[\], @g, @s$/);
});

test("a paper's own list of sources, and cells over several rows", () => {
  assert.equal(
    typst(
      "As \\cite[p.~2]{b}.\n\\begin{thebibliography}{9}\\bibitem{a} A, \\emph{B}.\n\\bibitem{b} C.\\end{thebibliography}",
    ),
    "As #link(<b>)[\\[2, p.~2\\]].\n\n#heading(numbering: none)[References]\n\n" +
      '#set enum(numbering: "[1]")\n+ #metadata(none) <a> A, _B_.\n+ #metadata(none) <b> C.',
  );
  assert.match(
    typst("\\begin{tabular}{ll}\\hline\\multirow{2}{*}{a} & b \\\\ & c \\\\ d & e\\end{tabular}"),
    /table\.cell\(rowspan: 2\)\[a\], \[b\],\n {2}\[c\],\n {2}\[d\], \[e\],/,
  );
});
