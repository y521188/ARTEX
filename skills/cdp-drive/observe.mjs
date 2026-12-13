// Observation only. Connects to 127.0.0.1, counts dialogs, hashes visible text
// inside the page, and saves a screenshot. It does not click, type, or navigate.
// Usage: node observe.mjs --port 9222 --out before

import { writeFileSync } from "node:fs";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i === -1 || !process.argv[i + 1]) return fallback;
  return process.argv[i + 1];
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

function loopback(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1";
}

const port = String(arg("--port", ""));
const out = String(arg("--out", "snapshot")).replace(/[^A-Za-z0-9._-]/g, "") || "snapshot";
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  fail("pass --port with a TCP port. This script only talks to 127.0.0.1.");
}
if (typeof WebSocket !== "function" || typeof fetch !== "function") {
  fail("need Node 22 or newer (global fetch and WebSocket).");
}

const list = await fetch(`http://127.0.0.1:${port}/json/list`);
if (!list.ok) fail(`devtools list returned HTTP ${list.status}`);
const targets = await list.json();
const page = (Array.isArray(targets) ? targets : []).find((item) => item && item.type === "page" && item.webSocketDebuggerUrl);
if (!page) fail("no page target on this port. Ask the person to start the app with the debug port.");

const socketURL = new URL(page.webSocketDebuggerUrl);
if (socketURL.protocol !== "ws:" && socketURL.protocol !== "wss:") fail("refusing a non-websocket debugger URL");
if (!loopback(socketURL.hostname)) fail(`refusing debugger host ${socketURL.hostname}; only 127.0.0.1, localhost, or ::1`);

const ws = new WebSocket(socketURL.href);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", () => reject(new Error("devtools socket failed")), { once: true });
});

let next = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  const wait = pending.get(msg.id);
  if (!wait) return;
  pending.delete(msg.id);
  if (msg.error) wait.reject(new Error(msg.error.message || "devtools error"));
  else wait.resolve(msg.result || {});
});

function call(method, params) {
  const id = ++next;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

await call("Runtime.enable");
await call("Page.enable");
const evaluated = await call("Runtime.evaluate", {
  expression: `(() => {
    const text = document.body ? document.body.innerText : "";
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash, 31) + text.charCodeAt(i) | 0;
    return {
      dialogs: document.querySelectorAll("dialog,[role=dialog]").length,
      textLength: text.length,
      textHash: hash >>> 0
    };
  })()`,
  returnByValue: true,
});
const counts = evaluated.result && evaluated.result.value ? evaluated.result.value : {};
const shot = await call("Page.captureScreenshot", { format: "png" });
const png = `${out}.png`;
writeFileSync(png, Buffer.from(shot.data || "", "base64"));
const summary = {
  port: Number(port),
  title: page.title || "",
  url: page.url || "",
  dialogs: counts.dialogs ?? null,
  textLength: counts.textLength ?? null,
  textHash: counts.textHash ?? null,
  screenshot: png,
};
writeFileSync(`${out}.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
ws.close();
