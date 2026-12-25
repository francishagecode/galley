// What files were before they were saved over.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { FileHistory, outdated } from "../electron/history.js";
import { parsePatch, textPatch } from "../src/diff.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("earlier versions of files", () => {
  const made = [];
  let dir, file, history;
  const now = Date.now();
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "galley-history-"));
    made.push(dir);
    file = path.join(dir, "main.typ");
    history = new FileHistory(path.join(dir, "kept"));
  });
  after(() => Promise.all(made.map((it) => rm(it, { recursive: true, force: true }))));

  /** Saves `text` at `at`, as the app does. */
  const save = async (text, at, of = file) => {
    await history.before(of, text, at);
    await writeFile(of, text);
    await utimes(of, at / 1000, at / 1000);
    await history.saved(of, text);
  };
  /** What another program does. */
  const write = async (text, at, of = file) => {
    await writeFile(of, text);
    await utimes(of, at / 1000, at / 1000);
  };
  const texts = async (of = file) =>
    Promise.all((await history.versions(of)).map((at) => history.text(of, at)));

  it("are kept once in a while, with the time they were saved", async () => {
    await save("one", now - 60 * MINUTE);
    assert.deepEqual(await texts(), []); // there was nothing before
    await save("two", now - 30 * MINUTE);
    await save("three", now - 29 * MINUTE);
    await save("four", now - 28 * MINUTE);
    assert.deepEqual(await texts(), ["one"]);
    await save("five", now);
    assert.deepEqual(await texts(), ["four", "one"]);
    assert.deepEqual(await history.versions(file), [now - 28 * MINUTE, now - 60 * MINUTE]);
  });

  it("aren't kept twice, or when nothing changes", async () => {
    await save("one", now - 60 * MINUTE);
    await save("one", now - 50 * MINUTE);
    assert.deepEqual(await texts(), []);
    await save("two", now - 40 * MINUTE);
    await save("one", now - 30 * MINUTE);
    await history.replaced(file, "two", now - 20 * MINUTE);
    assert.deepEqual(await texts(), ["two", "one"]);
  });

  it("are kept of a file that wasn't touched for long, and for as long as others", async () => {
    await write("from last year", now - 300 * DAY);
    await save("new", now);
    assert.deepEqual(await texts(), ["from last year"]);
    assert.deepEqual(await history.versions(file), [now - 300 * DAY]);
    await history.prune(now + 80 * DAY);
    assert.deepEqual(await texts(), ["from last year"]);
    await history.prune(now + 91 * DAY);
    assert.deepEqual(await texts(), []);
  });

  it("are kept after a save that changed nothing", async () => {
    await write("one", now - DAY);
    await save("one", now - 2 * MINUTE);
    await save("", now - MINUTE);
    assert.deepEqual(await texts(), ["one"]);
  });

  it("are always kept of what another program wrote", async () => {
    await write("one", now - DAY);
    await save("two", now - 4 * MINUTE);
    await write("theirs", now - 3 * MINUTE);
    await history.replaced(file, "two", now - 3 * MINUTE);
    await save("mine", now - 2 * MINUTE);
    assert.deepEqual((await texts()).sort(), ["one", "theirs", "two"]);
    // But not every time, if it's all theirs.
    for (let i = 60; i > 0; i--) await history.replaced(file, `theirs ${i}`, now - i * 1000);
    assert.equal((await texts()).length, 3);
  });

  it("go along when the file or its folder is renamed", async () => {
    const [chapter, other] = [path.join(dir, "a", "x.typ"), path.join(dir, "ab", "x.typ")];
    for (const it of [chapter, other]) {
      await mkdir(path.dirname(it));
      await save("before", now - HOUR, it);
      await save("after", now, it);
    }
    await rename(path.join(dir, "a"), path.join(dir, "b"));
    await history.moved(path.join(dir, "a"), path.join(dir, "b"));
    assert.deepEqual(await texts(path.join(dir, "b", "x.typ")), ["before"]);
    assert.deepEqual(await texts(chapter), []);
    assert.deepEqual(await texts(other), ["before"]);
  });

  it("go away when they're old, too much, or not wanted", async () => {
    const times = [0, 1, 2, 3].map((i) => now - 2 * DAY - i * 10 * MINUTE);
    const hours = new Set(times.map((at) => Math.floor(at / HOUR)));
    const gone = (all) => outdated(all.map((at) => ({ at, kept: at })), now).map(({ at }) => at); // prettier-ignore
    assert.equal(times.length - gone(times).length, hours.size);
    assert.deepEqual(gone([now, now - HOUR, now - 91 * DAY]), [now - 91 * DAY]);

    for (let i = 5; i > 0; i--) await history.replaced(file, `text ${i}`, now - i * HOUR);
    await history.prune(now, 60);
    assert.equal((await history.versions(file)).at(0), now - HOUR);
    assert.ok((await history.versions(file)).length < 5);
    await history.prune(now + 100 * DAY);
    assert.deepEqual(await readdir(history.dir), []);
    await history.replaced(file, "x", now);
    await history.clear();
    assert.deepEqual(await texts(), []);
  });

  it("say what's not theirs isn't there", async () => {
    await assert.rejects(history.text(file, "../../main"));
    assert.deepEqual(await history.versions(file), []);
  });
});

describe("the changes between two texts", () => {
  const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`);

  it("are hunks with the lines around them", () => {
    const a = lines(1, 30).join("");
    const b = a
      .replace("line 5\n", "")
      .replace("line 20\n", "line 20!\nand more\n")
      .concat("the end");
    const { patch, added, removed } = textPatch(a, b);
    assert.deepEqual([added, removed], [3, 2]);
    const hunks = parsePatch(patch);
    assert.deepEqual(
      hunks.map(({ oldStart, newStart }) => [oldStart, newStart]),
      [
        [2, 2],
        [17, 16],
        [28, 28],
      ],
    );
    assert.equal(hunks[0].lines.map(({ type }) => type).join(""), "   -   ");
    assert.equal(hunks[1].lines.map(({ type }) => type).join(""), "   -++   ");
    assert.deepEqual(hunks[2].lines.at(-1), { type: "+", text: "the end" });
    assert.deepEqual(textPatch(a, a), { patch: "", added: 0, removed: 0 });
  });

  it("make the one from the other, whatever they are", () => {
    let seed = 7;
    const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const make = () => Array.from({ length: random(25) }, () => `${random(6)}\n`).join("") + (random(2) ? "x" : ""); // prettier-ignore
      const [a, b] = [make(), make()];
      const old = a.split("\n");
      const out = [];
      let at = 0;
      for (const { oldStart, newStart, lines: changed } of parsePatch(textPatch(a, b).patch)) {
        while (at < oldStart - 1) out.push(old[at++]);
        assert.equal(newStart, out.length + 1);
        for (const { type, text } of changed) {
          if (type !== "+") assert.equal(old[at++], text);
          if (type !== "-") out.push(text);
        }
      }
      out.push(...old.slice(at));
      assert.equal(out.filter(Boolean).join("\n"), b.split("\n").filter(Boolean).join("\n"));
    }
  });
});
