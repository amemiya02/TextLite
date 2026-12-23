// End-to-end smoke test for the built desktop app (Windows / WebView2).
// Launches the real executable, attaches over the WebView2 DevTools protocol,
// and drives the real UI + Rust backend against a throwaway folder.
//
//   node scripts/smoke-native.mjs [path-to-textlite.exe]
//
// WARNING: this clears TextLite's saved session and settings before and after
// the run, so that it starts from a known state. Don't run it on a machine
// where you care about the current TextLite session.
// Set SMOKE_SHOTS=<dir> to keep the screenshots it takes.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exe = process.argv[2] ?? path.join(root, "src-tauri", "target", "release", "textlite.exe");
const PORT = 9333;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "textlite-smoke-"));
const shots = process.env.SMOKE_SHOTS ?? tmp;
// TEXTLITE_APP_ID: the identifier the executable was built with. A build made with
// another identifier keeps its own state, so the test leaves a real install alone.
const appId = process.env.TEXTLITE_APP_ID ?? "dev.textlite.editor";
// TEXTLITE_APP_VERSION: the version the executable was built as, if not the one in tauri.conf.json.
const appVersion =
  process.env.TEXTLITE_APP_VERSION ??
  JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version;
const stateDir = path.join(process.env.APPDATA ?? "", appId, "state");

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  -- " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (v) => JSON.stringify(v);

// ---- fixtures ---------------------------------------------------------------
const p = (...parts) => path.join(tmp, ...parts);
const GBK_TEXT = "中文编码测试，这是一个足够长的句子用来检测编码。needle\n第二行\n";
const pyGbk = (mode, ...args) =>
  execFileSync("python", [
    "-c",
    mode === "encode"
      ? "import sys; sys.stdout.buffer.write(sys.argv[1].encode('gbk'))"
      : "import sys; sys.stdout.buffer.write(open(sys.argv[1],'rb').read().decode('gbk').encode('utf-8'))",
    ...args,
  ]);

