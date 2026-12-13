const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const http = require("http");

// A shortcut that starts this process hidden makes Windows treat the new
// window as covered. Chromium then never shows the page surface, so the
// frame stays blank even though the page has loaded.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const ROOT = path.dirname(process.execPath);
const BASE = "http://127.0.0.1:8790";
const PG_ROOT = path.join(process.env.ProgramData || "C:\\ProgramData", "ARTEX", "pg");
const shutdownToken = crypto.randomBytes(32).toString("hex");
let backend = null;
let win = null;
let shutdownPromise = null;

function probe(url, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}
async function waitReady(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await probe(BASE + "/api/ready")) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
function ensurePgsql() {
  const target = path.join(PG_ROOT, "pgsql");
  const marker = path.join(target, "bin", "pg_ctl");
  if (fs.existsSync(marker)) return;
  const src = path.join(ROOT, "pgsql");
  if (!fs.existsSync(src)) throw new Error("pgsql/ is missing next to the app");
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(src, target, { recursive: true });
  fs.writeFileSync(marker, "");
}
async function startBackend() {
  if (await probe(BASE + "/api/ready")) return;
  ensurePgsql();
  backend = spawn(path.join(ROOT, "artex.exe"), ["-embedded-pg", "-addr", "127.0.0.1:8790", "-proxy=", "-shared-browser"], {
    cwd: ROOT,
    windowsHide: true,
    env: {
      ...process.env,
      ARTEX_LOCAL_AUTH: "1",
      ARTEX_OS_USER: process.env.USERNAME || "",
      ARTEX_ALLOW_UNISOLATED: "1",
      ARTEX_SANDBOX: "off",
      ARTEX_NO_BROWSER: "1",
      ARTEX_SHUTDOWN_TOKEN: shutdownToken,
    },
    stdio: "ignore",
  });
  if (!(await waitReady(180000))) throw new Error("本地服务没有在 180 秒内就绪。请查看 %ProgramData%\\ARTEX 下的日志。");
}
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#0b0b0c",
    title: "ARTEX",
    icon: path.join(ROOT, "ARTEX.ico"),
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, "preload.js") },
  });
  win.once("ready-to-show", () => {
    if (!win || win.isDestroyed()) return;
    win.show();
    const [w, h] = win.getSize();
    win.setSize(w, h + 1);
    win.setSize(w, h);
  });
  win.loadURL(BASE + "/login");
  win.on("closed", () => { win = null; });
}
function requestShutdown() {
  const target = new URL(BASE);
  return new Promise((resolve) => {
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: "/api/shutdown",
      method: "POST",
      headers: { "X-ARTEX-Shutdown": shutdownToken, "Content-Length": "0" },
      timeout: 3000,
    }, (res) => { res.resume(); resolve(res.statusCode === 202); });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.end();
  });
}
function waitExit(child, ms) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(false), ms);
    child.once("exit", () => { clearTimeout(timer); resolve(true); });
  });
}
function stopBackend() {
  if (!shutdownPromise) {
    shutdownPromise = (async () => {
      const child = backend;
      backend = null;
      if (!child) return;
      const accepted = await requestShutdown();
      if (!accepted) {
        try { child.kill(); } catch {}
        return;
      }
      // Drain in-flight work, then pg_ctl stop. Killing sooner leaves the
      // database process holding the data directory for the next launch.
      const exited = await waitExit(child, 45000);
      if (!exited) {
        try { child.kill(); } catch {}
      }
    })();
  }
  return shutdownPromise;
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  ipcMain.handle("artex:pick-folder", async () => {
    if (!win) return "";
    const result = await dialog.showOpenDialog(win, {
      title: "选择工作区文件夹",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? "" : result.filePaths[0] || "";
  });
  app.on("second-instance", () => { if (win) { win.show(); win.focus(); } });
  app.whenReady().then(async () => {
    try {
      await startBackend();
      createWindow();
    } catch (err) {
      dialog.showErrorBox("ARTEX 启动失败", String((err && err.message) || err));
      app.quit();
    }
  });
  app.on("window-all-closed", () => { stopBackend().finally(() => app.quit()); });
  app.on("before-quit", (event) => {
    if (!backend) return;
    event.preventDefault();
    stopBackend().finally(() => app.quit());
  });
}
