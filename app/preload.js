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
  ready: () => ipcRenderer.send("app:ready"),
  // Images: move inline images to the attachments folder / put them back inside a text for export.
  externalizeImages: text => ipcRenderer.invoke("images:externalize", text),
  inlineImages: text => ipcRenderer.invoke("images:inline", text),
  copyImage: src => ipcRenderer.invoke("images:copy", src),
  // 사내 웹: a separate, sandboxed view drawn over the page area (the web page itself gets nothing from here).
  web: {
    open: url => ipcRenderer.invoke("web:open", url),
    bounds: rect => ipcRenderer.send("web:bounds", rect),
    nav: action => ipcRenderer.send("web:nav", action),
    onState: callback => ipcRenderer.on("web:state", (_event, state) => callback(state))
  },
  // Answer to a "flush" command: everything typed has been handed to the app for saving.
  flushed: () => ipcRenderer.send("app:flushed")
});
