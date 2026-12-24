// The page editor's line to the engine. Answers come as one block of bytes, a
// JSON header and what it points into (see engine/src/live.rs), so that pixels
// and letter positions are never turned into text and back.

/** What an answer has in it: its header, with `bytes` for what it points into. */
export function decode(data) {
  const { buffer, byteOffset } = data;
  const length = new DataView(buffer, byteOffset).getUint32(0, true);
  const json = new TextDecoder().decode(new Uint8Array(buffer, byteOffset + 4, length));
  return { ...JSON.parse(json), bytes: new Uint8Array(buffer, byteOffset + 4 + length) };
}

/** The pixels of a patch (`[x, y, width, height, at]`), without copying them. */
export function pixels(bytes, [, , width, height, at]) {
  const data = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + at, width * height * 4);
  return new ImageData(data, width, height);
}

/**
 * Opens the line. `connect` asks for it, and its end arrives as a message to
 * the window. Returns `ask(kind, args)`, which resolves to a decoded answer.
 */
export function openWire(connect) {
  const waiting = new Map();
  let next = 1;
  let open = null;
  let opening = null;

  function answered({ data: { id, data, error } }) {
    const { resolve, reject } = waiting.get(id) ?? {};
    if (!waiting.delete(id)) return;
    try {
      if (error !== undefined) throw new Error(error);
      resolve(decode(data));
    } catch (e) {
      reject(e);
    }
  }

  // Nobody waits for an answer that can't come, and the next question opens
  // another line.
  function closed() {
    open = opening = null;
    for (const { reject } of waiting.values()) reject(new Error("The engine has gone."));
    waiting.clear();
  }

  const connected = () =>
    (opening ??= new Promise((resolve) => {
      const take = (event) => {
        if (event.source !== window || event.data !== "galley:live") return;
        window.removeEventListener("message", take);
        [open] = event.ports;
        open.onmessage = answered;
        open.addEventListener("close", closed);
        resolve(open);
      };
      window.addEventListener("message", take);
      connect();
    }));

  return (kind, args) =>
    new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      const message = { id, kind, args: JSON.stringify(args) };
      // Right away when it's open: not even a microtask later.
      if (open) open.postMessage(message);
      else connected().then((end) => end.postMessage(message));
    });
}
