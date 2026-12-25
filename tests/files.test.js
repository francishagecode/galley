// Making, renaming and copying files (electron/files.js), and the package list.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFile, duplicateFile, renamePath } from "../electron/files.js";
import { compareVersions, newestPackages, PackageIndex } from "../electron/packages.js";

describe("a project's files", () => {
  let dir;
  const at = (...parts) => path.join(dir, ...parts);
  const text = (...parts) => readFile(at(...parts), "utf8");
  before(async () => (dir = await mkdtemp(path.join(os.tmpdir(), "galley-files-"))));
  after(() => rm(dir, { recursive: true, force: true }));

  it("are made with the folders they're in", async () => {
    await createFile(at("chapters", "one.typ"), "= One\n");
    assert.equal(await text("chapters", "one.typ"), "= One\n");
  });

  it("never replace one that's there", async () => {
    await createFile(at("two.typ"), "two");
    await assert.rejects(createFile(at("two.typ")), /already something called two\.typ/);
    await assert.rejects(renamePath(at("chapters", "one.typ"), at("two.typ")), /already/);
    assert.equal(await text("two.typ"), "two");
    assert.equal(await text("chapters", "one.typ"), "= One\n");
  });

  it("are renamed, moved and copied", async () => {
    await renamePath(at("two.typ"), at("parts", "Two.typ"));
    assert.equal(await text("parts", "Two.typ"), "two");
    await renamePath(at("parts", "Two.typ"), at("parts", "two.typ"));
    const copy = await duplicateFile(at("parts", "two.typ"));
    assert.equal(copy, at("parts", "two copy.typ"));
    assert.equal(await duplicateFile(copy), at("parts", "two copy 2.typ"));
    assert.equal(await text("parts", "two copy 2.typ"), "two");
  });

  it("can't have names other systems don't allow", async () => {
    for (const name of ["a:b.typ", "what?.typ", "dot."]) {
      await assert.rejects(createFile(at(name)), /can't be the name/);
    }
  });
});

describe("the package list", () => {
  const index = [
    { name: "cetz", version: "0.9.0", description: "Old" },
    { name: "cetz", version: "0.10.1", description: "Drawing", keywords: ["draw", "plot"] },
    { name: "acro", version: "1.0.0" },
    { broken: true },
  ];

  it("keeps the newest version of each", () => {
    assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
    assert.deepEqual(newestPackages(index), [
      { name: "acro", version: "1.0.0", description: "", keywords: "" },
      { name: "cetz", version: "0.10.1", description: "Drawing", keywords: "draw plot" },
    ]);
  });

  it("leaves out versions for a newer Typst, and says which have a template", () => {
    const template = { path: "template", entrypoint: "main.typ", thumbnail: "t.png" };
    const next = { name: "acro", version: "2.0.0", compiler: "0.16.0" };
    const thesis = { name: "thesis", version: "1.0.0", compiler: "0.13.0", template };
    const list = newestPackages([...index, next, thesis], "0.15.1");
    assert.equal(list.find((it) => it.name === "acro").version, "1.0.0");
    assert.deepEqual(list.at(-1).template, { path: "template", entrypoint: "main.typ" });
    assert.equal(newestPackages([next])[0].version, "2.0.0");
  });

  it("is downloaded once a day, and does without a connection", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "galley-packages-"));
    try {
      const file = path.join(dir, "packages.json");
      let online = false;
      let downloads = 0;
      const fetch = async () => {
        if (!online) throw new Error("offline");
        downloads++;
        return new Response(JSON.stringify(index));
      };
      const list = new PackageIndex({ file, fetch });
      await assert.rejects(list.list(), /Couldn't get the list of packages: offline/);
      online = true;
      assert.equal((await list.list()).length, 2);
      await list.list();
      assert.equal(downloads, 1);

      online = false;
      const old = new Date(Date.now() - 3 * 24 * 3600e3);
      await utimes(file, old, old);
      assert.equal((await list.list()).length, 2);
      await writeFile(file, "[]");
      assert.equal((await list.list()).length, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
