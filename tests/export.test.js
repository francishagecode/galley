// What's asked of the engine for an export, and how large a presented page is.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { exportNote, exportRequest } from "../src/export.js";
import { fitPage } from "../src/present.js";

const options = { format: "pdf", ppi: 200, pdfStandard: "a-2a,ua-1", pages: " 1-3 " };

describe("exporting", () => {
  it("asks only for what the format has", () => {
    assert.deepEqual(exportRequest({ ...options, source: "/x.typ" }, "/x.pdf"), {
      entry: "/x.typ",
      format: "pdf",
      path: "/x.pdf",
      ppi: null,
      pdfStandards: ["a-2a", "ua-1"],
      pages: "1-3",
    });
    const png = exportRequest({ ...options, format: "png" }, "/x.png");
    assert.deepEqual([png.ppi, png.pdfStandards, png.pages], [200, [], "1-3"]);
    const html = exportRequest({ ...options, format: "html" }, "/x.html");
    assert.deepEqual([html.ppi, html.pdfStandards, html.pages], [null, [], null]);
    assert.equal(exportRequest({ ...options, pages: "  " }, "/x.pdf").pages, null);
  });

  it("says what the files are called", () => {
    const png = { ...options, format: "png", pages: "" };
    assert.match(exportNote(png, 120), /^120 pages .*name-001\.png/);
    assert.equal(exportNote(png, 1), "");
    assert.equal(exportNote({ ...options, pages: "" }, 12), "");
    assert.match(exportNote(options, 12), /tagged/);
  });
});

describe("presenting", () => {
  it("fits a page to the screen either way", () => {
    const screen = { width: 1600, height: 900 };
    assert.deepEqual(fitPage({ width: 160, height: 90 }, screen), screen);
    assert.deepEqual(fitPage({ width: 100, height: 200 }, screen), { width: 450, height: 900 });
    assert.deepEqual(fitPage({ width: 400, height: 100 }, screen), { width: 1600, height: 400 });
  });
});
