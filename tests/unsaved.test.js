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

  const texts = async (root) => (await unsaved.list(root)).map(({ text }) => text);

  it("is listed for its project, or its file, until it's dropped", async () => {
    assert.deepEqual(await unsaved.list(project), []);
    await unsaved.keep(file, "one");
    await unsaved.keep(other, "two");
    unsaved.keep(file, "one, again");
    assert.deepEqual(await texts(project), ["one, again"]);
    assert.deepEqual(await texts(other), ["two"]);
    assert.deepEqual(await texts(path.join(dir, "proj")), []);
    const [kept] = await unsaved.list(project);
    assert.equal(kept.path, file);
    assert.ok(Date.now() - kept.at < 5000);
    await unsaved.drop([file, path.join(dir, "never.typ")]);
    assert.deepEqual(await texts(project), []);
    assert.deepEqual(await texts(other), ["two"]);
  });

  it("says when the file was changed since", async () => {
    await unsaved.keep(file, "mine");
    assert.equal((await unsaved.list(file))[0].changed, false);
    await utimes(file, 1, 1);
    assert.equal((await unsaved.list(file))[0].changed, true);
    await rm(file);
    assert.equal((await unsaved.list(file))[0].changed, true);
  });

  it("goes after a long time, and isn't broken by a broken copy", async () => {
    const folder = path.join(dir, "unsaved");
    await writeFile(path.join(folder, "broken.json"), "{");
    assert.deepEqual(await texts(file), ["mine"]);
    for (const name of await readdir(folder)) await utimes(path.join(folder, name), 1, 1);
    await unsaved.keep(other, "two");
    await unsaved.prune();
    assert.deepEqual(await texts(file), []);
    assert.deepEqual(await texts(other), ["two"]);
    assert.equal((await readdir(folder)).length, 1);
  });
});
