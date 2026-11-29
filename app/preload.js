// Exposes a small, fixed set of functions to the page (no Node access).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("archiveApp", {
  load: () => ipcRenderer.invoke("workspace:load"),
  save: text => ipcRenderer.invoke("workspace:save", text),
  // Desktop settings: start with Windows, stay in tray, global shortcuts.
  getDesktopSettings: () => ipcRenderer.invoke("desktop:get"),
  setDesktopSettings: partial => ipcRenderer.invoke("desktop:set", partial),
  // Commands from shortcuts / tray / sticky memos, delivered once the page says it is ready.
  onCommand: callback => ipcRenderer.on("app:command", (_event, command) => callback(command)),
  ready: () => ipcRenderer.send("app:ready")
});
