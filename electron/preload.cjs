// The few native capabilities the frontend needs; it reaches them through
// src/platform.js.
const { contextBridge, ipcRenderer, webFrame, webUtils } = require("electron");

// For channels that answer { value } or { error } (see `handle` in main.js).
async function call(channel, ...args) {
  const result = await ipcRenderer.invoke(channel, ...args);
  if ("error" in result) throw result.error;
  return result.value;
}

contextBridge.exposeInMainWorld("galley", {
  invoke: (command, args) => call("galley:invoke", command, args),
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
  setTitleBarColors: (colors) => ipcRenderer.send("galley:title-bar", colors),
  setZoom: (factor) => webFrame.setZoomFactor(factor),
  // Where a dropped file is on disk (Electron no longer puts it on `File`).
  pathForFile: (file) => webUtils.getPathForFile(file),
});
