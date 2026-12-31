// Writes a document the way one does on a phone: the Android app's interface in
// Chrome, with the real engine, files and Git behind it (scripts/dev-android.js).
// Skipped where there's no Chrome; GALLEY_CHROME says where it is if not in the
// usual place.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium, devices } from "playwright-core";
import { startAndroidDev } from "../scripts/dev-android.js";
import { serveProject } from "./git-server.js";

const chrome = [
  process.env.GALLEY_CHROME,
  "/opt/pw-browsers/chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((file) => file && existsSync(file));

describe("the phone's interface", { skip: !chrome && "no Chrome" }, () => {
  let dir, dev, browser, page;
  const problems = [];

  before(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "galley-android-"));
    dev = await startAndroidDev({ dir, port: 1530, env: gitSettings(dir), built: true });
    browser = await chromium.launch({ executablePath: chrome });
    const context = await browser.newContext(devices["Pixel 7"]);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => problems.push(e.stack));
    // Like the oldest web views it runs in, which came before this.
    await page.addInitScript(() => delete globalThis.EditContext);
    await page.goto(dev.url);
    await page.locator("body:not(.booting)").waitFor();
  });

  after(async () => {
    await browser?.close();
    await dev?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const project = (...parts) => path.join(dir, "data/Projects", ...parts);
  const trash = () => path.join(dir, "data/Trash");
  const source = (file) => readFileSync(project(file), "utf8");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const inSheet = (text) => page.locator("dialog.sheet[open]").getByText(text, { exact: true });
  const back = () => page.evaluate(() => globalThis.galleyDev.emit({ type: "back" }));
  const type = (text) => page.keyboard.type(text, { delay: 15 });
  // CodeMirror waits a frame with it on Android, which nobody types faster than.
  const enter = async () => {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(50);
  };
  const editorText = () =>
    page.locator(".cm-line").evaluateAll((lines) => lines.map((line) => line.textContent));

  // Each step goes on from the one before, so after one that fails there's no point.
  let failed = false;
  function step(name, fn) {
    test(name, async (t) => {
      if (failed) return t.skip("a step before it failed");
      failed = true;
      await fn();
      failed = false;
    });
  }

  /** Waits until `check` doesn't throw any more. */
  async function eventually(check) {
    for (const end = Date.now() + 8000; ; ) {
      try {
        return await check();
      } catch (e) {
        if (Date.now() > end) throw e;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  step("a new project opens with its page", async () => {
    await button("New project").tap();
    await inSheet("From a template").tap();
    await page.getByRole("dialog").getByLabel("Name").fill("Trip");
    await button("Create").tap();
    await page.locator(".phone-top", { hasText: "Trip" }).waitFor();
    assert.ok(existsSync(project("Trip/main.typ")));
  });

  step("lists continue, and brackets close, as one types", async () => {
    await page.locator(".cm-content").tap();
    await page.locator("body.writing").waitFor();
    await page.keyboard.press("Control+A");
    await type("= The sea");
    await enter();
    await type("- shells");
    await enter();
    await type("salt");
    await enter();
    await enter();
    await type("It is $x^2");
    assert.deepEqual(await editorText(), ["= The sea", "- shells", "- salt", "", "It is $x^2$"]);
  });

  step("the bar's keys follow what's being written", async () => {
    await button("x²").waitFor();
    // As it will look, over the keys, though a name that isn't whole is a mistake.
    const strip = page.locator(".phone.lens-found .preview-scroll");
    await strip.waitFor();
    await type(" + al");
    await page.waitForTimeout(500);
    const inView = await page.locator(".page img").evaluate((img) => {
      const { top, bottom } = globalThis.document
        .querySelector(".preview-scroll")
        .getBoundingClientRect();
      const page = img.getBoundingClientRect();
      return [(top - page.top) / page.height, (bottom - page.top) / page.height];
    });
    assert.ok(inView[0] < 0.2 && inView[1] > 0.12, `${inView}`);
    for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
    await button("Next").tap(); // out of the equation
    await button("Bold").waitFor();
    await type(" and ");
    await button("Bold").tap();
    await type("blue");
    await eventually(async () =>
      assert.equal((await editorText()).at(-1), "It is $x^2$ and *blue*"),
    );
    await eventually(() => assert.match(source("Trip/main.typ"), /\*blue\*/)); // saved by itself
  });

  step("what's pasted in Markdown becomes Typst, unless it shouldn't", async () => {
    const paste = (text) =>
      page.evaluate((text) => {
        const data = new globalThis.DataTransfer();
        data.setData("text/plain", text);
        const event = { clipboardData: data, bubbles: true, cancelable: true };
        globalThis.document.activeElement.dispatchEvent(
          new globalThis.ClipboardEvent("paste", event),
        );
      }, text);
    const markdown = "## Tides\n**High** at \\(t = \\frac{1}{2}\\)";
    await page.keyboard.press("Control+End");
    await enter();
    await paste(markdown);
    const lines = async () => (await editorText()).slice(-2);
    await eventually(async () =>
      assert.deepEqual(await lines(), ["== Tides", "*High* at $t = 1/2$"]),
    );
    await button("Keep it as it was").tap();
    await eventually(async () => assert.deepEqual(await lines(), markdown.split("\n")));
    await page.keyboard.press("Control+Z");
    await eventually(async () => assert.equal((await lines())[0], "== Tides"));
    await page.keyboard.press("Shift+Control+ArrowLeft");
    await page.keyboard.press("Control+End");
    await enter();
    await type("the coast");
    await page.keyboard.press("Shift+Control+ArrowLeft");
    await paste("https://x.org");
    await eventually(async () =>
      assert.equal((await lines())[1], 'the #link("https://x.org")[coast]'),
    );
  });

  step("a table is made in a grid", async () => {
    await page.keyboard.press("Control+End");
    await button("Insert").tap();
    await inSheet("Table").tap();
    const fields = page.locator(".table-grid textarea");
    await fields.nth(0).fill("Day");
    await fields.nth(3).fill("Monday");
    await button("Insert").last().tap();
    await eventually(() =>
      assert.match(source("Trip/main.typ"), /table\.header\(\[Day\], \[\], \[\]\)/),
    );
  });

  step("the pages show what was written", async () => {
    await page.evaluate(() => globalThis.galleyDev.keyboard(false));
    await page.getByRole("tab", { name: "Read" }).tap();
    await page.locator(".page img").first().waitFor();
    await page
      .locator(".error-chip:visible")
      .waitFor({ state: "detached" })
      .catch(() => {});
    const width = await page
      .locator(".page img")
      .first()
      .evaluate((img) => img.naturalWidth);
    assert.ok(width > 400, `a page ${width} pixels wide`);
    await back();
    await page.locator(".cm-content").waitFor();
  });

  step("the document is laid out for the screen, to read it", async () => {
    const paper = async () => Number(await page.locator(".page").first().getAttribute("data-vb-width")); // prettier-ignore
    await page.getByRole("tab", { name: "Read" }).tap();
    const usual = await paper();
    await button("How it's shown").tap();
    await page.getByRole("radio", { name: "Fits the screen" }).tap();
    await page.locator(".preview-scroll.flows:not(.is-turning)").waitFor();
    const narrow = await paper();
    assert.ok(narrow < usual * 0.6, `${narrow} of ${usual}`);
    await button("Larger text").tap();
    await eventually(async () => assert.ok((await paper()) < narrow));
    await page.locator(".preview-scroll.flows:not(.is-turning)").waitFor();
    await back();

    // From a word on it to that word in the text, and back to the real pages.
    const { x, y } = await page.locator(".page").first().boundingBox();
    await page.touchscreen.tap(x + 60, y + 45);
    await button("Edit here").tap();
    await page.locator("body.writing").waitFor();
    await page.evaluate(() => globalThis.galleyDev.keyboard(false));
    await page.getByRole("tab", { name: "Both" }).tap();
    await eventually(async () => assert.equal(await paper(), usual));
    await page.getByRole("tab", { name: "Write" }).tap();
  });

  step("it's read aloud, until something's to be put right", async () => {
    const said = async (text) =>
      eventually(async () => assert.equal((await page.locator(".cm-marked").allTextContents()).join(""), text)); // prettier-ignore
    await page.evaluate(() => globalThis.galleyDev.keyboard(false));
    const before = await page.locator(".cm-content").innerText();
    await button("More").tap();
    await inSheet("Listen").tap();
    const asked = () =>
      page.evaluate(() => {
        const spoken = globalThis.galleyDev.log.filter((e) => e.command === "app.speak");
        return spoken.at(-1).args.sentences;
      });
    const sentences = await asked();
    assert.ok(sentences.length > 1);
    assert.doesNotMatch(sentences.join(" "), /[#*_$]/);
    await page.locator(".cm-marked").first().waitFor();
    // Somewhere else, it goes on from there.
    await page.locator(".phone-title").tap();
    const heading = page.locator("#sidebar-list .outline-item").last();
    const name = await heading.innerText();
    await heading.tap();
    await eventually(async () => assert.equal((await asked())[0], name));
    await page.locator(".cm-marked", { hasText: name }).waitFor();
    await button("Pause").tap();
    const first = (await page.locator(".cm-marked").allTextContents()).join("");
    await button("On a sentence").tap();
    await eventually(async () => assert.notEqual((await page.locator(".cm-marked").allTextContents()).join(""), first)); // prettier-ignore
    await button("Back a sentence").tap();
    await said(first);
    await button("Go on").tap();
    await page.locator(".cm-marked").first().tap();
    await page.locator("body.writing").waitFor();
    await page.evaluate(() => globalThis.galleyDev.keyboard(false));
    await button("Go on").waitFor();
    await back();
    await page.locator("body:not(.listening)").waitFor();
    assert.equal(await page.locator(".cm-content").innerText(), before);
  });

  step("a version is saved with Git in one go", async () => {
    await page.locator(".cm-line", { hasText: /\w/ }).first().tap();
    await page.locator("body.writing").waitFor();
    await button("More").tap();
    await inSheet("Save this version").tap();
    await page.locator("body.writing").waitFor(); // on, where one was
    // Also when Android was still putting the keyboard away for the menu.
    await button("More").tap();
    await inSheet("Settings").waitFor();
    await page.evaluate(async () => {
      const { emit } = globalThis.galleyDev;
      emit({ type: "back" });
      while (globalThis.document.querySelector("dialog.sheet[open]")) await null;
      for (let i = 0; i < 9; i++) await null; // until it's asked for again
      emit({ type: "keyboard", open: false });
    });
    await page.waitForTimeout(400);
    assert.ok(await page.evaluate(() => globalThis.document.activeElement.matches(".cm-content")));
    await page.evaluate(() => globalThis.galleyDev.keyboard(false));
    await eventually(() => {
      const log = execFileSync("git", ["log", "--format=%an", "--name-only"], {
        cwd: project("Trip"),
        encoding: "utf8",
      });
      assert.match(log, /^Ada\n[\s\S]*main\.typ/);
    });
    await eventually(async () => {
      await button("More").tap();
      const versions = inSheet("Earlier versions");
      if (await versions.isVisible()) return versions.tap();
      await back();
      throw new Error("no versions to look at");
    });
    await page.locator("dialog[open]").getByText("Ada").first().waitFor();
    await back();
    await page.locator("dialog[open]").waitFor({ state: "detached" });
  });

  step("the project's card shows its first page", async () => {
    await button("Projects").tap();
    const preview = page.locator(".project-card", { hasText: "Trip" }).locator("img");
    await eventually(async () => {
      assert.ok((await preview.evaluate((img) => img.complete && img.naturalWidth)) > 100);
    });
  });

  step("a quick note goes in Notes, on top", async () => {
    for (const text of ["Buy #1 sunscreen", "Call the hotel @ 5"]) {
      await page.locator(".capture").tap();
      await page.locator("dialog.sheet[open] textarea").fill(text);
      await page.locator("dialog.sheet[open] .note-send").tap();
      await page.locator("dialog.sheet[open]").waitFor({ state: "detached" });
    }
    await eventually(() => {
      const notes = source("Notes/main.typ");
      assert.ok(notes.indexOf("hotel \\@ 5") < notes.indexOf("\\#1 sunscreen"), notes);
    });
  });

  step("what's shared from another app becomes a note", async () => {
    await page.evaluate(() =>
      globalThis.galleyDev.emit({
        type: "launch",
        request: { kind: "share", text: "https://typst.app", files: [] },
      }),
    );
    const field = page.locator("dialog.sheet[open] textarea");
    await field.waitFor();
    assert.match(await field.inputValue(), /https:\/\/typst\.app/);
    await back();
    await page.locator("dialog.sheet[open]").waitFor({ state: "detached" });
  });

  step("a blank page is called what it's about", async () => {
    const bars = () => page.evaluate(() => globalThis.galleyDev.colors);
    await eventually(async () => assert.equal((await bars()).top, "#ffffff"));
    await button("New project").tap();
    // The system's bars go with what's next to them.
    await eventually(async () => {
      const { top, bottom } = await bars();
      assert.notEqual(top, "#ffffff");
      assert.notEqual(top, bottom);
    });
    await inSheet("Blank page").tap();
    await page.locator("body.writing").waitFor();
    assert.equal(await page.locator(".cm-hint").getAttribute("data-hint"), "Title");
    await type("Birds of the *coast*");
    assert.equal(await page.locator(".cm-hint").count(), 0);
    await enter();
    await type("Gulls, mostly.");
    await page.locator(".phone-title", { hasText: "Birds of the coast" }).waitFor();
    await button("Projects").tap();
    await page.locator(".project-card", { hasText: "Birds of the coast" }).waitFor();
    assert.match(source("Birds of the coast/main.typ"), /^= Birds of the \*coast\*\nGulls/);
    // Two from the app's icon, on a phone that has its animations off. One that nothing
    // was written in isn't kept, though the app was closed and opened since.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const newPage = () =>
      page.evaluate(() => globalThis.galleyDev.emit({ type: "launch", request: { kind: "page" } }));
    await newPage();
    await page.locator("body.writing").waitFor();
    await enter();
    await type("Terns, now and then.");
    await eventually(() => assert.match(source("Untitled/main.typ"), /Terns/));
    // Its title is its name, also for a file that's sent.
    await page.evaluate(() => globalThis.galleyDev.keyboard(false));
    await button("Share").tap();
    await inSheet("Share PDF").tap();
    await eventually(async () => {
      const log = await page.evaluate(() => globalThis.galleyDev.log);
      const [file] = log.findLast((entry) => entry.command === "app.share").args.paths;
      assert.equal(file.split("/").pop(), "Terns, now and then.pdf");
    });
    await newPage();
    await eventually(() => assert.ok(existsSync(project("Untitled 2/.git"))));
    await page.evaluate(() => globalThis.galleyDev.emit({ type: "pause" }));
    await page.reload();
    await page.emulateMedia({ reducedMotion: null });
    await page.locator("body:not(.booting) .cm-content").waitFor();
    await button("Projects").tap();
    await eventually(() => assert.deepEqual(readdirSync(project()).sort(), ["Birds of the coast", "Notes", "Terns, now and then", "Trip"])); // prettier-ignore
    await eventually(() => assert.deepEqual(readdirSync(trash()), [])); // nor in the trash
  });

  step("the app comes back where it was, with the text in view", async () => {
    await page.locator(".project-card", { hasText: "Birds of the coast" }).tap();
    await page.getByRole("tab", { name: "Read" }).tap();
    await page.waitForTimeout(700);
    await page.evaluate(() => globalThis.galleyDev.emit({ type: "pause" }));
    await page.waitForTimeout(300);
    await page.reload();
    await page.locator("body:not(.booting) .page img").waitFor();
    await page.waitForTimeout(500); // the zoom adapts to the text once it's there
    const scrolled = await page.locator(".preview-scroll").evaluate((el) => el.scrollTop);
    assert.ok(scrolled < 8, `${scrolled}`);
    await page.getByRole("tab", { name: "Write" }).tap();
    await button("Projects").tap();
  });

  step("what's deleted can still be undone after Android closed the app", async () => {
    const birds = "Birds of the coast/main.typ";
    await page.locator(".project-card", { hasText: "Birds of the coast" }).tap();
    await page.locator(".cm-line", { hasText: "Gulls" }).tap();
    const before = source(birds);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await eventually(() => assert.equal(source(birds).trim(), ""));
    await page.evaluate(() => globalThis.galleyDev.emit({ type: "pause" }));
    await page.waitForTimeout(300);
    await page.reload();
    await page.locator("body:not(.booting) .cm-content").waitFor();
    await button("Undo").first().tap();
    await page.locator(".cm-line", { hasText: "Gulls" }).waitFor();
    await eventually(() => assert.equal(source(birds), before));
    await button("Projects").tap();
  });

  step("opened for something, it opens that and not what was last", async () => {
    await page.locator(".project-card", { hasText: "Birds of the coast" }).tap();
    await page.locator(".cm-content", { hasText: "Gulls" }).waitFor();
    const request = { kind: "project", path: project("Trip") };
    await page.goto(new URL(`?launch=${encodeURIComponent(JSON.stringify(request))}`, page.url()).href); // prettier-ignore
    await page.locator("body:not(.booting) .cm-content", { hasText: "The sea" }).waitFor();
    await page.waitForTimeout(700);
    assert.equal(await page.locator(".phone-title b").textContent(), "Trip");
    await page.goto(new URL("/", page.url()).href);
    await page.locator("body:not(.booting) .cm-content", { hasText: "The sea" }).waitFor();
    // The projects aren't read yet, which isn't to say there are none.
    const empty = page.locator("#home-empty");
    await empty.evaluate((el) => {
      const look = () => (el.dataset.seen ||= el.hidden ? "" : "yes");
      new globalThis.MutationObserver(look).observe(el, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    });
    await button("Projects").tap();
    await page.locator(".project-card", { hasText: "Trip" }).waitFor();
    assert.ok(!(await empty.getAttribute("data-seen")));
  });

  step("what's written is found from the projects screen", async () => {
    const search = page.getByRole("searchbox");
    await search.tap();
    await type("GULL");
    await page.locator(".found-row", { hasText: "Birds of the coast" }).tap();
    await page.locator(".cm-marked", { hasText: /^Gull$/ }).waitFor();
    await button("Projects").tap();
    assert.equal(await search.inputValue(), "");
    await page.locator(".found-row").waitFor({ state: "detached" });
  });

  step("a file from elsewhere becomes a project, once", async () => {
    // Every time, the app copies it to where the page can have it.
    const open = async (text) => {
      const file = path.join(dir, "Harbour.typ");
      writeFileSync(file, text);
      const request = { kind: "open", path: file };
      await page.evaluate((request) => globalThis.galleyDev.emit({ type: "launch", request }), request); // prettier-ignore
      await page.locator(".cm-content", { hasText: text }).waitFor();
    };
    const copies = () => readdirSync(project()).filter((name) => name.startsWith("Harbour"));
    await open("Boats at rest");
    assert.deepEqual(copies(), ["Harbour"]);
    await page.locator(".cm-line").first().tap();
    await page.locator("body.writing").waitFor();
    await open("Boats at rest");
    assert.deepEqual(copies(), ["Harbour"]);
    await page.locator("body:not(.keyboard-open)").waitFor(); // which wasn't for this
    await open("Boats at sea"); // another file of that name
    assert.deepEqual(copies().sort(), ["Harbour", "Harbour 2"]);
    assert.equal(readFileSync(project("Harbour/main.typ"), "utf8"), "Boats at rest");
    await button("Projects").tap();
  });

  step("a project comes from a server, and what's changed goes back", async () => {
    const server = await serveProject(path.join(dir, "server"), "afar", {
      "main.typ": "= From afar\n",
    });
    try {
      if (await button("Projects").isVisible()) await button("Projects").tap();
      await button("New project").tap();
      await inSheet("Clone from Git").tap();
      const dialog = page.locator("dialog[open]", { hasText: "Clone a repository" });
      assert.equal(await dialog.getByText("Location").isVisible(), false);
      await dialog.locator("input").first().fill(server.url);
      await dialog.getByRole("button", { name: "Clone", exact: true }).tap();
      await page.locator(".cm-line", { hasText: "From afar" }).tap();
      await page.keyboard.press("End");
      await type(" and near");
      await eventually(() => assert.match(source("afar/main.typ"), /afar and near/));
      await button("More").tap();
      await inSheet("Save and sync").tap();
      await page.locator(".toast", { hasText: /^Sent / }).waitFor(); // before the server goes
      await eventually(() => assert.match(server.read("main.typ"), /afar and near/));
      // Also when the window looks at the repository just then, as it does all the time.
      for (const [word, before] of Object.entries({ and: 5, on: 30, to: 55, here: 80 })) {
        await page.locator(".cm-line").first().tap();
        await page.keyboard.press("End");
        await type(` ${word}${before}`);
        await button("More").tap();
        await inSheet("Save and sync").waitFor();
        await page.evaluate(async (before) => {
          globalThis.dispatchEvent(new Event("focus")); // looks 200 ms later
          await new Promise((done) => setTimeout(done, 200 - before));
          const items = [...globalThis.document.querySelectorAll("dialog.sheet[open] button")];
          items.find((item) => item.textContent.includes("Save and sync")).click();
        }, before);
        await eventually(() => assert.ok(server.read("main.typ").includes(`${word}${before}`)));
        await page.locator(".toast", { hasText: /^Sent / }).waitFor();
      }
    } finally {
      server.close();
    }
    await button("Projects").tap();
  });

  step("a project goes to the trash and comes back", async () => {
    const card = page.locator(".project-card", { hasText: "Trip" });
    await card.getByRole("button").last().tap();
    await inSheet("Move to the trash").tap();
    await eventually(() => assert.ok(!existsSync(project("Trip"))));
    await button("Undo").tap();
    await eventually(() => assert.ok(existsSync(project("Trip/main.typ"))));
    await card.waitFor();
  });

  step("nothing went wrong along the way", () => assert.deepEqual(problems, []));
});

/** Git as it is on a phone: with nothing set up but a name. */
function gitSettings(dir) {
  return {
    GIT_CONFIG_GLOBAL: path.join(dir, "gitconfig"),
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "Ada",
    GIT_CONFIG_KEY_1: "user.email",
    GIT_CONFIG_VALUE_1: "ada@example.com",
  };
}
