// Starting points for new projects. Each is a set of files (relative path →
// text) written into the new project's folder. They use only Typst's built-in
// library and fonts, so they work offline.

const blank = {
  "main.typ": `= Untitled

Start writing here.
`,
};

const article = {
  "main.typ": `#set document(title: [A Short Article], author: "Your Name")
#set page(paper: "a4", margin: 2.5cm, numbering: "1")
#set text(size: 11pt, lang: "en")
#set par(justify: true)
#set heading(numbering: "1.1")

#align(center)[
  #text(size: 18pt, weight: "bold")[A Short Article]
  #v(0.2em)
  Your Name · #datetime.today().display("[month repr:long] [day], [year]")
]

#v(0.6em)
#pad(x: 2em)[
  *Abstract.* One or two sentences on what this article is about and why it
  matters.
]

= Introduction
This is plain text that Typst lays out as you type. Click anywhere in the
preview to jump to the line that made it.

= Method
Inline math like $a^2 + b^2 = c^2$ sits in the text; display math gets a line
of its own:
$ sum_(k=1)^n k = (n(n+1)) / 2 $

#figure(
  table(
    columns: 3,
    align: center,
    [*Input*], [*Output*], [*Time*],
    [1], [1], [0.1 s],
    [10], [55], [0.4 s],
  ),
  caption: [Results at a glance.],
) <results>

As @results shows, the method scales.

= Conclusion
Wrap up here.
`,
};

const book = {
  "main.typ": `#import "template.typ": book

#show: book.with(title: "Untitled Book", author: "Your Name")

#include "chapters/01-introduction.typ"
#include "chapters/02-getting-started.typ"
`,
  "template.typ": `// The book's look: page size, type, headings and the title page.
#let book(title: "", author: "", body) = {
  set document(title: title, author: author)
  set page(paper: "a5", margin: (x: 1.8cm, y: 2cm), numbering: "1")
  set text(size: 10.5pt)
  set par(justify: true, first-line-indent: 1.2em)
  set heading(numbering: "1.1")
  show heading.where(level: 1): it => {
    pagebreak(weak: true)
    v(2.5cm)
    text(size: 22pt, it)
    v(0.8cm)
  }

  page(numbering: none, align(center + horizon)[
    #text(size: 26pt, weight: "bold", title)
    #v(1em)
    #text(size: 13pt, author)
  ])
  outline()
  body
}
`,
  "chapters/01-introduction.typ": `= Introduction

This book is split into files: \`main.typ\` sets it up and includes one file
per chapter. Edit a chapter and the preview shows the whole book with your
change in place, even before it's saved.

Click a paragraph in the preview to jump to the chapter it came from.
`,
  "chapters/02-getting-started.typ": `= Getting Started

== Adding a chapter
Create a file in the \`chapters\` folder and add an \`#include\` line for it to
\`main.typ\`.

== Changing the look
Page size, type and heading styles live in \`template.typ\`.
`,
};

const letter = {
  "main.typ": `#set page(paper: "a4", margin: (x: 2.5cm, top: 3cm, bottom: 2.5cm))
#set text(size: 11pt)
#set par(justify: true)

#align(right)[
  Your Name \\
  1 Example Street \\
  City, Postcode
]

#v(1.2cm)
Recipient Name \\
2 Other Street \\
Town, Postcode

#v(0.8cm)
#align(right, datetime.today().display("[day] [month repr:long] [year]"))

*A short, clear subject line*

Dear Recipient,

Say what you're writing about in the first sentence, then the details.

Kind regards,

#v(1.2cm)
Your Name
`,
};

export const TEMPLATES = [
  { id: "blank", label: "Blank", description: "One empty file", name: "Untitled", files: blank },
  {
    id: "article",
    label: "Article",
    description: "Title, abstract, sections, math and a figure",
    name: "Article",
    files: article,
  },
  {
    id: "book",
    label: "Book",
    description: "A main file, a template and a file per chapter",
    name: "Book",
    files: book,
  },
  {
    id: "letter",
    label: "Letter",
    description: "Addresses, date and signature",
    name: "Letter",
    files: letter,
  },
];
