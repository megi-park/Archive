// Exposes only two narrow functions to the page: load and save the workspace.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("archiveApp", {
  load: () => ipcRenderer.invoke("workspace:load"),
  save: text => ipcRenderer.invoke("workspace:save", text)
});
