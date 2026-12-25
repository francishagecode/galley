// Which words are looked up, and which dictionary for.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { Dictionaries, matchLanguage } from "../electron/dictionaries.js";
import { typstLanguage } from "../src/typst-language.js";
import { proseWords, wordList } from "../src/spelling.js";

function words(doc, from = 0, to = doc.length) {
  const state = EditorState.create({ doc, extensions: typstLanguage });
  ensureSyntaxTree(state, doc.length, 5000);
  const found = proseWords(state, from, to);
  for (const it of found) assert.equal(doc.slice(it.from, it.to).replace("’", "'"), it.word);
  return found.map(({ word }) => word);
}

describe("the words to look up", () => {
  it("are those of the prose, in headings and content too", () => {
    assert.deepEqual(words("= Big *news*\nSome _slanted_ text."), [
      ...["Big", "news", "Some", "slanted", "text"],
    ]);
    assert.deepEqual(words('#figure(caption: [Two cats], image("cat.png"))'), ["Two", "cats"]);
  });

  it("leave out code, math, raw text, links, labels and comments", () => {
    const doc = [
      '#let thing = "strng"',
      "$ alpha + xx $ after",
      "`rawtxt` https://exampl.com/pth <lbl> @lbl // coment",
      "```rust\nfn mian() {}\n```",
    ].join("\n");
    assert.deepEqual(words(doc), ["after"]);
  });

  it("leave out names, single letters and parts of words", () => {
    assert.deepEqual(words("LaTeX NASA a h2o 3rd *b*old un-?break-?able fine"), ["fine"]);
  });

  it("have their apostrophes", () => {
    assert.deepEqual(words("don't they’re 'quoted'"), ["don't", "they're", "quoted"]);
  });

  it("are only those asked for", () => {
    assert.deepEqual(words("one two three", 4, 7), ["two"]);
  });
});

it("a word list may have commas and lines", () => {
  assert.deepEqual(wordList(" cetz, typst\nfoo;bar "), ["cetz", "typst", "foo", "bar"]);
  assert.deepEqual(wordList(""), []);
});

describe("dictionaries", () => {
  const available = ["de", "en-GB", "en-US", "pt-BR", "pt-PT"];

  it("are the closest there is", () => {
    assert.equal(matchLanguage(["de-AT"], available), "de");
    assert.equal(matchLanguage(["en-GB"], available), "en-GB");
    assert.equal(matchLanguage(["pt"], available), "pt-BR");
    assert.equal(matchLanguage(["xx", "de"], available), "de");
    assert.equal(matchLanguage(["xx"], available), null);
    assert.equal(matchLanguage(["xx"], []), null);
  });

  function fakeSession(list = available) {
    const session = new EventEmitter();
    session.availableSpellCheckerLanguages = list;
    session.asked = [];
    session.setSpellCheckerLanguages = (codes) => session.asked.push(codes.join());
    return session;
  }

  it("aren't downloaded until they're wanted", async () => {
    const session = fakeSession();
    const dictionaries = new Dictionaries(session, () => ["de-DE"]);
    assert.deepEqual(session.asked, [""]);
    const using = dictionaries.use({ on: true });
    assert.deepEqual(session.asked, ["", "de"]);
    session.emit("spellcheck-dictionary-initialized", {}, "de");
    assert.equal((await using).language, "de");
    assert.equal((await dictionaries.use({ on: false })).language, null);
    assert.equal(session.asked.at(-1), "");
    // It's there already, so there's nothing to wait for.
    assert.equal((await dictionaries.use({ on: true, language: "de" })).language, "de");
  });

  it("are the user's own kind of a language, and none for one there isn't any for", async () => {
    const session = fakeSession();
    const dictionaries = new Dictionaries(session, () => ["fr-FR", "en-GB"]);
    dictionaries.use({ on: true, language: "en" });
    assert.equal(session.asked.at(-1), "en-GB");
    dictionaries.use({ on: true, language: "de" });
    assert.equal(session.asked.at(-1), "de");
    assert.equal((await dictionaries.use({ on: true, language: "ja" })).language, null);
    assert.equal(session.asked.at(-1), "");
    // Where the system's language has none, it's English.
    dictionaries.use({ on: true });
    assert.equal(session.asked.at(-1), "en-GB");
  });

  it("say when they can't be had", async () => {
    const session = fakeSession();
    const using = new Dictionaries(session, () => []).use({ on: true, language: "en-GB" });
    session.emit("spellcheck-dictionary-download-failure", {}, "en-GB");
    await assert.rejects(using, /couldn't be downloaded/);
  });

  it("are the system's own on a Mac", async () => {
    const using = await new Dictionaries(fakeSession([]), () => ["de"]).use({ on: true });
    assert.deepEqual(using, { available: [], language: null });
  });
});
