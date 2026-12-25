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

function createDevApp() {
  const setup = __GALLEY_DEV_SETUP__;
  const cache = setup.dirs.cache;
  const log = []; // what the app was asked for, for tests
  let clipboard = "";
  let count = 0;
  let speaking = null;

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
    // A voice nobody hears, which takes a moment for each letter (?pace=60, in ms).
    "app.speak"({ run, first, sentences }) {
      clearTimeout(speaking);
      const pace = Number(new URLSearchParams(location.search).get("pace") ?? 60);
      const say = (i) => {
        emit({ type: "speech", run, at: first + i, state: "start" });
        speaking = setTimeout(() => {
          if (i + 1 < sentences.length) say(i + 1);
          else emit({ type: "speech", run, at: first + i, state: "end" });
        }, sentences[i].length * pace);
      };
      say(0);
    },
    "app.hush": () => clearTimeout(speaking),
    "app.colors": (colors) => void Object.assign(window.galleyDev, { colors }),
    // As if the app was opened for something: ?launch={"kind":"page"}
    "app.ready"() {
      const request = new URLSearchParams(location.search).get("launch");
      if (request) emit({ type: "launch", request: JSON.parse(request) });
    },
  };

  // Where the keyboard would be. It comes with the focus, as on a phone, and "k"
  // on a real keyboard with Ctrl and Alt puts it away.
  const KEYBOARD = 300;
  let keyboardOpen = false;
  function keyboard(open) {
    if (open === keyboardOpen) return;
    keyboardOpen = open;
    document.documentElement.style.background = open ? "#2a2b2f" : "";
    document.body.style.height = open ? `calc(100% - ${KEYBOARD}px)` : "";
    for (const dialog of document.querySelectorAll("dialog")) fit(dialog);
    emit({ type: "keyboard", open });
  }
  const fit = (dialog) => {
    dialog.style.height = keyboardOpen ? `calc(100% - ${KEYBOARD}px)` : "";
  };
  new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) if (node.nodeName === "DIALOG") fit(node);
    }
  }).observe(document, { childList: true, subtree: true });
  const TEXT = "textarea, [contenteditable=true], input:not([type=checkbox], [type=range])";
  const follow = () => setTimeout(() => keyboard(Boolean(document.activeElement?.matches(TEXT))));
  document.addEventListener("focusin", follow);
  document.addEventListener("focusout", follow);
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.altKey && e.key === "k") keyboard(!keyboardOpen);
  });

  window.galleyDev = { log, emit, keyboard, setClipboard: (text) => (clipboard = text) };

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

window.GalleyNative ??= createDevApp();
