// The user's own templates.
import assert from "node:assert/strict";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { OwnTemplates } from "../electron/templates.js";

test("own templates are copies of a project, without what's only its own", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "galley-templates-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "Thesis");
  for (const folder of [".git", "chapters"]) {
    await mkdir(path.join(root, folder), { recursive: true });
  }
  await writeFile(path.join(root, ".git", "HEAD"), "x");
  await writeFile(path.join(root, "main.typ"), "= One");
  await writeFile(path.join(root, "chapters", "a.typ"), "= A");
  await symlink("/etc/hostname", path.join(root, "link"));
  const picture = path.join(dir, "p.png");
  await writeFile(picture, "png");

  const own = new OwnTemplates(path.join(dir, "templates"));
  assert.deepEqual(await own.list(), []);
  await own.add({ root, name: " Mine ", entry: path.join(root, "main.typ"), picture });
  const [first] = await own.list();
  assert.equal(first.name, "Mine");
  assert.equal(first.picture, "data:image/png;base64,cG5n");
  const { folder, entrypoint } = await own.get(first.id);
  assert.equal(entrypoint, "main.typ");
  assert.deepEqual((await readdir(folder)).sort(), ["chapters", "main.typ"]);
  assert.equal(await readFile(path.join(folder, "chapters", "a.typ"), "utf8"), "= A");

  // A project that's opened by a link to it is copied as well.
  await symlink(root, path.join(dir, "linked"));
  const linked = path.join(dir, "linked");
  await own.add({ root: linked, name: "Linked", entry: path.join(linked, "main.typ") });
  const other = (await own.list()).find(({ name }) => name === "Linked");
  assert.ok((await lstat((await own.get(other.id)).folder)).isDirectory());
  assert.equal((await own.get(other.id)).entrypoint, "main.typ");
  await own.remove(other.id);

  // One of the same name takes its place; a picture that isn't there is no problem.
  await writeFile(path.join(root, "main.typ"), "= Two");
  await own.add({ root, name: "Mine", entry: null, picture: path.join(dir, "none.png") });
  const all = await own.list();
  assert.equal(all.length, 1);
  assert.equal(all[0].picture, null);
  const now = await own.get(all[0].id);
  assert.equal(now.entrypoint, null);
  assert.equal(await readFile(path.join(now.folder, "main.typ"), "utf8"), "= Two");

  await assert.rejects(own.add({ root, name: "  " }), /name/);
  await assert.rejects(own.get("../../Thesis"), /isn't there/);
  await own.remove("../Thesis");
  await access(root);
  await own.remove(all[0].id);
  assert.deepEqual(await own.list(), []);
});
