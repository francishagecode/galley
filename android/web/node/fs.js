// `node:fs`: the few places in the shared code that read or write a small file
// and wait for it. See fs-promises.js for the rest.
import { callSync } from "../native.js";
import { content } from "./fs-promises.js";

export const constants = { COPYFILE_EXCL: 1 };

/** Always as text: there's no other use. */
export const readFileSync = (path) => callSync("files.readText", { path });
export const writeFileSync = (path, data) => callSync("files.write", { path, ...content(data) });
export const renameSync = (path, to) => callSync("files.rename", { path, to });

export function existsSync(path) {
  try {
    callSync("files.stat", { path });
    return true;
  } catch {
    return false;
  }
}
