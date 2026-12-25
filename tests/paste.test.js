// Pasting formatted text as Typst. Node has no DOM, so there's a small one here
// with what paste.js uses.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { escapeMarkup, linkOn, toTypst } from "../src/paste.js";

const VOID = new Set(["br", "hr", "img", "meta"]);

class Node {
  constructor(tagName, attributes = {}, text = null) {
    this.nodeType = text === null ? 1 : 3;
    Object.assign(this, { tagName, attributes, text, childNodes: [] });
  }
  get textContent() {
    return this.text ?? this.childNodes.map((it) => it.textContent).join("");
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  querySelector(selectors) {
    const parts = selectors.split(",").map((it) => /^(\w*)(?:\[(\w+)(?:\*='(.*)')?\])?$/.exec(it));
    const matches = (node) =>
      parts.some(([, tag, name, value = ""]) => {
        if (tag && node.tagName !== tag) return false;
        return !name || (node.attributes[name] ?? null)?.includes(value);
      });
    for (const child of this.childNodes) {
      if (child.nodeType !== 1) continue;
      const found = matches(child) ? child : child.querySelector(selectors);
      if (found) return found;
    }
    return null;
  }
}

function parse(html) {
  const stack = [new Node("body")];
  for (const [, close, tag, rest, text] of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    const parent = stack.at(-1);
    if (text !== undefined) {
      const plain = text
        .replace(/&lt;/g, "<")
        .replace(/&nbsp;/g, "\u00a0")
        .replace(/&amp;/g, "&");
      parent.childNodes.push(new Node(null, {}, plain));
    } else if (close) stack.pop();
    else {
      const attributes = Object.fromEntries(
        [...rest.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value]),
      );
      const node = new Node(tag, attributes);
      parent.childNodes.push(node);
      if (!VOID.has(tag)) stack.push(node);
    }
  }
  return stack[0];
}

const typst = (html) => toTypst(parse(html));

describe("pasting", () => {
  it("leaves alone what has no formatting, and code", () => {
    assert.equal(typst("just text"), null);
    assert.equal(typst("<p>One</p><p>Two</p>"), null);
    assert.equal(typst("<pre><b>let</b> x</pre>"), null);
    const vscode = `<div style="color:#fff;font-family: Menlo, 'Courier New', monospace;font-weight: normal;"><div><span style="font-weight: bold">x</span></div></div>`;
    assert.equal(typst(vscode), null);
  });

  it("keeps headings, emphasis, links and lists", () => {
    assert.equal(
      typst(
        `<h2>Big <i>news</i></h2><p>Some <b>bold</b>, <em>slanted</em> and <b><i>both</i></b>.</p>
         <ul><li>One<ul><li>Inner</li></ul></li><li>Two</li></ul><ol><li>First</li></ol>
         <p>See <a href="https://typst.app/">Typst</a> or <a href="https://a.b">https://a.b</a></p>`,
      ),
      [
        "== Big _news_",
        "Some *bold*, _slanted_ and *_both_*.",
        "- One\n  - Inner\n- Two",
        "+ First",
        'See #link("https://typst.app/")[Typst] or https://a.b',
      ].join("\n\n"),
    );
  });

  it("marks parts of words so that Typst sees it", () => {
    assert.equal(typst("un<b>believ</b>able <b> spaced </b>x"), "un#strong[believ]able *spaced* x");
    assert.equal(typst("H<sub>2</sub>O, x<sup>2</sup>"), "H#sub[2]O, x#super[2]");
    assert.equal(typst("<b>a</b><b>b</b>"), "#strong[a]*b*");
  });

  it("reads what Google Docs makes of bold", () => {
    const docs = `<b style="font-weight:normal;"><p><span style="font-weight:400">Not </span><span style="font-weight:700">bold</span></p></b>`;
    assert.equal(typst(docs), "Not *bold*");
  });

  it("makes tables of tables", () => {
    assert.equal(
      typst(
        "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2 $</td></tr><tr><td>3</td></tr></tbody></table>",
      ),
      "#table(\n  columns: 2,\n  table.header([A], [B]),\n  [1], [2 \\$],\n  [3], [],\n)",
    );
    assert.equal(
      typst(`<table><tr><td colspan="2">x</td></tr><tr><td>1</td><td>2</td></tr></table>`),
      "#table(\n  columns: 2,\n  table.cell(colspan: 2)[x],\n  [1], [2],\n)",
    );
    assert.equal(typst("<table><tr><td>Only <b>this</b></td></tr></table>"), "Only *this*");
  });

  it("keeps code, quotes and line breaks", () => {
    assert.equal(
      typst(`<p>Run <code>a_b</code></p><pre><code class="language-js">let x;\n</code></pre>`),
      "Run `a_b`\n\n```js\nlet x;\n```",
    );
    assert.equal(typst("<blockquote><p>So</p></blockquote>"), "#quote(block: true)[So]");
    assert.equal(typst("<b>a</b><br>b<br>"), "*a* \\\nb");
  });

  it("doesn't let plain text turn into markup", () => {
    assert.equal(
      escapeMarkup("#1 *a* $5 a_b me@x.org a < b <b> [x] ] C:\\x https://a // b"),
      "\\#1 \\*a\\* \\$5 a_b me\\@x.org a < b \\<b> [x] \\] C:\\\\x https://a \\// b",
    );
    assert.equal(
      typst("<p><b>x</b></p><p>- 1</p><p>2. y</p><p>= z</p>"),
      "*x*\n\n\\- 1\n\n2\\. y\n\n\\= z",
    );
  });
});

describe("an address pasted over text", () => {
  it("makes it a link", () => {
    assert.equal(
      linkOn("https://a.org/b?c=1 ", "a *site*"),
      '#link("https://a.org/b?c=1")[a *site*]',
    );
    assert.equal(linkOn("mailto:me@a.org", " me "), ' #link("mailto:me@a.org")[me] ');
    assert.equal(
      linkOn("http://a.org", "with [this] and \\]"),
      '#link("http://a.org")[with [this] and \\]]',
    );
  });

  it("takes its place otherwise", () => {
    assert.equal(linkOn("https://a.org", ""), null);
    assert.equal(linkOn("https://a.org", "https://b.org"), null);
    assert.equal(linkOn("https://a.org", "one\n\ntwo"), null);
    assert.equal(linkOn("https://a.org", "a] b"), null);
    assert.equal(linkOn("https://a.org and more", "a"), null);
    assert.equal(linkOn("text", "a"), null);
  });
});
