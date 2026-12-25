import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState } from "@codemirror/state";
import { linkAt } from "../src/links.js";
import { typstLanguage } from "../src/typst-language.js";

/** What's at the "|" in the text, as it's written there. */
function at(marked) {
  const pos = marked.indexOf("|");
  const doc = marked.replace("|", "");
  const link = linkAt(EditorState.create({ doc, extensions: [typstLanguage] }), pos);
  return link && { ...link, from: undefined, to: undefined, text: doc.slice(link.from, link.to) };
}

describe("what the text leads to", () => {
  const url = (address) => ({ url: address, text: address, from: undefined, to: undefined });

  it("is an address, without what comes after it", () => {
    assert.deepEqual(at("See https://ty|pst.app/docs."), url("https://typst.app/docs"));
    assert.deepEqual(at("(|https://a.b/c_(d)), and"), url("https://a.b/c_(d)"));
    assert.deepEqual(at('#link("https://a.b/?x=1&y=[2]|")[x]'), url("https://a.b/?x=1&y=[2]"));
    assert.deepEqual(at("*https://a.b|*"), url("https://a.b"));
    assert.deepEqual(at("a mailto:me@a.b| c"), url("mailto:me@a.b"));
    assert.equal(at("a| https://a.b"), null);
    assert.equal(at("https://a.b, |c"), null);
  });

  it("is a text in quotes, in code", () => {
    const path = (written) => ({
      written,
      text: `"${written}"`,
      from: undefined,
      to: undefined,
    });
    assert.deepEqual(at('#image("img/a|.png", alt: "b")'), path("img/a.png"));
    assert.deepEqual(at('#image("img/a.png", alt: |"b")'), path("b"));
    assert.deepEqual(at('#include "ch/one.typ|"'), path("ch/one.typ"));
    assert.equal(at('He said "ye|s".'), null);
    assert.equal(at('#image("a.png", wi|dth: 1cm)'), null);
  });
});
