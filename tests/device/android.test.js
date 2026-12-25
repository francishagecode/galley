// What only Android itself can show: the app's shell in Kotlin, the programs it came
// with, and the system around them. `npm run test:device`, with a debug APK built and
// an emulator running. Never on a phone: it starts by clearing the app's data.
//
// The interface has its own test, tests/android-ui.test.js, which is much faster.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { _android as android } from "playwright-core";
import { serveProject } from "../git-server.js";

const APP = "com.francishage.galley";
const ACTIVITY = `${APP}/.MainActivity`;
const root = path.join(import.meta.dirname, "../..");
const APK = path.join(root, "android/app/build/outputs/apk/debug/app-debug.apk");
const RELEASE = process.env.GALLEY_RELEASE_APK; // to try as well, if there is one
const SHOTS = path.join(root, "target/device-shots"); // one of each step

const TYPST = "= Tides\n\nThe water *rises* twice a day: $h = a sin(omega t)$.\n";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEUlEQVR4nGNgSJiAB41KTxoAAEZuS1tsb1MAAAAASUVORK5CYII=";

const device = (await android.devices().catch(() => [])).find((d) =>
  d.serial().startsWith("emulator-"),
);

describe("Galley on Android", { skip: !device && !process.env.CI && "no emulator" }, () => {
  let dir, page;
  let gone = false; // the emulator itself, which no step can do anything about
  const run = (...args) =>
    execFileSync("adb", ["-s", device.serial(), ...args], { encoding: "utf8", timeout: 120_000 });
  const adb = (...args) => {
    if (gone) throw new Error("The emulator stopped answering, in an earlier step.");
    try {
      return run(...args);
    } catch (e) {
      // A busy emulator drops the connection now and then.
      if (!/device (offline|'.*' not found)/.test(e.stderr)) throw e;
      execFileSync("adb", ["reconnect", "offline"]);
      try {
        run("wait-for-device");
      } catch (cause) {
        gone = true;
        throw new Error("The emulator stopped answering. That's not the app.", { cause });
      }
      return run(...args);
    }
  };
  const shell = (command) => adb("shell", command);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const inSheet = (text) => page.locator("dialog.sheet[open]").getByText(text, { exact: true });
  const title = (name) => page.locator(".phone-title b", { hasText: name });

  before(async () => {
    assert.ok(device, "there's an emulator");
    dir = mkdtempSync(path.join(os.tmpdir(), "galley-device-"));
    rmSync(SHOTS, { recursive: true, force: true });
    mkdirSync(SHOTS, { recursive: true });
    adb("install", "-r", APK);
    shell(`pm clear ${APP}`);
    shell("settings put secure show_ime_with_hard_keyboard 1");
    shell("cmd uimode night no");
    shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard");
  });

  after(async () => {
    await device?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Waits for `check` to give something, and gives that. Until then it may fail. */
  async function until(what, check, seconds = 30) {
    let cause;
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
      try {
        const found = await check();
        if (found) return found;
      } catch (e) {
        cause = e;
      }
    }
    throw new Error(`Waited for ${what}, for ${seconds} seconds`, { cause });
  }

  async function attach() {
    const web = await device.webView({ pkg: APP }, { timeout: 60_000 });
    page = await web.page();
    page.setDefaultTimeout(30_000);
    // It'd pretend it's light, and that nobody has their animations off.
    await page.emulateMedia({ colorScheme: null, reducedMotion: null });
    await page.locator("body.phone:not(.booting)").waitFor({ timeout: 60_000 });
  }

  /** Taps the text to write there; again, if Android takes too long over its keyboard. */
  const writeAt = (line) =>
    until("the keyboard", async () => {
      await line.click();
      await page.locator("body.writing.keyboard-open").waitFor({ timeout: 12_000 });
      return true;
    });

  /** Asks the app for something, like another app would. */
  const start = (args) => shell(`am start -W -n ${ACTIVITY} ${args}`);

  /** The app that's in front, as Android calls it. */
  const inFront = () => shell("dumpsys activity activities | grep -m1 -i resumedActivity");
  const backInGalley = () => until("Galley to be back", () => inFront().includes(APP));

  /** Taps what says `text` in the system's own windows. */
  async function tapSystem(text) {
    const at = await until(`"${text}" on the screen`, () => {
      // It can't while something moves.
      const ui = shell("uiautomator dump /sdcard/ui.xml >/dev/null && cat /sdcard/ui.xml");
      const nodes = ui.match(/<node [^>]*>/g) ?? [];
      const node = nodes.find((n) => new RegExp(`(text|content-desc)="${text}"`, "i").test(n));
      return node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1);
    });
    const [left, top, right, bottom] = at.map(Number);
    shell(`input tap ${(left + right) >> 1} ${(top + bottom) >> 1}`);
  }

  /** Puts a file in Downloads; gives its address, which like most has no name in it. */
  async function download(name, content) {
    writeFileSync(path.join(dir, name), content);
    adb("push", path.join(dir, name), `/sdcard/Download/${name}`);
    shell("content call --uri content://media --method scan_volume --arg external_primary");
    const id = await until(`${name} to be found`, () => {
      const rows = shell("content query --uri content://media/external/file --projection _id:_display_name"); // prettier-ignore
      return rows.match(new RegExp(`_id=(\\d+), _display_name=${name}\\s`))?.[1];
    });
    return `content://media/external/file/${id}`;
  }

  /** Opens the app like its icon does, once whatever's there is gone. */
  async function restart() {
    shell("input keyevent KEYCODE_HOME");
    await sleep(2000);
    shell(`am force-stop ${APP}`);
    await until("the old page to be gone", () => !device.webViews().some((w) => w.pkg() === APP));
    start("-a android.intent.action.MAIN -c android.intent.category.LAUNCHER");
    await attach();
  }

  // Each step goes on from the one before; after one that fails, from a restart.
  let failed = false;
  let count = 0;
  function step(name, fn) {
    test(name, { timeout: 180_000 }, async () => {
      const again = failed;
      failed = true;
      try {
        if (again) await restart();
        await fn();
        failed = false;
      } finally {
        const file = `${String(++count).padStart(2, "0")} ${name.replace(/\W+/g, " ")}.png`;
        await device.screenshot({ path: path.join(SHOTS, file) }).catch(() => {});
      }
    });
  }

  step("a blank page is ready to write on", async () => {
    start(`-a ${APP}.PAGE`);
    await attach();
    await page.locator("body.writing.keyboard-open").waitFor({ timeout: 60_000 });
    shell("input text Harbours");
    await page.locator(".cm-line", { hasText: "Harbours" }).waitFor();
    await title("Harbours").waitFor();
  });

  step("the Git it came with saves a version", async () => {
    await button("More").click();
    await inSheet("Save this version").click();
    const dialog = page.locator("dialog[open]", { hasText: "Your name on commits" });
    await dialog.locator("input").first().fill("Ada");
    await dialog.locator("input").last().fill("ada@example.com");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.waitFor({ state: "detached" });
    const log = await page.evaluate(
      () => `${globalThis.galley.phone.projectsDir}/Untitled/.git/logs/HEAD`,
    );
    await until("the version", () => shell(`run-as ${APP} cat '${log}'`).includes("Ada <ada@"));
  });

  step("what's shared to it is a note", async () => {
    start(`-a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'Ask about the lighthouse'`); // prettier-ignore
    const note = page.locator("dialog.sheet[open] textarea");
    await note.waitFor();
    assert.equal(await note.inputValue(), "Ask about the lighthouse");
    await button("Save the note").click();
    await until("the note to be in Notes", () =>
      shell(`run-as ${APP} cat files/Projects/Notes/main.typ`).includes("Ask about the lighthouse"),
    );
    await page.locator("dialog.sheet[open]").waitFor({ state: "detached" });
  });

  step("the quick setting writes a note", async () => {
    shell(`cmd statusbar add-tile ${APP}/.NoteTile`);
    shell("cmd statusbar expand-settings");
    await sleep(2000);
    shell(`cmd statusbar click-tile ${APP}/.NoteTile`);
    const note = page.locator("dialog.sheet[open] textarea");
    await note.waitFor();
    shell("cmd statusbar collapse");
    await backInGalley();
    await page.locator("body.keyboard-open").waitFor();
    await until("the note to be over the keyboard", () =>
      note.evaluate((el) => {
        const { height, bottom } = el.getBoundingClientRect();
        return (
          height > 40 &&
          bottom < globalThis.innerHeight &&
          globalThis.innerHeight < globalThis.screen.height * 0.8
        );
      }),
    );
    await sleep(1000); // for the picture of it
  });

  step("back closes a sheet", async () => {
    // The first may only put away the keyboard.
    await until("the sheet to close", async () => {
      if (!(await page.locator("dialog.sheet[open]").count())) return true;
      shell("input keyevent KEYCODE_BACK");
      await sleep(1000);
      return false;
    });
    assert.ok(inFront().includes(APP));
  });

  step("a project comes from a server, and what's changed goes back", async () => {
    const server = await serveProject(path.join(dir, "server"), "afar", {
      "main.typ": "= From afar\n",
    });
    const port = `tcp:${server.host.split(":")[1]}`;
    adb("reverse", port, port); // there, it's this computer's
    try {
      await button("Projects").click();
      await button("New project").click();
      await inSheet("Clone from Git").click();
      const dialog = page.locator("dialog[open]", { hasText: "Clone a repository" });
      await dialog.locator("input").first().fill(server.url);
      await dialog.getByRole("button", { name: "Clone", exact: true }).click();
      await writeAt(page.locator(".cm-line", { hasText: "From afar" }));
      shell("input text Nearer");
      await page.locator(".cm-line", { hasText: "Nearer" }).waitFor();
      await button("More").first().click();
      await inSheet("Save and sync").click();
      await until("the server to have it", () => server.read("main.typ").includes("Nearer"));
      await page.locator("#git-chip.is-busy").waitFor({ state: "detached" }); // before the server goes
      await page.locator("body.writing").waitFor(); // on, where one was
    } finally {
      server.close();
    }
  });

  step("a package comes from Typst Universe", async () => {
    // Which is out of our hands: when it's away, that's not for this test to say.
    const there = await fetch("https://packages.typst.org/preview/index.json").catch(() => null);
    if (!there?.ok) return;
    const address = await download(
      "sum.typ",
      '#import "@preview/example:0.1.0": add\n#set page(width: 200pt, height: 100pt + add(1, 2) * 100pt)\nSum\n',
    );
    start(`-a android.intent.action.VIEW -d ${address} -t application/octet-stream --grant-read-uri-permission`); // prettier-ignore
    await title("sum").waitFor();
    await page.getByRole("tab", { name: "Read" }).click();
    // Twice as high as wide is what the package made of it.
    await until("the page", () =>
      page
        .locator(".page img")
        .first()
        .evaluate((img) => Math.abs(img.naturalHeight / img.naturalWidth - 2) < 0.02),
    );
    await page.getByRole("tab", { name: "Write" }).click();
  });

  step("a Typst file from another app opens", async () => {
    const address = await download("tides.typ", TYPST);
    start(`-a android.intent.action.VIEW -d ${address} -t application/octet-stream --grant-read-uri-permission`); // prettier-ignore
    await title("tides").waitFor();
    await page.locator(".cm-line", { hasText: "The water" }).waitFor();
  });

  step("it's read aloud", async () => {
    if (!/tts/i.test(shell("cmd package query-services -a android.intent.action.TTS_SERVICE")))
      return;
    await button("More").click();
    await inSheet("Listen").click();
    // Past the title: what the voice said has come back to the page.
    await page.locator(".cm-marked", { hasText: "The water" }).waitFor({ timeout: 60_000 });
    // A message comes in, for whose sound it holds; and then it goes on.
    shell("cmd notification post -t Ada message 'Are you there?'");
    await page.locator("body:not(.listening)").waitFor({ timeout: 60_000 });
  });

  step("it's typeset, and shared as a PDF", async () => {
    await page.getByRole("tab", { name: "Read" }).click();
    const paper = page.locator(".page img").first();
    await until("the page", () => paper.evaluate((img) => img.complete && img.naturalWidth > 100));
    await button("Share").click();
    await inSheet("Share PDF").click();
    await until("the ways to share", () => /chooser|resolver/i.test(inFront()));
    await sleep(2000); // for the picture of it
  });

  step("it's saved as a PDF", async () => {
    shell("input keyevent KEYCODE_BACK");
    await backInGalley();
    await button("Share").click();
    await inSheet("Save PDF").click();
    await until("where to save", () => inFront().includes("documentsui"));
    await tapSystem("save");
    await page.getByText("Saved", { exact: true }).waitFor();
    const saved = shell("find /sdcard/ -name 'tides*.pdf' -not -path '*/Android/*'").trim();
    assert.match(shell(`head -c 5 '${saved}'`), /^%PDF-/);
  });

  step("it's printed", async () => {
    await button("Share").click();
    await inSheet("Print").click();
    await until("the print preview", () => inFront().includes("printspooler"));
    await sleep(3000); // for the picture of it
  });

  step("pictures are asked for", async () => {
    shell("input keyevent KEYCODE_BACK"); // out of the print preview
    await backInGalley();
    await download("harbour.png", Buffer.from(PNG, "base64"));
    void page.evaluate(() => (globalThis.picked = globalThis.galley.phone.pickImages()));
    await until("the pictures", () => !inFront().includes(APP));
    await sleep(3000);
    shell("input keyevent KEYCODE_BACK");
    await backInGalley();
    assert.deepEqual(await page.evaluate(() => globalThis.picked), []);
  });

  step("it goes dark with the system", async () => {
    const theme = async () =>
      (await page.locator("body").getAttribute("class")).match(/theme-(\w+)/)[1];
    const light = await theme();
    shell("cmd uimode night yes");
    await until("another theme", async () => (await theme()) !== light);
  });

  step("it goes on after a glance elsewhere", async () => {
    const draws = () =>
      page.evaluate(
        () =>
          new Promise((resolve) => {
            globalThis.requestAnimationFrame(() => resolve(true));
            setTimeout(() => resolve(false), 1000);
          }),
      );
    for (let i = 0; i < 5; i++) {
      shell(`input keyevent KEYCODE_HOME; am start -n ${ACTIVITY}`);
      await backInGalley();
      await sleep(500); // for what leaving set off
      await until("the page to be drawn", draws, 10);
    }
  });

  step("the app's icon has the last projects", () => {
    assert.match(shell(`dumpsys shortcut ${APP}`), /tides/);
  });

  step("everything's there after a restart, and can be undone", async () => {
    const line = (text) => page.locator(".cm-line", { hasText: text });
    await page.getByRole("tab", { name: "Write" }).click();
    await writeAt(line("The water"));
    shell("input text Always");
    await line("Always").waitFor();
    await restart();
    await title("tides").waitFor();
    await line("Always").waitFor();
    await button("Undo").click();
    await line("Always").waitFor({ state: "detached" });
    await line("The water").waitFor();
    await button("Projects").click();
    await page.locator(".project-card", { hasText: "Harbours" }).waitFor();
  });

  step("it works like it's released, too", async () => {
    if (!RELEASE) return;
    adb("uninstall", APP); // which has another key
    adb("install", path.resolve(root, RELEASE));
    start(`-a ${APP}.PAGE`);
    await until("the keyboard", () => shell("dumpsys input_method").includes("mInputShown=true"));
    await sleep(2000);
    shell("input text Harbours");
    // Nobody can look into this one, but what's written is saved: by all its parts together.
    await until("adb to have its rights", () => adb("root").includes("root"));
    await until("what's written", () =>
      shell(`cat /data/data/${APP}/files/Projects/*/main.typ`).includes("Harbours"),
    );
  });
});
