const { contextBridge, ipcRenderer } = require("electron");

const arg = process.argv.find((value) => value.startsWith("--artex-dev-origin="));
const devOrigin = arg?.slice("--artex-dev-origin=".length);
const packaged = location.protocol === "artex-local:" && location.host === "workspace";
if (process.isMainFrame && /^\/desktop-review\/?$/.test(location.pathname) &&
    (packaged || (devOrigin && location.origin === devOrigin))) {
  contextBridge.exposeInMainWorld("artexLocalReview", {
    request: (route, method, body) => ipcRenderer.invoke("artex:review", route, method, body),
  });
}
