// Sandboxed preload: CommonJS, and only contextBridge and ipcRenderer. These functions reach the screen; the main process answers only the gateway's origin, and the Pi version ones only an admin.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cowork", {
  pickFolder: () => ipcRenderer.invoke("cowork:pick-folder"),
  readCards: () => ipcRenderer.invoke("cowork:read-cards"),
  writeCards: (cards) => ipcRenderer.invoke("cowork:write-cards", cards),
  piVersions: () => ipcRenderer.invoke("cowork:pi-versions"),
  installPi: (version) => ipcRenderer.invoke("cowork:pi-install", version),
  removePi: (version) => ipcRenderer.invoke("cowork:pi-remove", version),
  attention: (on) => ipcRenderer.invoke("cowork:attention", on === true),
});
