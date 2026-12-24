// The page's side of the bridge to the app (android/native and the Kotlin app).
//
// Commands go through `GalleyNative`, an object the app puts in the page; the
// app sends replies, and events, by calling `galleyMessages` with a list of
// them. Commands that start with "app." are the Kotlin app's (Bridge.kt), the
// others are Rust's (android/native/src/lib.rs).
//
// In a desktop browser (`npm run dev:android`) there's no app: Rust is reached
// over HTTP, and dev-app.js stands in for the Kotlin side.

let app = window.GalleyNative;
if (import.meta.env.DEV && !app) app = (await import("./dev-app.js")).createDevApp();

const waiting = new Map(); // call id → { resolve, reject, onEvent }
const listeners = new Map(); // event type → its listeners
// Not from 0: when the page starts over, replies to the one before may still come.
let lastId = Math.floor(Math.random() * 2 ** 30);

/** An Error as Node's file functions give them: with a `code`. */
function failure({ error, code }) {
  return Object.assign(new Error(error), { code });
}

window.galleyMessages = (messages) => {
  for (const message of messages) {
    if (message.id === 0) {
      for (const listener of listeners.get(message.event.type) ?? []) listener(message.event);
      continue;
    }
    const call = waiting.get(message.id);
    if (!call) continue;
    if ("event" in message) {
      call.onEvent?.(message.event);
      continue;
    }
    waiting.delete(message.id);
    if ("error" in message) call.reject(failure(message));
    else call.resolve(message.value);
  }
};

/** Runs a command; resolves to its result. */
export function call(command, args = {}, { onEvent } = {}) {
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject, onEvent });
    app.call(id, command, JSON.stringify(args));
  });
}

/** Runs a command and waits for it, for the few places that can't do otherwise. */
export function callSync(command, args = {}) {
  const answer = JSON.parse(app.sync(command, JSON.stringify(args)));
  if ("error" in answer) throw failure(answer);
  return answer.value;
}

/** Calls back with each event of the app of this type; see Bridge.kt for which. */
export function listen(type, callback) {
  if (!listeners.has(type)) listeners.set(type, []);
  listeners.get(type).push(callback);
}

/**
 * How the app is set up: `{ dirs, env, version }`. `dirs` has `data` (Galley's
 * own files), `cache`, `home`, `projects`, `trash` and `fonts`.
 */
export const setup = callSync("app.setup");

/** Bytes ↔ base64, which is how they cross. */
export function toBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

export function fromBase64(text) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
