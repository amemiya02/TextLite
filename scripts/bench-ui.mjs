// Measures the interface in a real browser engine, so that a change can be compared
// with the version before it:
//
//   npm run build && node scripts/bench-ui.mjs [dist-folder] [--only=name,name]
//
// Serves the built files, drives them in a headless Edge or Chrome with a throwaway
// profile (set BENCH_BROWSER to choose one), and prints one JSON object. Everything
// goes through `window.textlite`, which also exists in older versions.

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const dist = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(root, "dist"));

const BROWSERS = [
  process.env.BENCH_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
const browserPath = BROWSERS.find((p) => p && fs.existsSync(p));
if (!browserPath) throw new Error("No Edge or Chrome found. Set BENCH_BROWSER to the path of one.");

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(dist, name === "/" ? "index.html" : name);
  if (!file.startsWith(dist) || !fs.existsSync(file)) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "textlite-bench-"));
const browser = spawn(browserPath, [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1280,800", "--no-first-run",
  "--disable-extensions", "--disable-background-networking", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });

const endpoint = await new Promise((resolve, reject) => {
  let log = "";
  browser.stderr.on("data", (chunk) => {
    log += chunk;
    const match = /DevTools listening on (ws:\S+)/.exec(log);
    if (match) resolve(match[1]);
  });
  browser.on("exit", () => reject(new Error(`The browser did not start:\n${log}`)));
});

