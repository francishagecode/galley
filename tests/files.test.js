// Saving, making, renaming and copying files (electron/files.js), and the package list.
import assert from "node:assert/strict";
import {
  chmod,
  link,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFile, duplicateFile, readText, renamePath, writeText } from "../electron/files.js";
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

  it("are saved whole, one save after the other, and leave nothing behind", async () => {
    await writeText(at("save.typ"), "new");
    assert.equal(await text("save.typ"), "new");
    await chmod(at("save.typ"), 0o640);
    const long = "x".repeat(300_000);
    await Promise.all(["one", long, "three"].map((it) => writeText(at("save.typ"), it)));
    assert.equal(await text("save.typ"), "three");
    if (process.platform !== "win32") {
      assert.equal((await stat(at("save.typ"))).mode & 0o777, 0o640);
    }
    const names = await readdir(dir);
    assert.deepEqual(
      names.filter((name) => name.includes("save")),
      ["save.typ"],
    );
  });

  it("are saved in order, whatever is done before and after", async () => {
    const seen = [];
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    const slow = { before: () => wait(40), after: async () => seen.push(await text("order.typ")) };
    const failing = { before: () => Promise.reject(new Error("no")) };
    const saves = [
      writeText(at("order.typ"), "one", slow),
      writeText(at("order.typ"), "two", failing),
      writeText(at("order.typ"), "three"),
    ];
    assert.equal(await readText(at("order.typ")), "three"); // not what's being replaced
    await Promise.all(saves);
    assert.deepEqual(seen, ["one"]);
  });

  const links = process.platform !== "win32"; // making them needs a permission there
  it("stay links when they're saved", { skip: !links }, async () => {
    await writeFile(at("real.typ"), "old");
    await symlink(at("real.typ"), at("link.typ"));
    await link(at("real.typ"), at("hard.typ"));
    await writeText(at("link.typ"), "new");
    assert.equal(await text("real.typ"), "new");
    assert.equal(await text("hard.typ"), "new");
    await rm(at("hard.typ"));
    await writeText(at("link.typ"), "newer");
    assert.equal(await text("real.typ"), "newer");
    assert.equal(await readFile(at("link.typ"), "utf8"), "newer");
  });

  it("are only read as text if they're UTF-8", async () => {
    await writeFile(at("latin.csv"), Buffer.from("José", "latin1"));
    await assert.rejects(readText(at("latin.csv")), /latin\.csv isn't UTF-8/);
    await writeFile(at("bom.csv"), "\ufeffJosé 😀\r\n");
    assert.equal(await readText(at("bom.csv")), "\ufeffJosé 😀\r\n");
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
