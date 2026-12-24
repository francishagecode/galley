// Stands in for the Kotlin app when the phone's interface runs in a desktop
// browser (`npm run dev:android`): Rust over HTTP, and a browser's versions of
// what the phone would do. Not part of the app.

const native = (path, body) =>
  fetch(`/native/${path}`, { method: "POST", body: JSON.stringify(body) });

function nativeSync(command, args) {
  const request = new XMLHttpRequest();
  request.open("POST", "/native/sync", false);
  request.send(JSON.stringify({ command, args }));
  return request.responseText;
}

export function createDevApp() {
  const setup = __GALLEY_DEV_SETUP__;
  const cache = setup.dirs.cache;
  const log = []; // what the app was asked for, for tests
  let clipboard = "";
  let count = 0;

  // One at a time, in order: Rust gets the engine's commands in the order they
  // were made, as it does in the app.
  let sending = Promise.resolve();
  const send = (body) => (sending = sending.then(() => native("call", body)).catch(console.error));

  const reply = (id, answer) => window.galleyMessages([{ id, ...answer }]);
  const emit = (event) => window.galleyMessages([{ id: 0, event }]);

  (async function listen() {
    for (;;) {
      try {
        const response = await fetch("/native/messages");
        window.galleyMessages(await response.json());
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  })();

  /** Files from the browser's own picker, copied to the cache as the app does. */
  async function pick({ kind, multiple }) {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = Boolean(multiple);
    input.webkitdirectory = kind === "folder";
    input.accept = { images: "image/*", project: ".typ,.zip" }[kind] ?? "";
    const chosen = new Promise((resolve) => {
      input.addEventListener("change", () => resolve([...input.files]));
      input.addEventListener("cancel", () => resolve([]));
    });
    input.click();
    const files = await chosen;
    if (!files.length) return null;
    const dir = `${cache}/picked/${++count}`;
    const paths = files.map((file) => `${dir}/${file.webkitRelativePath || file.name}`);
    for (const [i, file] of files.entries()) {
      const { toBase64 } = await import("./native.js");
      const bytes = toBase64(new Uint8Array(await file.arrayBuffer()));
      const parent = paths[i].replace(/\/[^/]*$/, "");
      nativeSync("files.makeDir", { path: parent, recursive: true });
      nativeSync("files.write", { path: paths[i], bytes });
    }
    if (kind !== "folder") return paths;
    return [`${dir}/${files[0].webkitRelativePath.split("/")[0]}`];
  }

  const commands = {
    "app.setup": () => setup,
    "app.encrypt": ({ text }) => btoa(unescape(encodeURIComponent(text))),
    "app.decrypt": ({ text }) => decodeURIComponent(escape(atob(text))),
    "app.pick": pick,
    "app.photo": () => pick({ kind: "images" }),
    "app.clipboard": () => clipboard,
    "app.colors": ({ color }) => void (document.documentElement.style.background = color),
  };

  window.galleyDev = {
    log,
    emit,
    setClipboard: (text) => (clipboard = text),
    /** Shows the interface as it is with a keyboard of `height` pixels open. */
    keyboard(height) {
      document.body.style.height = height ? `calc(100% - ${height}px)` : "";
      emit({ type: "keyboard", open: height > 0 });
    },
  };

  return {
    call(id, command, json) {
      if (!command.startsWith("app.")) return void send({ id, command, args: JSON.parse(json) });
      const args = JSON.parse(json);
      log.push({ command, args });
      Promise.resolve()
        .then(() => commands[command]?.(args) ?? null)
        .then(
          (value) => reply(id, { value }),
          (e) => reply(id, { error: e.message }),
        );
    },
    sync(command, json) {
      if (!command.startsWith("app.")) return nativeSync(command, JSON.parse(json));
      return JSON.stringify({ value: commands[command](JSON.parse(json)) });
    },
  };
}
