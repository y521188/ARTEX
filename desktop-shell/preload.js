const { contextBridge, ipcRenderer } = require("electron");

// Minimal, explicit bridge: the web UI can ask the desktop shell for a native
// folder picker when opening a workspace folder.
contextBridge.exposeInMainWorld("artex", {
  pickFolder: () => ipcRenderer.invoke("artex:pick-folder"),
});
