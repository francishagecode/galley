// Copies of what isn't saved yet.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Unsaved } from "../electron/unsaved.js";

describe("unsaved text", () => {
  let dir, project, file, other, unsaved;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "galley-unsaved-"));
    project = path.join(dir, "project");
    file = path.join(project, "main.typ");
    other = path.join(dir, "project two", "main.typ");
    for (const each of [file, other]) {
      await mkdir(path.dirname(each), { recursive: true });
      await writeFile(each, "saved");
    }
    unsaved = new Unsaved(path.join(dir, "unsaved"));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  const texts = async (root) => (await unsaved.lost(root)).map(({ text }) => text);
  const forget = async (root) => unsaved.forget((await unsaved.lost(root)).map(({ id }) => id));

  it("is there for its project, or its file, until it's dropped or answered", async () => {
    assert.deepEqual(await unsaved.lost(project), []);
    await unsaved.keep(file, "never");
    await unsaved.drop([file, path.join(dir, "never.typ")]);
    assert.deepEqual(await texts(project), []);
    await unsaved.keep(file, "one");
    await unsaved.keep(other, "two");
    unsaved.keep(file, "one, again", { crlf: true });
    const [kept] = await unsaved.lost(project);
    assert.equal(kept.path, file);
    assert.equal(kept.text, "one, again");
    assert.equal(kept.crlf, true);
    assert.ok(Date.now() - kept.at < 5000);
    assert.deepEqual(await texts(other), ["two"]);
    assert.deepEqual(await texts(path.join(dir, "proj")), []);
    await unsaved.forget([kept.id, "../project/main.typ"]);
    assert.deepEqual(await texts(project), []);
    assert.deepEqual(await texts(other), ["two"]);
  });

  it("isn't written over once it's lost, by what's kept after that", async () => {
    await unsaved.keep(file, "lost");
    assert.deepEqual(await texts(project), ["lost"]);
    await unsaved.keep(file, "new");
    await unsaved.drop([file]);
    assert.deepEqual(await texts(project), ["lost"]);
    // Lost again before that was answered: the newer comes first.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await unsaved.keep(file, "newer");
    assert.deepEqual(await texts(project), ["newer"]);
    await forget(project);
    assert.deepEqual(await texts(project), ["lost"]);
    await forget(project);
    assert.deepEqual(await texts(project), []);
  });

  it("is there for the document another file is part of", async () => {
    const chapter = path.join(dir, "elsewhere", "chapter.typ");
    await unsaved.keep(chapter, "a chapter", { project: file });
    assert.deepEqual(await texts(other), ["two"]);
    assert.deepEqual(await texts(file), ["a chapter"]);
    await forget(file);
  });

  it("says when the file was changed since", async () => {
    const about = async () => {
      const [{ exists, changed }] = await unsaved.lost(file);
      return { exists, changed };
    };
    await unsaved.keep(file, "mine");
    assert.deepEqual(await about(), { exists: true, changed: false });
    await utimes(file, 1, 1);
    assert.deepEqual(await about(), { exists: true, changed: true });
    await rm(file);
    assert.deepEqual(await about(), { exists: false, changed: true });
  });

  it("goes after a long time, and isn't broken by a broken copy", async () => {
    const folder = path.join(dir, "unsaved");
    await writeFile(path.join(folder, `${"0".repeat(20)}.json`), "{");
    assert.deepEqual(await texts(file), ["mine"]);
    for (const name of await readdir(folder)) await utimes(path.join(folder, name), 1, 1);
    await unsaved.keep(other, "three");
    await unsaved.prune();
    assert.deepEqual(await texts(file), []);
    assert.deepEqual(await texts(other), ["three"]);
    assert.equal((await readdir(folder)).length, 1);
  });
});
