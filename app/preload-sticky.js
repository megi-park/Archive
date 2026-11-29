// The sticky quick-memo window can only save a memo, close itself, or open the memo list.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sticky", {
  save: memo => ipcRenderer.invoke("sticky:save", memo),
  close: () => ipcRenderer.send("sticky:close"),
  openList: () => ipcRenderer.send("sticky:open-list")
});
