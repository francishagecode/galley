// Adding sources by their DOI (src/sources.js and electron/doi.js).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lookUpDoi } from "../electron/doi.js";
import { entriesIn, findDoi, readEntry, sameDoi, sourceKey, writeEntry } from "../src/sources.js";

// As doi.org gives them.
const SHANNON =
  " @article{Shannon_1948, title={A Mathematical Theory of Communication}, volume={27}, ISSN={0005-8580}, url={http://dx.doi.org/10.1002/j.1538-7305.1948.tb01338.x}, DOI={10.1002/j.1538-7305.1948.tb01338.x}, number={3}, journal={Bell System Technical Journal}, author={Shannon, C. E.}, year={1948}, month=July, pages={379–423} }\n";
const ARXIV = `@misc{https://doi.org/10.48550/arxiv.1706.03762,
  doi = {10.48550/ARXIV.1706.03762},
  url = {https://arxiv.org/abs/1706.03762},
  author = {Vaswani, Ashish and Shazeer, Noam},
  keywords = {Computation and Language (cs.CL)},
  title = {Attention Is All You Need},
  year = {2017},
  copyright = {arXiv.org perpetual, non-exclusive license}
}`;

describe("a DOI", () => {
  it("is found on its own, in an address and in a sentence", () => {
    const doi = "10.1016/S0140-6736(97)11096-0";
    assert.equal(findDoi(doi), doi);
    assert.equal(findDoi(` https://doi.org/${encodeURIComponent(doi)} `), doi);
    assert.equal(findDoi(`doi:${doi}`), doi);
    assert.equal(findDoi(`(see ${doi}).`), doi);
    assert.equal(
      findDoi("https://dl.acm.org/doi/10.1145/3292500.3330701"),
      "10.1145/3292500.3330701",
    );
    for (const none of ["", "Shannon 1948", "10.5", "https://example.com/10/2"]) {
      assert.equal(findDoi(none), null);
    }
  });

  it("is known for what's on arXiv", () => {
    const doi = "10.48550/arXiv.1706.03762";
    assert.equal(findDoi("arXiv:1706.03762v5"), doi);
    assert.equal(findDoi("https://arxiv.org/abs/1706.03762"), doi);
    assert.equal(findDoi("https://arxiv.org/pdf/1706.03762v7.pdf"), doi);
    assert.equal(findDoi("arxiv.org/abs/math/0211159"), "10.48550/arXiv.math/0211159");
  });

  it("is the same however it's written", () => {
    assert.ok(sameDoi("https://doi.org/10.1000/ABC", "10.1000/abc"));
    assert.ok(!sameDoi("10.1000/ab", "10.1000/abc"));
  });
});

describe("an entry from doi.org", () => {
  it("is written so that Typst can read it", () => {
    const entry = readEntry(SHANNON);
    assert.equal(
      writeEntry(entry, sourceKey(entry, [])),
      `@article{shannon1948,
  title = {A Mathematical Theory of Communication},
  volume = {27},
  issn = {0005-8580},
  doi = {10.1002/j.1538-7305.1948.tb01338.x},
  number = {3},
  journal = {Bell System Technical Journal},
  author = {Shannon, C. E.},
  year = {1948},
  month = jul,
  pages = {379–423},
}
`,
    );
  });

  it("keeps an address that isn't its DOI, and leaves out what isn't cited", () => {
    const entry = readEntry(ARXIV);
    const text = writeEntry(entry, sourceKey(entry, []));
    assert.match(text, /^@misc\{vaswani2017,\n/);
    assert.match(text, /url = \{https:\/\/arxiv/);
    assert.doesNotMatch(text, /keywords|copyright/);
  });

  it("has its title as text", () => {
    const entry = readEntry(
      '@article{x, title={CO<sub>2</sub> &amp; {NASA}: 5% \\& more}, note = "a {"} b", }',
    );
    const text = writeEntry(entry, "x");
    assert.match(text, /title = \{CO2 \\& \{NASA\}: 5\\% \\& more\}/);
    assert.match(text, /note = \{a \{"\} b\}/);
  });

  it("isn't one when it's cut off", () => {
    assert.equal(readEntry("@article{x, title={A"), null);
    assert.equal(readEntry("<html>"), null);
  });
});

describe("a source's key", () => {
  const entry = (fields) => ({ fields: new Map(Object.entries(fields)) });

  it("is who and when, and nobody else's", () => {
    const by = entry({ author: "Müller-Lüdenscheidt, Hans and Klöbner, D.", year: "1978" });
    assert.equal(sourceKey(by, []), "muller-ludenscheidt1978");
    assert.equal(sourceKey(entry({ author: "Ada Lovelace", year: "1843" }), []), "lovelace1843");
    const taken = ["shannon1948", "shannon1948a"];
    assert.equal(sourceKey(readEntry(SHANNON), taken), "shannon1948b");
    assert.equal(sourceKey(entry({ title: "The Report of It" }), []), "the");
    assert.equal(sourceKey(entry({}), ["source"]), "source-a");
  });

  it("can be read from a bibliography", () => {
    const text = `${ARXIV}\n% @article{no,\n@comment{jabref}\n@string{a = "b"}\n@book{ knuth ,title="T"}\n`;
    assert.deepEqual(entriesIn(text + SHANNON), [
      { key: "https://doi.org/10.48550/arxiv.1706.03762", doi: "10.48550/ARXIV.1706.03762" },
      { key: "knuth", doi: "" },
      { key: "Shannon_1948", doi: "10.1002/j.1538-7305.1948.tb01338.x" },
    ]);
  });
});

describe("looking it up", () => {
  const answer = (status, body) => async () => new Response(body, { status });

  it("asks for BibTeX, by address", async () => {
    let asked;
    const fetch = async (url, { headers }) => {
      asked = [url, headers.Accept];
      return new Response(SHANNON);
    };
    assert.equal(await lookUpDoi("10.1000/a b#c?d(e)", fetch), SHANNON);
    assert.equal(asked[0], "https://doi.org/10.1000/a%20b%23c%3Fd(e)");
    assert.match(asked[1], /x-bibtex/);
  });

  it("says why there's nothing", async () => {
    await assert.rejects(lookUpDoi("10.1/x", answer(404, "")), /doesn't know “10\.1\/x”/);
    await assert.rejects(lookUpDoi("10.1/x", answer(500, "")), /\(500\)/);
    await assert.rejects(lookUpDoi("10.1/x", answer(200, "<html>")), /not in a way/);
    const offline = () => Promise.reject(new TypeError("fetch failed"));
    await assert.rejects(lookUpDoi("10.1/x", offline), /connection/);
  });
});
