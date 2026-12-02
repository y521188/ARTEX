const { spawn } = require("node:child_process");
const { createServer } = require("node:net");
const { once } = require("node:events");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { setTimeout: delay } = require("node:timers/promises");

const frontend = path.resolve(__dirname, "../web");
const next = path.join(frontend, "node_modules/next/dist/bin/next");
const test = process.argv.includes("--self-test");
let devServer;
let desktop;

async function availablePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    child.kill();
  }
}

async function start() {
  if (process.platform !== "win32") throw new Error("ARTEX desktop development requires Windows.");
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  devServer = spawn(process.execPath, [next, "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: frontend,
    stdio: "inherit",
    env: { ...process.env, ARTEX_DESKTOP_DEV: "1", NEXT_PUBLIC_MOCK: "0", NEXT_EXPORT: "0", NEXT_TELEMETRY_DISABLED: "1" },
  });
  devServer.on("error", (error) => console.error(error.message));
  const deadline = Date.now() + 75_000;
  while (devServer.exitCode === null && Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/desktop-review`, { redirect: "error", signal: AbortSignal.timeout(15000) });
      const ready = response.ok;
      await response.body?.cancel();
      if (ready) {
        const electron = require("electron");
        const profile = test ? await fs.mkdtemp(path.join(os.tmpdir(), "artex-test-")) : "";
        async function launch(args) {
          desktop = spawn(electron, [__dirname, ...args], {
            stdio: "inherit",
            env: { ...process.env, ARTEX_DESKTOP_DEV_ORIGIN: origin, ARTEX_TEST_PROFILE: profile },
          });
          const [code] = await once(desktop, "exit");
          return code ?? 1;
        }
        if (!test) return await launch([]);
        const first = await launch(["--self-test"]);
        const verifyConsole = process.argv.includes("--verify-console") ? ["--verify-console"] : [];
        return first || await launch(["--self-test", "--verify-restart", ...verifyConsole]);
      }
    } catch (error) {
      if (desktop) throw error;
      // Wait for Next to accept connections and compile the desktop route.
    }
    await delay(500);
  }
  throw new Error("ARTEX frontend did not start. Check web/node_modules and the Next.js output.");
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stop(desktop);
    stop(devServer);
  });
}

start().then((code) => { process.exitCode = code; }).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => stop(devServer));
