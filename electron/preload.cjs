// The few native capabilities the frontend needs; it reaches them through
// src/platform.js.
/* global window */
const { contextBridge, ipcRenderer, webFrame, webUtils } = require("electron");

// For channels that answer { value } or { error } (see `handle` in main.js).
async function call(channel, ...args) {
  const result = await ipcRenderer.invoke(channel, ...args);
  if ("error" in result) throw result.error;
  return result.value;
}

// The window buttons are drawn over the title bar, so they're in its colors, and
// as high as it is at the window's zoom.
let titleBarColors = {};
const updateTitleBar = () =>
  ipcRenderer.send("galley:title-bar", { ...titleBarColors, zoom: webFrame.getZoomFactor() });

contextBridge.exposeInMainWorld("galley", {
  invoke: (command, args) => call("galley:invoke", command, args),
  // A line straight from the engine to the page, which gets its end of it as a
  // message: pixels don't have to be copied across the bridge that way.
  live: () => {
    const { port1, port2 } = new MessageChannel();
    ipcRenderer.postMessage("galley:live", null, [port1]);
    window.postMessage("galley:live", "*", [port2]);
  },
  editMenu: (isSelected) => ipcRenderer.send("galley:edit-menu", isSelected),
  open: (options) => ipcRenderer.invoke("galley:open", options),
  save: (options) => ipcRenderer.invoke("galley:save", options),
  ask: (options) => ipcRenderer.invoke("galley:ask", options),
  reveal: (target) => ipcRenderer.invoke("galley:reveal", target),
  paths: () => ipcRenderer.invoke("galley:paths"),
  createProject: (options) => call("galley:create-project", options),
  projects: (method, ...args) => call("galley:projects", method, ...args),
  // { value } or { error }: an Error's extra fields don't survive the bridge, so
  // src/platform.js makes one from it.
  git: (method, ...args) => ipcRenderer.invoke("galley:git", method, ...args),
  onGitProgress: (callback) =>
    ipcRenderer.on("galley:git-progress", (_event, progress) => callback(progress)),
  onGitChanged: (callback) => ipcRenderer.on("galley:git-changed", () => callback()),
  watch: (root) => ipcRenderer.invoke("galley:watch", root),
  onFilesChanged: (callback) =>
    ipcRenderer.on("galley:files-changed", (_event, change) => callback(change)),
  takeLaunchTarget: () => ipcRenderer.invoke("galley:take-launch-target"),
  onOpenRequest: (callback) => ipcRenderer.on("galley:open", (_event, target) => callback(target)),
  onCloseRequested: (callback) => ipcRenderer.on("galley:close-requested", () => callback()),
  closeWindow: () => ipcRenderer.invoke("galley:close-window"),
  stayOpen: () => ipcRenderer.invoke("galley:stay-open"),
  setTitleBarColors(colors) {
    titleBarColors = colors;
    updateTitleBar();
  },
  setZoom(factor) {
    if (Math.abs(webFrame.getZoomFactor() - factor) < 0.001) return;
    webFrame.setZoomFactor(factor);
    updateTitleBar();
  },
  // Those of `words` that aren't in the dictionary in use, and what one might be.
  misspelled: (words) => words.filter((word) => webFrame.isWordMisspelled(word)),
  spellings: (word) => webFrame.getWordSuggestions(word),
  // Where a dropped file is on disk (Electron no longer puts it on `File`).
  pathForFile: (file) => webUtils.getPathForFile(file),
});