fs.mkdirSync(p("sub"));
fs.mkdirSync(p("ignored"));
fs.writeFileSync(p(".gitignore"), "ignored/\n");
fs.writeFileSync(p("a.txt"), "alpha needle\nbeta\ngamma needle needle\n");
fs.writeFileSync(p("crlf.txt"), "one\r\ntwo\r\nthree\r\n");
fs.writeFileSync(p("classic.txt"), "one\rtwo\r");
fs.writeFileSync(p("mixed.txt"), "one\r\ntwo\r\nthree\n");
if (process.platform === "win32") execFileSync("attrib", ["+h", p("classic.txt")]);
fs.writeFileSync(p("sub", "code.rs"), "fn main() {\n    let needle = 1; // héllo 😀 needle\n}\n");
fs.writeFileSync(p("ignored", "x.txt"), "needle in an ignored folder\n");
fs.writeFileSync(p("gbk.txt"), pyGbk("encode", GBK_TEXT));
fs.writeFileSync(p("utf16.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("wide text needle\n", "utf16le")]));
fs.writeFileSync(p("bin.dat"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1, 2, 3, 0xff, 0xfe, 0x00]));
fs.writeFileSync(p(".editorconfig"), "root = true\n[*.ini]\nindent_style = tab\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n");
fs.writeFileSync(p("sub", "conf.ini"), "[a]\nkey = 1   ");
fs.writeFileSync(p("sub", "tail.log"), "line\n".repeat(400));
fs.writeFileSync(
  p("sub", "dot.png"),
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
);
// Unclosed formatting that a browser would repeat in every later paragraph: quadratic, unless it is kept in check.
fs.writeFileSync(p("sub", "hostile.md"), "<table><b></table>\n\nx\n\n".repeat(500) + "<table></p><b>\n\n\n\nx\n\n".repeat(500) + "\n\n## End\n");
// Tables left open in Markdown cells: each would be inside the one before.
fs.writeFileSync(p("sub", "tables.md"), "|<table>|\n|-|\n" + "|<table>|\n".repeat(8000) + "\n## End\n");
fs.writeFileSync(p("sub", "page.md"), "# Title\n\n![dot](dot.png) and [code](code.rs)\n\n<script>window.pwned = 1</script>\n\n<img src=x onerror=\"window.pwned = 1\">\n\n| a |\n|---|\n| **b** |\n\n"
  // As HTML allows it: a row without its end, and a container closed within a line of text.
  + "<details>\n<summary>s</summary>\n\n<table>\n<tr>\n<td>\n\n**one**\n\n</td>\n<tr><td>two</td></tr>\n</table>\n\nhidden</details>\n\n## After\n\n"
  // Only a real HTML parser gets these right: a link around a table, and tags closed in the wrong order.
  + '<a href="code.rs">\n<table>\n<tr>\n<td>\n\ncell\n\n</td>\n</tr>\n</table>\n</a>\n\n'
  + '<a href="code.rs"><div align="center">x</a></div>\n\n<b><details><summary>s</summary>x</b></details>\n\n### Last\n');
{
  // ~60 MB, 800k lines
  const line = "2026-11-29T08:00:00Z INFO request handled in 12ms by worker-7 /api/v1/items\n";
  const chunk = line.repeat(10000);
  const fd = fs.openSync(p("big.log"), "w");
  for (let i = 0; i < 80; i++) fs.writeSync(fd, chunk);
  fs.closeSync(fd);
}

// ---- app control ------------------------------------------------------------
function launch(args = []) {
  return spawn(exe, args, {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
    stdio: "ignore",
  });
}

async function attach(timeoutMs = 20000) {
  const started = Date.now();
  let target;
  while (Date.now() - started < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = list.find((t) => t.type === "page" && /tauri\.localhost|tauri:/.test(t.url));
      if (target) break;
    } catch {
      // not listening yet
    }
    await sleep(50);
  }
  if (!target) throw new Error("could not find the app page over CDP");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((res) => {
      const n = ++id;
      pending.set(n, res);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  /** Evaluates an async function body in the page and returns its JSON value. */
  const run = async (body) => {
    const r = await send("Runtime.evaluate", {
      expression: `(async () => { ${body} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const failure = r.result?.exceptionDetails;
    if (failure) throw new Error(failure.exception?.description ?? JSON.stringify(failure));
    return r.result?.result?.value;
  };
  const screenshot = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    if (r.result?.data) fs.writeFileSync(path.join(shots, name), Buffer.from(r.result.data, "base64"));
  };
  const waitReady = async () => {
    for (let i = 0; i < 400; i++) {
      if (await run("return !!(window.textlite && window.textlite.ready)").catch(() => false)) return;
      await sleep(25);
    }
    throw new Error("app did not become ready");
  };
  return { run, screenshot, waitReady, close: () => ws.close() };
}

const waitExit = (child, ms = 8000) =>
  new Promise((res) => {
    if (child.exitCode != null) return res(true);
    const t = setTimeout(() => res(false), ms);
    child.once("exit", () => {
      clearTimeout(t);
      res(true);
    });
  });

const SEARCH = (query, extra = "") =>
  `{ query: ${js(query)}, regex: false, caseSensitive: true, wholeWord: false, include: [], exclude: [] ${extra} }`;

// ---- run --------------------------------------------------------------------
fs.rmSync(stateDir, { recursive: true, force: true });
let app;
try {
  // 1. Cold start with a file argument.
  const t0 = Date.now();
  app = launch([p("a.txt")]);
  let cdp = await attach();
  await cdp.waitReady();
  check("starts and becomes interactive", true, `${Date.now() - t0} ms from process spawn to ready`);

  const info = await cdp.run("return window.textlite.backend.appInfo()");
  check("backend responds", info?.version === appVersion && info.debug === false, js(info));

  const tabs = await cdp.run(
    "await new Promise(r => setTimeout(r, 300)); return window.textlite.workspace.docs.map(d => d.name)",
  );
  check("opens the file passed on the command line", tabs.includes("a.txt"), js(tabs));

  // 2. Encodings round-trip through the real read/write commands.
  const gbk = await cdp.run(`
    const w = window.textlite.workspace;
    const d = await w.openPath(${js(p("gbk.txt"))});
    return { enc: d.encoding, text: d.state.doc.toString(), eol: d.eol };`);
  check("detects GBK and decodes it", gbk.enc === "GBK" && gbk.text === GBK_TEXT, js({ enc: gbk.enc, eol: gbk.eol }));

  await cdp.run(`
    const w = window.textlite.workspace; const d = w.active;
    w.view.dispatch({ changes: { from: d.state.doc.length, insert: "新增一行\\n" } });
    if (!d.dirty) throw new Error("not dirty after edit");
    if (!(await w.save(d))) throw new Error("save failed");`);
  check("saves back as GBK without corrupting", pyGbk("decode", p("gbk.txt")).toString("utf8") === GBK_TEXT + "新增一行\n");

  const lossy = await cdp.run(`
    const w = window.textlite.workspace; const d = w.active;
    w.view.dispatch({ changes: { from: 0, insert: "😀" } });
    const ok = await w.save(d);
    const toast = document.querySelector(".toast.error")?.innerText ?? "";
    w.view.dispatch({ changes: { from: 0, to: 2 } });
    return { ok, toast, dirty: d.dirty };`);
  check(
    "refuses a save that would lose characters",
    lossy.ok === false && /cannot be represented/.test(lossy.toast) && lossy.dirty === false,
    lossy.toast.slice(0, 60),
  );

  const crlf = await cdp.run(`
    const w = window.textlite.workspace;
    const d = await w.openPath(${js(p("crlf.txt"))});
    const eol = d.eol;
    w.view.dispatch({ changes: { from: d.state.doc.length, insert: "four\\n" } });
    await w.save(d);
    return eol;`);
  check("keeps CRLF line endings", crlf === "crlf" && fs.readFileSync(p("crlf.txt"), "latin1") === "one\r\ntwo\r\nthree\r\nfour\r\n");

  const classic = await cdp.run(`
    const w = window.textlite.workspace;
    const d = await w.openPath(${js(p("classic.txt"))});
    w.view.dispatch({ changes: { from: d.state.doc.length, insert: "three\\n" } });
    const saved = await w.save(d);
    return { eol: d.eol, mixed: d.mixedEol, lines: d.state.doc.lines, saved };`);
  check(
    "keeps CR line endings, and the hidden attribute",
    classic.saved && classic.eol === "cr" && !classic.mixed && classic.lines === 4 &&
      fs.readFileSync(p("classic.txt"), "latin1") === "one\rtwo\rthree\r" &&
      (process.platform !== "win32" || /^\s*A?\s+H/.test(execFileSync("attrib", [p("classic.txt")]).toString())),
    js(classic),
  );

  const mixed = await cdp.run(`
    const w = window.textlite.workspace;
    const d = await w.openPath(${js(p("mixed.txt"))});
    return { eol: d.eol, shown: [...document.querySelectorAll(".status-item")].map(e => e.textContent).find(t => /LF/.test(t)) };`);
  check("says that a file mixes line endings", mixed.eol === "crlf" && mixed.shown === "CRLF (mixed)", js(mixed));

  const u16 = await cdp.run(`
    const w = window.textlite.workspace;
    const d = await w.openPath(${js(p("utf16.txt"))});
    const meta = { enc: d.encoding, bom: d.bom, text: d.state.doc.toString() };
    w.view.dispatch({ changes: { from: 0, insert: "é" } });
    await w.save(d);
    return meta;`);
  const u16bytes = fs.readFileSync(p("utf16.txt"));
  check(
    "round-trips UTF-16 LE with BOM",
    u16.enc === "UTF-16LE" && u16.bom && u16.text === "wide text needle\n" &&
      u16bytes[0] === 0xff && u16bytes[1] === 0xfe && u16bytes.subarray(2).toString("utf16le") === "éwide text needle\n",
    js({ enc: u16.enc, bom: u16.bom }),
  );

  const bin = await cdp.run(`const f = await window.textlite.backend.readFile(${js(p("bin.dat"))}); return f.binary;`);
  check("flags binary files", bin === true);

  // 3. Folder, file index (.gitignore aware), find in files, replace in files.
  const index = await cdp.run(`
    const w = window.textlite.workspace;
    await w.setFolder(${js(tmp)});
    await w.refreshFileIndex();
    await new Promise(r => setTimeout(r, 400));
    const rows = [...document.querySelectorAll(".tree-row")];
    const iconOf = (name) => rows.find(r => r.textContent === name)?.querySelector(".file-icon") ?? null;
    // The drawing is a data: image; loading it the same way shows the content policy lets it through.
    const image = /^url\\("(data:image.*)"\\)$/.exec(iconOf("a.txt") ? getComputedStyle(iconOf("a.txt")).backgroundImage : "")?.[1];
    const drawn = image ? await new Promise(r => { const i = new Image(); i.onload = () => r(true); i.onerror = () => r(false); i.src = image; }) : false;
    const icons = { file: iconOf("a.txt")?.className, folder: iconOf("sub")?.className, drawn };
    return { files: [...w.fileIndex().files].sort(), rows: rows.map(r => r.textContent), icons };`);
  check(
    "indexes the folder and respects .gitignore",
    index.files.includes("sub/code.rs") && index.files.includes("a.txt") && !index.files.some((f) => f.startsWith("ignored/")),
    js(index.files),
  );
  check("explorer lists the folder", index.rows.includes("sub") && index.rows.includes("a.txt"), js(index.rows));
  check(
    "explorer shows file-type icons",
    index.icons.file === "file-icon fi-document" && index.icons.folder === "file-icon fi-folder" && index.icons.drawn === true,
    js(index.icons),
  );

  const search = await cdp.run(`
    const b = window.textlite.backend; const out = { files: {}, done: null };
    await b.searchInFiles(${js(tmp)}, ${SEARCH("needle").replace("exclude: []", 'exclude: ["*.log"]')}, (e) => {
      if (e.type === "file") out.files[e.rel] = e.matches.map(m => [m.line, m.col, m.len]);
      else out.done = e;
    });
    for (let i = 0; i < 100 && !out.done; i++) await new Promise(r => setTimeout(r, 20));
    return out;`);
  check(
    "find in files: lines, UTF-16 columns, legacy encodings, ignore rules",
    js(search.files["a.txt"]) === js([[1, 6, 6], [3, 6, 6], [3, 13, 6]]) &&
      js(search.files["sub/code.rs"]) === js([[2, 8, 6], [2, 32, 6]]) &&
      search.files["gbk.txt"]?.length === 1 &&
      search.files["utf16.txt"]?.length === 1 &&
      !Object.keys(search.files).some((f) => f.startsWith("ignored")) &&
      search.done.matches === 7,
    js(search.files),
  );

  const regex = await cdp.run(`
    const b = window.textlite.backend; let n = 0, done = null, err = null;
    const opts = (query) => ({ query, regex: true, caseSensitive: false, wholeWord: false, include: ["*.txt"], exclude: [] });
    await b.searchInFiles(${js(tmp)}, opts("^(alpha|beta)\\\\b"), (e) => { if (e.type === "file") n += e.matches.length; else done = e; });
    for (let i = 0; i < 100 && !done; i++) await new Promise(r => setTimeout(r, 20));
    try { await b.searchInFiles(${js(tmp)}, opts("("), () => {}); } catch (e) { err = String(e); }
    return { n, err };`);
  check("regex search with an include glob; bad patterns are reported", regex.n === 2 && /Invalid search pattern/.test(regex.err ?? ""), js(regex).slice(0, 90));

  const big = await cdp.run(`
    const b = window.textlite.backend; let done = null; const t = performance.now();
    await b.searchInFiles(${js(tmp)}, ${SEARCH("worker-7", ", maxResults: 5000")}, (e) => { if (e.type === "done") done = e; });
    for (let i = 0; i < 500 && !done; i++) await new Promise(r => setTimeout(r, 20));
    return { ...done, wall: Math.round(performance.now() - t) };`);
  check("searching a 60 MB file stops at the result cap", big.truncated === true && big.matches >= 2000, js(big));

  const replace = await cdp.run(`
    return window.textlite.backend.replaceInFiles(${js(tmp)}, ${SEARCH("needle").replace("exclude: []", 'exclude: ["*.log"]')}, "pin");`);
  check(
    "replace in files keeps each file's encoding and skips ignored files",
    replace.replacements === 7 && replace.errors.length === 0 &&
      fs.readFileSync(p("a.txt"), "utf8") === "alpha pin\nbeta\ngamma pin pin\n" &&
      pyGbk("decode", p("gbk.txt")).toString("utf8").includes("编码。pin") &&
      fs.readFileSync(p("utf16.txt")).subarray(2).toString("utf16le") === "éwide text pin\n" &&
      fs.readFileSync(p("ignored", "x.txt"), "utf8").includes("needle"),
    js(replace),
  );

  // 4. External changes are picked up.
  const reloaded = await cdp.run(`
    const w = window.textlite.workspace;
    await w.checkDisk();
    const a = w.docs.find(d => d.name === "a.txt");
    return { text: a.state ? a.state.doc.toString() : null, dirty: a.dirty };`);
  check("reloads files changed on disk by another program", reloaded.text === "alpha pin\nbeta\ngamma pin pin\n" && reloaded.dirty === false, js(reloaded));

  // A file that changed on disk under unsaved edits must not be overwritten silently.
  await cdp.run(`
    const w = window.textlite.workspace;
    await w.activate(w.docs.find(d => d.name === "a.txt"));
    w.view.dispatch({ changes: { from: 0, insert: "mine " } });`);
  await sleep(50);
  fs.writeFileSync(p("a.txt"), "changed elsewhere\n");
  const conflict = await cdp.run(`
    const w = window.textlite.workspace; const d = w.active;
    await w.checkDisk();
    const toast = [...document.querySelectorAll(".toast")].some(t => /changed on disk/.test(t.innerText));
    const saving = w.save(d);
    await new Promise(r => setTimeout(r, 400));
    const dialog = document.querySelector("dialog.modal")?.innerText ?? "";
    [...document.querySelectorAll("dialog.modal button")].find(b => b.textContent === "Cancel")?.click();
    const saved = await saving;
    const kept = d.state.doc.toString().startsWith("mine ");
    await w.reload(d);
    return { toast, dialog: dialog.slice(0, 40), saved, kept, after: d.state.doc.toString(), dirty: d.dirty };`);
  check(
    "asks before overwriting a file that changed on disk",
    conflict.toast && /changed on disk/i.test(conflict.dialog) && conflict.saved === false && conflict.kept &&
      conflict.after === "changed elsewhere\n" && conflict.dirty === false && fs.readFileSync(p("a.txt"), "utf8") === "changed elsewhere\n",
    js(conflict),
  );

  // 4b. A log that grows on disk: the view follows it when the cursor is at the end.
  await cdp.run(`
    const w = window.textlite.workspace;
    const d = await w.openPath(${js(p("sub", "tail.log"))});
    w.view.dispatch({ selection: { anchor: d.state.doc.length }, scrollIntoView: true });
    await new Promise(r => setTimeout(r, 200));`);
  fs.appendFileSync(p("sub", "tail.log"), "newest line\n".repeat(100));
  const tail = await cdp.run(`
    const w = window.textlite.workspace; const d = w.active;
    await w.checkDisk();
    await new Promise(r => setTimeout(r, 300));
    const { doc, selection } = w.view.state;
    const out = { lines: doc.lines, atEnd: selection.main.head === doc.length, dirty: d.dirty, visible: w.view.visibleRanges.at(-1).to === doc.length };
    await w.close(d);
    return out;`);
  check("follows a log that another program appends to", tail.lines === 501 && tail.atEnd && tail.visible && tail.dirty === false, js(tail));

  // 4c. EditorConfig.
  const ini = await cdp.run(`
    const w = window.textlite.workspace;
    const d = await w.openPath(${js(p("sub", "conf.ini"))});
    const indent = document.querySelector(".statusbar")?.innerText ?? "";
    w.view.dispatch({ changes: { from: 0, insert: "; note  \\n" } });
    const saved = await w.save(d);
    await w.close(d);
    return { indent, saved };`);
  check(
    "EditorConfig sets the indentation and tidies the file on save",
    /Tab/.test(ini.indent) && ini.saved && fs.readFileSync(p("sub", "conf.ini"), "utf8") === "; note\n[a]\nkey = 1\n",
    js(ini.indent),
  );

  // 4d. Markdown preview with a picture from disk, next to a split editor.
  const preview = await cdp.run(`
    const { workspace: w, runCommand } = window.textlite;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    await w.openPath(${js(p("sub", "page.md"))});
    await runCommand("view.markdownPreview");
    let img = null;
    for (let i = 0; i < 100 && !img?.naturalWidth; i++) { await wait(30); img = document.querySelector(".md-body img"); }
    const heading = document.querySelector(".md-body h1")?.textContent;
    const cell = document.querySelector(".md-body td strong")?.textContent;
    const rows = [...document.querySelectorAll(".md-body details tr")].map((row) => row.textContent.trim());
    const after = document.querySelector(".md-body h2");
    const last = document.querySelector(".md-body h3");
    const linked = !!document.querySelector(".md-body a table p");
    const nesting = { rows, linked, after: after?.parentElement.className, last: last?.parentElement.className };
    // Asked directly: the host itself has to refuse what is not a picture.
    const refused = await window.__TAURI_INTERNALS__.invoke("read_image", { path: ${js(p("a.txt"))} }).then(() => false, String);
    await wait(200);
    const hostile = [];
    for (const path of ${js([p("sub", "hostile.md"), p("sub", "tables.md")])}) {
      const t = performance.now();
      await w.openPath(path);
      for (let i = 0; i < 300 && document.querySelector(".md-body h2")?.textContent !== "End"; i++) await wait(30);
      const end = document.querySelector(".md-body h2");
      // The first file leaves its formatting open to the end, the second only within cells.
      hostile.push(end?.textContent === "End" && (!path.endsWith("tables.md") || end.parentElement.className === "md-body")
        && document.querySelectorAll(".md-body *").length < 100000 && performance.now() - t < 5000);
      await w.close(w.active, { force: true });
    }
    const out = { heading, cell, nesting, hostile, width: img?.naturalWidth ?? 0, refused, script: !!document.querySelector(".md-body script") || "pwned" in window };
    await runCommand("view.markdownPreview");
    return out;`);
  check(
    "Markdown preview shows headings and pictures and runs no scripts",
    preview.heading === "Title" && preview.cell === "b" && js(preview.nesting) === js({ rows: ["one", "two"], linked: true, after: "md-body", last: "md-body" }) && preview.hostile.length === 2 && preview.hostile.every(Boolean) && preview.width === 1 && !!preview.refused && preview.script === false,
    js(preview),
  );

  // 5. Large file.
  const large = await cdp.run(`
    const w = window.textlite.workspace; const t = performance.now();
    const d = await w.openPath(${js(p("big.log"))});
    const open = Math.round(performance.now() - t);
    const t2 = performance.now();
    w.reveal(d, { line: 700000 });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const jump = Math.round(performance.now() - t2);
    const t3 = performance.now();
    w.view.dispatch({ changes: { from: w.view.state.selection.main.head, insert: "typed " } });
    await new Promise(r => requestAnimationFrame(r));
    const type = Math.round(performance.now() - t3);
    const head = w.view.state.selection.main.head;
    const typedAt = w.view.state.sliceDoc(head, head + 6) === "typed " ? head : head - 6;
    w.view.dispatch({ changes: { from: typedAt, to: typedAt + 6 } });
    return { openMs: open, jumpMs: jump, typeMs: type, lines: d.state.doc.lines, large: d.large, lang: d.language, dirty: d.dirty };`);
  check("opens a 60 MB / 800k-line file; undoing an edit leaves it clean", large.lines === 800001 && large.large === true && large.dirty === false, js(large));
  await cdp.screenshot("native-large.png");

  // 6. Key/value store validation.
  const store = await cdp.run(`
    const b = window.textlite.backend; let rejected = false;
    await b.saveState("smoke-test", "héllo");
    const v = await b.loadState("smoke-test");
    await b.deleteState("smoke-test");
    try { await b.saveState("../evil", "x"); } catch { rejected = true; }
    return { v, gone: (await b.loadState("smoke-test")) === null, rejected };`);
  check("state store round-trips and rejects path traversal", store.v === "héllo" && store.gone && store.rejected, js(store));

  // 7. UI snapshot of a code file, then single instance and hot exit.
  await cdp.run(`
    const w = window.textlite.workspace;
    await w.close(w.docs.find(d => d.name === "big.log"), { force: true });
    await w.openPath(${js(p("sub", "code.rs"))});
    await new Promise(r => setTimeout(r, 600));`);
  await cdp.screenshot("native-code.png");

  // 7a. Go to Symbol, find in selection, bookmarks and a custom shortcut, on code.rs.
  const nav = await cdp.run(`
    const { workspace: w, runCommand, settings } = window.textlite;
    const view = w.view;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const press = (target, key, code, mods = {}) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...mods }));
    const lineNo = () => view.state.doc.lineAt(view.state.selection.main.head).number;

    await runCommand("go.symbol"); await wait(150);
    const symbols = [...document.querySelectorAll(".quickpick-item .quickpick-label")].map(e => e.textContent);
    press(document.querySelector(".quickpick-input"), "Enter", "Enter"); await wait(100);
    const picked = view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);

    // Replace in Files turned "needle" into "pin" earlier; line 2 has it twice and no other line does.
    const l2 = view.state.doc.line(2);
    view.dispatch({ selection: { anchor: l2.from, head: l2.from + 11 } }); view.focus();
    await runCommand("find.find"); await wait(150);
    const input = view.dom.querySelector(".find-input");
    input.value = "pin"; input.dispatchEvent(new Event("input")); await wait(150);
    const all = view.dom.querySelector(".find-count").textContent;
    view.dispatch({ selection: { anchor: l2.from, head: l2.from + 11 } });
    press(input, "l", "KeyL", { altKey: true }); await wait(200);
    const scoped = view.dom.querySelector(".find-count").textContent;
    press(input, "Escape", "Escape"); await wait(100);

    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } }); view.focus();
    await runCommand("bookmarks.toggle");
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from } });
    await runCommand("bookmarks.toggle");
    view.dispatch({ selection: { anchor: 0 } });
    await runCommand("bookmarks.next"); const first = lineNo();
    await runCommand("bookmarks.next"); const second = lineNo();
    const marked = view.dom.querySelectorAll(".cm-lineNumbers .cm-bookmarkGutter").length;

    // Rebind Duplicate Line to Ctrl+D and press it.
    settings.set({ keybindings: { "edit.duplicateLine": "Ctrl+D" } }); await wait(100);
    view.dispatch({ selection: { anchor: 0 } }); view.focus();
    const lines = view.state.doc.lines;
    press(view.contentDOM, "d", "KeyD", { ctrlKey: true }); await wait(100);
    const duplicated = view.state.doc.lines === lines + 1;
    view.dispatch({ changes: { from: 0, to: view.state.doc.line(2).from } });
    settings.set({ keybindings: {} }); await wait(600);
    return { symbols, picked, all, scoped, first, second, marked, duplicated, dirty: w.active.dirty };`);
  check("Go to Symbol lists and jumps to a function", js(nav.symbols) === js(["main"]) && nav.picked === "main", js({ symbols: nav.symbols, picked: nav.picked }));
  check("find in selection narrows the search", nav.all === "2 found" && nav.scoped === "1 found in selection", js({ all: nav.all, scoped: nav.scoped }));
  check("bookmarks toggle and cycle", nav.first === 2 && nav.second === 3 && nav.marked === 2, js({ first: nav.first, second: nav.second, marked: nav.marked }));
  check("a custom shortcut from the settings works", nav.duplicated === true && nav.dirty === false, js({ duplicated: nav.duplicated, dirty: nav.dirty }));

  // 7b. A macro, and one document in two panes.
  const macro = await cdp.run(`
    const { workspace: w, runCommand } = window.textlite;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const d = w.newFile("a\\nb\\nc"); await wait(100);
    const view = w.view; view.focus(); view.dispatch({ selection: { anchor: 0 } });
    const press = (key, keyCode) => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }));
    await runCommand("macro.toggle");
    press("End", 35); press("-", 189); document.execCommand("insertText", false, "-"); press("ArrowDown", 40);
    await wait(50);
    await runCommand("macro.toggle");
    await runCommand("macro.play"); await wait(100);
    const played = w.view.state.doc.toString();
    await w.toggleSplit("row");
    w.view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
    const shared = w.panes.map(p => p.view.state.doc.line(1).text);
    await w.focusOtherPane(); await runCommand("edit.undo");
    const undone = w.panes.map(p => p.view.state.doc.line(1).text);
    await w.toggleSplit("row");
    await w.close(d, { force: true });
    return { played, shared, undone, panes: w.panes.length };`);
  check(
    "records and replays a macro; two panes share text and undo",
    macro.played === "a-\nb-\nc" && js(macro.shared) === js(["xa-", "xa-"]) && js(macro.undone) === js(["a-", "a-"]) && macro.panes === 1,
    js(macro),
  );

  await cdp.run(`window.textlite.workspace.newFile("unsaved scratch buffer"); await new Promise(r => setTimeout(r, 300));`);

  const second = launch([p("crlf.txt")]);
  const secondExited = await waitExit(second, 8000);
  const active = await cdp.run("await new Promise(r => setTimeout(r, 500)); return window.textlite.workspace.active?.name");
  check("single instance: a second launch forwards its file and exits", secondExited && active === "crlf.txt", js({ secondExited, active }));

  await cdp.run(`
    const w = window.textlite.workspace;
    await w.toggleSplit("column");
    await w.activate(w.docs.find(d => d.name === "code.rs"));
    await new Promise(r => setTimeout(r, 300));`);
  const before = await cdp.run("return window.textlite.workspace.docs.map(d => d.name + (d.dirty ? '*' : ''))");
  await cdp.run("window.textlite.backend.closeWindow(); return true").catch(() => {});
  cdp.close();
  check("closes without prompting (hot exit)", await waitExit(app, 8000), js(before));

  // 8. Relaunch: session and unsaved buffer come back.
  const t1 = Date.now();
  app = launch();
  cdp = await attach();
  await cdp.waitReady();
  const warmMs = Date.now() - t1;
  const after = await cdp.run(`
    const w = window.textlite.workspace;
    const loaded = w.docs.filter(d => d.state).length;
    const split = { direction: w.splitDirection, panes: w.panes.map(p => p.doc?.name) };
    const u = w.docs.find(d => !d.path);
    if (u) await w.activate(u);
    return { tabs: w.docs.map(d => d.name + (d.dirty ? '*' : '')), folder: w.folder, untitled: u?.state?.doc.toString() ?? null, loaded, split };`);
  check(
    "restores tabs, folder and the unsaved buffer after restart",
    js(after.tabs) === js(before) && after.untitled === "unsaved scratch buffer" && path.resolve(after.folder ?? "") === path.resolve(tmp),
    js(after.tabs),
  );
  check("restores the split editor", after.split.direction === "column" && js(after.split.panes) === js(["crlf.txt", "code.rs"]), js(after.split));
  check("session tabs load lazily", after.loaded <= 2, `${after.loaded} of ${after.tabs.length} tabs read from disk at startup`);
  const marks = await cdp.run(`
    const { workspace: w, runCommand } = window.textlite;
    await w.activate(w.docs.find(d => d.name === "code.rs"));
    await new Promise(r => setTimeout(r, 200));
    w.view.dispatch({ selection: { anchor: 0 } });
    const lineNo = () => w.view.state.doc.lineAt(w.view.state.selection.main.head).number;
    await runCommand("bookmarks.next"); const first = lineNo();
    await runCommand("bookmarks.next"); const second = lineNo();
    await runCommand("bookmarks.clear");
    return { first, second };`);
  check("bookmarks come back after restart", marks.first === 2 && marks.second === 3, js(marks));
  await cdp.screenshot("native-restored.png");

  // Footprint: the app process plus the WebView2 processes it owns.
  try {
    const script = `
      $all = Get-CimInstance Win32_Process
      $ids = New-Object System.Collections.Generic.HashSet[int]
      [void]$ids.Add(${app.pid})
      do { $n = $ids.Count; foreach ($x in $all) { if ($ids.Contains([int]$x.ParentProcessId)) { [void]$ids.Add([int]$x.ProcessId) } } } while ($ids.Count -ne $n)
      $sum = 0; foreach ($i in $ids) { $sum += (Get-Process -Id $i -ErrorAction SilentlyContinue).WorkingSet64 }
      "{0} processes, {1:N0} MB working set" -f $ids.Count, ($sum / 1MB)`;
    console.log("INFO  memory: " + execFileSync("powershell", ["-NoProfile", "-Command", script]).toString().trim());
  } catch (e) {
    console.log("INFO  memory: unavailable (" + String(e.message).split("\n")[0] + ")");
  }
  console.log(`INFO  executable: ${(fs.statSync(exe).size / 1024 / 1024).toFixed(1)} MB; restart to ready: ${warmMs} ms`);

  // 9. Crash safety: kill the process shortly after typing; the edits must come back.
  await cdp.run(`
    const w = window.textlite.workspace;
    for (const d of w.docs.filter(d => !d.path)) await w.close(d, { force: true });
    await w.activate(w.docs.find(d => d.name === "code.rs"));
    w.view.dispatch({ changes: { from: 0, insert: "// typed before the crash\\n" } });
    w.newFile("never saved anywhere");
    await new Promise(r => setTimeout(r, 1800));`);
  cdp.close();
  app.kill();
  await waitExit(app, 5000);
  await sleep(800);
  app = launch();
  cdp = await attach();
  await cdp.waitReady();
  const crashed = await cdp.run(`
    const w = window.textlite.workspace;
    const code = w.docs.find(d => d.name === "code.rs"); const u = w.docs.find(d => !d.path);
    if (code) await w.activate(code);
    const codeText = code?.state?.doc.toString() ?? "";
    if (u) await w.activate(u);
    return { code: codeText.startsWith("// typed before the crash"), codeDirty: !!code?.dirty, untitled: u?.state?.doc.toString() ?? null };`);
  check(
    "recovers unsaved edits after the process is killed",
    crashed.code && crashed.codeDirty && crashed.untitled === "never saved anywhere" &&
      !fs.readFileSync(p("sub", "code.rs"), "utf8").includes("typed before"),
    js(crashed),
  );

  // Leave nothing behind: close every tab, then quit.
  await cdp
    .run("const w = window.textlite.workspace; for (const d of [...w.docs]) await w.close(d, { force: true }); await w.setFolder(null); window.textlite.backend.closeWindow(); return true")
    .catch(() => {});
  cdp.close();
  await waitExit(app, 8000);
} catch (e) {
  check("smoke test ran to completion", false, e.stack ?? String(e));
} finally {
  try {
    app?.kill();
  } catch {
    // already gone
  }
  await sleep(500);
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
