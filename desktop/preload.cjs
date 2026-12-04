// Sandboxed preload: CommonJS, and only contextBridge and ipcRenderer. Three functions reach the screen; the main process answers only the gateway's origin.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cowork", {
  pickFolder: () => ipcRenderer.invoke("cowork:pick-folder"),
  readCards: () => ipcRenderer.invoke("cowork:read-cards"),
  writeCards: (cards) => ipcRenderer.invoke("cowork:write-cards", cards),
});
