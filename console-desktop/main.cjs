const { app, BrowserWindow, dialog, ipcMain, Menu, net, safeStorage } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { providers, catalog } = require("./providers.cjs");

const origin = process.env.ARTEX_DESKTOP_DEV_ORIGIN;
const testing = process.argv.includes("--self-test");
if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin ?? "")) {
  throw new Error("Start ARTEX using npm run dev.");
}
const page = origin + "/desktop-review";
const consoleOrigin = "http://localhost:8787";
const dashboard = consoleOrigin + "/dashboard";
let settingsWindow;
let consoleWindow;
app.setName("ARTEX");
app.setPath("userData", testing
  ? process.env.ARTEX_TEST_PROFILE || path.join(app.getPath("temp"), "artex-test-" + randomUUID())
  : path.join(app.getPath("appData"), "ARTEX Review Workspace"));
const directory = path.join(app.getPath("userData"), "workspace");
const credentials = path.join(directory, "model.bin");
async function readConnection() {
  const file = await fs.readFile(credentials).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!file) return { connected: false, provider: "", model: "" };
  const { result } = await safeStorage.decryptStringAsync(file);
  const { provider, model } = JSON.parse(result);
  return { connected: true, provider, model };
}

async function saveConnection(config) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("Windows 密钥保护不可用。");
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(config));
  await fs.mkdir(directory, { recursive: true });
  const temporary = credentials + "." + randomUUID();
  try {
    await fs.writeFile(temporary, encrypted, { flag: "wx" });
    await fs.rename(temporary, credentials);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function connect(input) {
  const { provider } = input;
  const key = typeof input.api_key === "string" ? input.api_key.trim() : "";
  if (typeof provider !== "string" || !Object.hasOwn(providers, provider) ||
      !key || key.length > 512 || !/^[\x21-\x7e]+$/.test(key)) {
    throw new Error("请选择服务商并填写有效的 API Key。");
  }
  const { base, prefix } = providers[provider];
  const headers = provider === "anthropic"
    ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : { Authorization: "Bearer " + key };
  async function request(endpoint) {
    let response;
    try {
      response = testing
        ? provider === "deepseek" && endpoint === "models" && key === "self-test-key"
          ? Response.json({ data: [{ id: "deepseek-chat" }] })
          : new Response(null, { status: 401 })
        : await net.fetch(base + endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(15000) });
    } catch (error) {
      const host = new URL(base).hostname;
      const detail = error.message.includes("ERR_NAME_NOT_RESOLVED") ? "域名无法解析"
        : error.name === "TimeoutError" || error.name === "AbortError" ? "请求超时" : "网络请求失败";
      throw new Error("无法连接服务商 " + host + "：" + detail + "。");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("服务商返回 HTTP " + response.status + "，请检查密钥和权限。");
    }
    return response;
  }
  if (provider === "openrouter") await (await request("key")).body?.cancel();
  const { data } = await (await request("models")).json();
  const model = data?.map(({ id }) => typeof id === "string" ? id.replace(/^models\//, "") : "")
    .find((id) => id && (!prefix || id.startsWith(prefix)) && !/(embed|image|speech|audio|tts|whisper|realtime|moderation)/i.test(id));
  if (!model) throw new Error("服务商没有返回可用的文本模型。");
  await saveConnection({ provider, key, model });
  return { connected: true, provider, model };
}

async function openSettings(parent) {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  const window = new BrowserWindow({
    title: "ARTEX · 连接模型", width: 690, height: 660, show: false, parent,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "artex-readonly",
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: ["--artex-dev-origin=" + origin],
    },
  });
  settingsWindow = window;
  window.once("closed", () => {
    settingsWindow = undefined;
    ipcMain.removeHandler("artex:review");
  });
  window.on("page-title-updated", (event) => event.preventDefault());
  const contents = window.webContents;
  if (testing) contents.on("console-message", (event) => {
    if (event.level === "error") console.error(event.message);
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const name of ["will-navigate", "will-redirect"]) {
    contents.on(name, (event) => {
      if (new URL(event.url).href !== page) event.preventDefault();
    });
  }
  contents.session.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    const localAsset = url.origin === origin && (url.pathname.startsWith("/_next/") ||
      ["/logo.webp", "/logo.png", "/favicon.ico", "/icon.png"].includes(url.pathname));
    const hmr = url.protocol === "ws:" && url.host === new URL(origin).host &&
      ["/_next/hmr", "/_next/webpack-hmr"].includes(url.pathname);
    const cancel = details.method !== "GET" || (!localAsset && !hmr && url.href !== page);
    callback({ cancel });
  });
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ipcMain.handle("artex:review", async (event, route, method, body) => {
    if (event.sender !== contents || event.senderFrame?.parent || event.senderFrame?.url !== page) {
      return { error: "无法从此页面读取模型配置。" };
    }
    try {
      if (method === "GET" && route === "/review/providers") return { data: { providers: catalog } };
      if (method === "GET" && route === "/review/connection") return { data: await readConnection() };
      if (method === "PUT" && route === "/review/connection" && typeof body === "string" && body.length <= 4096) {
        return { data: await connect(JSON.parse(body)) };
      }
      if (method === "POST" && route === "/review/open-console") {
        return { data: { status: await openConsole() } };
      }
      return { error: "不支持此操作。" };
    } catch (error) {
      return { error: /^(请选择|无法连接服务商|服务商返回|服务商没有|Windows 密钥保护)/.test(error.message)
        ? error.message : "无法读取或保存模型配置。" };
    }
  });
  try {
    await window.loadURL(page);
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
  if (testing) {
    const waitForText = (selector, text) => contents.executeJavaScript(`new Promise((resolve) => {
      const deadline = Date.now() + 10000;
      const timer = setInterval(() => {
        const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
          .some((element) => element.textContent.trim() === ${JSON.stringify(text)});
        if (found || Date.now() >= deadline) {
          clearInterval(timer);
          resolve(found);
        }
      }, 100);
    })`);
    if (process.argv.includes("--verify-restart")) {
      if (!(await waitForText("p, div", "已保存 DeepSeek · deepseek-chat"))) throw new Error("Saved connection did not survive restarting Electron.");
      if (!(await waitForText("button", "打开原版控制台"))) throw new Error("Console action is missing after restart.");
      if (process.argv.includes("--verify-console")) {
        await contents.executeJavaScript(`[...document.querySelectorAll("button")].find((button) =>
          button.textContent.trim() === "打开原版控制台").click()`);
        const deadline = Date.now() + 10000;
        let localSession = false;
        while (Date.now() < deadline && !localSession) {
          const state = await (consoleWindow
            ? consoleWindow.webContents
                .executeJavaScript('({ url: location.href, signedIn: Boolean(localStorage.getItem("artex_token")) })')
                .catch(() => null)
            : null);
          localSession = Boolean(
            consoleWindow?.isVisible() && state?.signedIn &&
              new URL(state.url).origin === consoleOrigin &&
              !/^\/(login|setup)(\/|$)/.test(new URL(state.url).pathname),
          );
          if (!localSession) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!localSession) {
          throw new Error("The console did not sign in with the local operating-system account.");
        }
      }
      app.exit(0);
      return;
    }
    if ((await readConnection()).connected) throw new Error("Expected a fresh profile.");
    if (!(await waitForText("button", "DeepSeek"))) throw new Error("Provider selection did not render.");
    await contents.executeJavaScript(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "DeepSeek").click()`);
    if (!(await waitForText("label", "API Key"))) throw new Error("API key form did not render.");
    await contents.executeJavaScript(`(() => {
      const input = document.getElementById("review-key");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "self-test-key");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await contents.executeJavaScript(`document.querySelector('button[type="submit"]').click()`);
    if (!(await waitForText("p, div", "已保存 DeepSeek · deepseek-chat"))) throw new Error("Form submission did not show the saved state.");
    if (!(await readConnection()).connected || (await fs.readFile(credentials)).includes("self-test-key")) {
      throw new Error("Encrypted persistence check failed.");
    }
    await window.loadURL(page);
    if (!(await waitForText("button", "打开原版控制台"))) throw new Error("Saved connection did not reopen settings.");
    app.exit(0);
  } else {
    window.show();
  }
}

async function openConsole() {
  if (consoleWindow && !consoleWindow.isDestroyed()) {
    if (!consoleWindow.isVisible()) return "unavailable";
    if (consoleWindow.isMinimized()) consoleWindow.restore();
    consoleWindow.focus();
    return "opened";
  }
  const window = new BrowserWindow({
    title: "ARTEX", width: 1360, height: 900, show: false,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "persist:artex-console",
    },
  });
  consoleWindow = window;
  window.once("closed", () => {
    consoleWindow = undefined;
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.show();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const name of ["will-navigate", "will-redirect"]) {
    window.webContents.on(name, (event) => {
      if (new URL(event.url).origin !== consoleOrigin) event.preventDefault();
    });
  }
  try {
    await window.loadURL(dashboard);
    window.show();
    return "opened";
  } catch {
    if (!window.isDestroyed()) window.destroy();
    return "unavailable";
  }
}

function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "ARTEX", submenu: [
      { label: "连接模型", click: () => {
        openSettings(consoleWindow).catch(() => {
          settingsWindow?.destroy();
          dialog.showErrorBox("无法打开连接模型", "本地模型设置页面加载失败。");
        });
      } },
      { label: "打开原版控制台", click: () => {
        void openConsole().then((status) => {
          if (status === "opened") return;
          dialog.showErrorBox("无法打开 ARTEX", "请确认原版网页服务 http://localhost:8787 已启动。");
        }).catch(() => {
          dialog.showErrorBox("无法打开 ARTEX", "控制台窗口加载失败。");
        });
      } },
      { type: "separator" },
      { role: "quit", label: "退出" },
    ] },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ]));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    const window = consoleWindow?.isVisible() ? consoleWindow : settingsWindow;
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.whenReady().then(async () => {
    installMenu();
    await openSettings();
  }).catch((error) => {
    if (testing) console.error(error.message);
    else dialog.showErrorBox("无法打开 ARTEX", "请确认本地前端已成功启动。");
    app.exit(1);
  });
  app.on("window-all-closed", () => app.quit());
}


