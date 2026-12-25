// The list of projects both apps keep: what it remembers of each, and for how long.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ProjectStore } from "../host/projects.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "galley-projects-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const store = () => new ProjectStore(dir, { thumbUrl: (name) => name });
const file = path.join(dir, "projects.json");

test("a project opens the way it was left, also under another name", async () => {
  const first = store();
  const id = path.join(dir, "Untitled");
  first.open({ kind: "folder", path: id });
  const places = { "main.typ": { head: 12, top: 0 } };
  const state = { activePath: path.join(id, "main.typ"), viewMode: "preview", places, fit: 130 };
  first.update(id, { entry: path.join(id, "main.typ"), state: { ...state, other: 1 } });
  await first.rename(id, path.join(dir, "Tides"));
  first.flush();

  const { name, entry, state: kept } = store().session();
  assert.equal(name, "Tides");
  assert.equal(entry, path.join(dir, "Tides", "main.typ"));
  assert.deepEqual(kept, { ...state, activePath: entry });
});

test("pinned projects stay, and the 40 opened last", async () => {
  const many = store();
  for (let i = 0; i < 50; i++) {
    many.open({ kind: "folder", path: path.join(dir, `p${i}`) });
    if (i === 0) many.update(path.join(dir, "p0"), { pinned: true });
    many.data.projects.at(-1).lastOpened = i;
  }
  const names = (await many.list()).map((p) => p.name);
  assert.equal(names[0], "p0");
  assert.ok(names.includes("p49") && !names.includes("p1"));
  many.flush();
});

test("a project that was never opened can be pinned", async () => {
  const pins = store();
  const id = path.join(dir, "Copied");
  pins.update(id, { state: { viewMode: "both" } }); // but nothing else makes a record
  assert.equal(
    pins.data.projects.some((p) => p.id === id),
    false,
  );
  pins.update(id, { pinned: true });
  const { name, pinned, lastOpened } = (await pins.list()).find((p) => p.id === id);
  assert.deepEqual({ name, pinned }, { name: "Copied", pinned: true });
  assert.ok(lastOpened);
  pins.flush();
});

test("a damaged list is no reason not to start", async () => {
  writeFileSync(file, JSON.stringify({ version: 1, projects: [{ id: "/a/b", state: {} }] }));
  assert.equal((await store().list())[0].name, "b");
  writeFileSync(file, readFileSync(file, "utf8").slice(0, 20));
  assert.deepEqual(await store().list(), []);
});