const { port } = new URL(endpoint);
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (socket.onopen = r));
let nextId = 0;
const waiting = new Map();
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  waiting.get(message.id)?.(message);
  waiting.delete(message.id);
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
async function evaluate(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function load() {
  await send("Page.navigate", { url });
  for (;;) {
    if (await evaluate("location.href !== 'about:blank' && !!window.textlite?.ready").catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

// Runs in the page before anything else.
const helpers = () => {
  let app;
  Object.defineProperty(window, "textlite", {
    configurable: true,
    get: () => app,
    set(value) {
      app = value;
      window.readyAt = performance.now();
    },
  });
  const round = (n) => Math.round(n * 100) / 100;
  window.stats = (samples) => {
    const sorted = [...samples].sort((a, b) => a - b);
    const at = (q) => round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]);
    return { n: sorted.length, p50: at(0.5), p99: at(0.99), max: at(1) };
  };
  /** Milliseconds a synchronous step takes, including the style and layout work it causes. */
  window.timed = (fn) => {
    const start = performance.now();
    fn();
    document.body.getBoundingClientRect();
    return performance.now() - start;
  };
  window.frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
  window.pause = (ms) => new Promise((r) => setTimeout(r, ms));
  window.code = (chars) => {
    const lines = [];
    for (let i = 0, size = 0; size < chars; i++) {
      const line = `${"  ".repeat(i % 4)}const value${i} = compute(${i}, "text ${i % 97}"); // note ${i % 13}`;
      lines.push(line);
      size += line.length + 1;
    }
    return lines.join("\n");
  };
};

const scenarios = {
  /** Every step of dragging or toggling something that has nothing to do with the text. */
  async settingWith30Tabs() {
    const { workspace, settings, backend } = window.textlite;
    for (let i = 0; i < 30; i++) {
      await backend.writeFile(`/demo/tabs/f${i}.ts`, window.code(20_000), "UTF-8", false);
      await workspace.openPath(`/demo/tabs/f${i}.ts`);
    }
    await window.pause(500);
    const samples = [];
    for (let i = 0; i < 60; i++) {
      samples.push(window.timed(() => settings.set({ sidebarWidth: 200 + i })));
      await window.frame();
    }
    return window.stats(samples);
  },

  async tabSwitchWith60Tabs() {
    const { workspace, backend } = window.textlite;
    for (let i = 0; i < 60; i++) {
      await backend.writeFile(`/demo/tabs/g${i}.txt`, `file ${i}\n`.repeat(50), "UTF-8", false);
      await workspace.openPath(`/demo/tabs/g${i}.txt`);
    }
    await window.pause(300);
    const docs = [...workspace.docs];
    const samples = [];
    for (let i = 0; i < 120; i++) {
      const start = performance.now();
      await workspace.activate(docs[(i * 7) % docs.length]);
      document.body.getBoundingClientRect();
      samples.push(performance.now() - start);
      await window.frame();
    }
    return window.stats(samples);
  },

  async typingIn3MB() {
    const { workspace, backend } = window.textlite;
    await backend.writeFile("/demo/large.ts", window.code(3_000_000), "UTF-8", false);
    await workspace.openPath("/demo/large.ts");
    await window.pause(1500);
    const samples = [];
    const middle = workspace.view.state.doc.line(20_000).to;
    workspace.view.dispatch({ selection: { anchor: middle }, scrollIntoView: true, userEvent: "select" });
    await window.pause(500);
    for (let i = 0; i < 200; i++) {
      samples.push(
        window.timed(() => {
          const { head } = workspace.view.state.selection.main;
          workspace.view.dispatch({ changes: { from: head, insert: "x" }, selection: { anchor: head + 1 }, userEvent: "input.type" });
        }),
      );
      await window.frame();
    }
    return window.stats(samples);
  },

  /** A folder of 5,000 files, and the cost of opening a small folder next to it. */
  async explorerWith5000Files() {
    const { workspace, backend, runCommand } = window.textlite;
    for (let i = 0; i < 5000; i++) await backend.writeFile(`/big/file-${String(i).padStart(5, "0")}.ts`, "", "UTF-8", false);
    for (let i = 0; i < 5; i++) await backend.writeFile(`/big/a-folder/inner-${i}.ts`, "", "UTF-8", false);
    await workspace.setFolder("/big");
    await window.pause(1500);
    await runCommand("view.explorer");
    const samples = [];
    for (let i = 0; i < 20; i++) {
      const count = () => document.querySelector(".tree").textContent.includes("inner-0.ts");
      const before = count();
      const start = performance.now();
      document.querySelector(".tree-row").click();
      while (count() === before) await Promise.resolve();
      document.body.getBoundingClientRect();
      samples.push(performance.now() - start);
      await window.frame();
    }
    return { ...window.stats(samples), elements: document.querySelectorAll(".tree *").length };
  },

  async quickOpenIn50000Files() {
    const { workspace, backend, runCommand } = window.textlite;
    const parts = ["app", "core", "editor", "render", "utils", "server", "models", "views"];
    const files = Array.from({ length: 50_000 }, (_, i) => `src/${parts[i % 8]}/${parts[(i >> 3) % 8]}/${parts[(i >> 6) % 8]}File${i}.ts`);
    backend.listFiles = async () => ({ files, truncated: false });
    await workspace.setFolder("/demo/src");
    await window.pause(1500);
    await runCommand("go.file");
    const input = document.activeElement;
    const samples = [];
    for (const word of ["editorfile12", "coreutils7", "srvmodel", "view/render3"]) {
      for (let i = 1; i <= word.length; i++) {
        input.value = word.slice(0, i);
        samples.push(window.timed(() => input.dispatchEvent(new Event("input", { bubbles: true }))));
        await window.frame();
      }
    }
    return window.stats(samples);
  },

  /** The palette lists every command; each key filters and redraws it. */
  async paletteTyping() {
    const { runCommand } = window.textlite;
    await runCommand("view.palette");
    const input = document.activeElement;
    const samples = [];
    for (const word of [">toggle side", ">sort lines", ">e"]) {
      for (let i = 1; i <= word.length; i++) {
        input.value = word.slice(0, i);
        samples.push(window.timed(() => input.dispatchEvent(new Event("input", { bubbles: true }))));
        await window.frame();
      }
    }
    return window.stats(samples);
  },
};

const report = {};
try {
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${helpers})()` });
  if (!only || only.includes("startup")) {
    const samples = [];
    await load();
    for (let i = 0; i < 15; i++) {
      await load();
      samples.push(await evaluate("readyAt"));
    }
    report.startup = await evaluate(`stats(${JSON.stringify(samples)})`);
    report.scriptBytes = await evaluate("performance.getEntriesByType('resource').filter((r) => r.name.endsWith('.js')).reduce((n, r) => n + r.decodedBodySize, 0)");
  }
  for (const [name, run] of Object.entries(scenarios)) {
    if (only && !only.includes(name)) continue;
    await evaluate("localStorage.clear()").catch(() => {});
    await load();
    report[name] = await evaluate(`({ ${run} })[${JSON.stringify(name)}]()`);
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await send("Browser.close").catch(() => browser.kill());
  server.close();
  await new Promise((r) => (browser.exitCode != null ? r() : browser.on("exit", r)));
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // The browser may still hold a file; the system cleans its temporary folder.
  }
  process.exit(0);
}
