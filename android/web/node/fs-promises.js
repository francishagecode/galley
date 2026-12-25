// `node:fs/promises`, the parts the shared code uses, done by Rust (see
// android/native/src/files.rs). Errors have Node's codes ("ENOENT").
import { Buffer } from "buffer/";
import { call, fromBase64, toBase64 } from "../native.js";

const encodingOf = (options) => (typeof options === "string" ? options : options?.encoding);

/** Text as it is, and bytes in base64. */
export function content(data) {
  if (typeof data === "string") return { text: data };
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  return { bytes: toBase64(bytes) };
}

export async function readFile(path, options) {
  const encoding = encodingOf(options);
  if (encoding === "utf8") return call("files.readText", { path });
  const bytes = Buffer.from(fromBase64(await call("files.read", { path })).buffer);
  return encoding ? bytes.toString(encoding) : bytes;
}

export const writeFile = (path, data, options) =>
  call("files.write", { path, ...content(data), new: options?.flag === "wx" });

export async function readdir(path, { withFileTypes = false } = {}) {
  const entries = await call("files.list", { path });
  if (!withFileTypes) return entries.map((entry) => entry.name);
  return entries.map(({ name, dir }) => ({
    name,
    isDirectory: () => dir,
    isFile: () => !dir,
  }));
}

export async function stat(path) {
  const { dir, file, size, modified, mode } = await call("files.stat", { path });
  return { size, mode, mtimeMs: modified, isDirectory: () => dir, isFile: () => file };
}

export const access = async (path) => void (await call("files.stat", { path }));
export const mkdir = (path, { recursive = false } = {}) =>
  call("files.makeDir", { path, recursive });
export const rm = (path, { recursive = false, force = false } = {}) =>
  call("files.remove", { path, recursive, force });
export const rename = (path, to) => call("files.rename", { path, to });
export const copyFile = (path, to, mode = 0) =>
  call("files.copy", { path, to, new: Boolean(mode & 1) });

// For projects made from a template's folder, which there aren't here (yet).
const notHere = async () => {
  throw new Error("Projects can't be made from a template's folder here.");
};
export const cp = notHere;
export const lstat = notHere;
