// Printing: the document is written to a PDF, which Chromium's viewer opens in a
// window nobody sees and prints from there, with the system's dialog.

import { app, BrowserWindow } from "electron";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const LONGEST_LOAD = 30_000; // ms
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let folder = null; // of the last one, which may still be open as a PDF

app.on("quit", () => folder && rmSync(folder, { recursive: true, force: true }));

/**
 * Prints what `write(file)` puts in a PDF called `name`; `parent` is the window it's
 * for. Resolves to `{ printed, file }`: whether it was, rather than called off, and
 * the PDF, which is there until the next one or the end. It has a `problem` if there
 * was one with printing.
 */
export async function print({ name, parent, write }) {
  if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
  folder = await mkdtemp(path.join(app.getPath("temp"), "galley-print-"));
  const file = path.join(folder, `${name.replace(/[\\/:*?"<>|]/g, "-") || "document"}.pdf`);
  await write(file);

  const win = new BrowserWindow({
    parent, // so that it closes with it
    show: false,
    webPreferences: { plugins: true, sandbox: true, contextIsolation: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  try {
    await win.loadURL(pathToFileURL(file).href);
    await isShown(win);
    return { file, ...(await printWindow(win)) };
  } catch (e) {
    return { file, printed: false, problem: e.message ?? String(e) };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/** Resolves once the viewer has all of the document; before that, there's one blank page. */
async function isShown(win) {
  const started = Date.now();
  while (Date.now() - started < LONGEST_LOAD) {
    await sleep(100);
    if (win.isDestroyed()) throw new Error("The window was closed.");
    // The viewer is an extension of Chromium's, in a frame of its own. It doesn't tell
    // when it's done, but it has a progress bar.
    const frames = win.webContents.mainFrame.framesInSubtree;
    const viewer = frames.find((frame) => frame.url.startsWith("chrome-extension:"));
    const progress = await viewer
      ?.executeJavaScript(`document.querySelector("pdf-viewer")?.loadProgress_`)
      .catch(() => null);
    if (progress === 100) return;
    // One that has none any more, in some later version.
    if (viewer && typeof progress !== "number" && Date.now() - started > 5000) return;
  }
  throw new Error("The document took too long to load.");
}

function printWindow(win) {
  return new Promise((resolve) => {
    win.once("closed", () => resolve({ printed: false }));
    win.webContents.print({ printBackground: true }, (printed, reason) => {
      const calledOff = printed || /cancell?ed/i.test(reason);
      resolve({ printed, problem: calledOff ? undefined : reason });
    });
  });
}
