// Keeping what a project's preview showed, to show it at once next time.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { LastPages } from "../electron/last-pages.js";

const name = (c, width = 100) => `${c.repeat(32)}-${width}.png`;
const render = async (image) => (image.startsWith("f") ? null : Buffer.from(image));

describe("the last pages", () => {
  let dir;
  before(async () => (dir = await mkdtemp(path.join(os.tmpdir(), "galley-pages-"))));
  after(() => rm(dir, { recursive: true, force: true }));

  const shown = (images) => ({
    request: { root: "/p", entry: "/p/main.typ" },
    pages: [{ hash: "a".repeat(32), width_pt: 1, height_pt: 2 }],
    place: { index: 0, at: 0.5 },
    images,
  });

  it("come back with their images", async () => {
    const store = new LastPages(path.join(dir, "one"));
    assert.equal(await store.load("/p"), null);
    await store.save("/p", shown([name("a"), name("f"), "../../evil.png"]), render);
    const { request, pages, place } = await store.load("/p");
    assert.equal(request.entry, "/p/main.typ");
    assert.equal(pages.length, 1);
    assert.deepEqual(place, { index: 0, at: 0.5 });
    assert.equal(String(await store.image(name("a"))), name("a"));
    assert.equal(await store.image(name("f")), null); // couldn't be made
    assert.equal(await store.image("../pages.json"), null);
  });

  it("only keep the images of the last time", async () => {
    const store = new LastPages(path.join(dir, "two"));
    await store.save("/p", shown([name("a"), name("b")]), render);
    await store.save("/p", shown([name("b"), name("c")]), render);
    const [folder] = await readdir(path.join(dir, "two"));
    const files = await readdir(path.join(dir, "two", folder));
    assert.deepEqual(files.sort(), [name("b"), name("c"), "pages.json"]);
  });

  it("are let go of, and don't matter when they're broken", async () => {
    const store = new LastPages(path.join(dir, "three"));
    for (const id of ["/1", "/2", "/3"]) {
      await store.save(id, shown([]), render);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    await store.prune(2);
    assert.equal(await store.load("/1"), null);
    assert.ok(await store.load("/3"));
    await store.remove("/3");
    assert.equal(await store.load("/3"), null);
    const [folder] = await readdir(path.join(dir, "three"));
    await writeFile(path.join(dir, "three", folder, "pages.json"), "{ nope");
    assert.equal(await store.load("/2"), null);
  });
});
