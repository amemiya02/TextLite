// In-browser stand-in for the Rust backend, used by `npm run dev` and tests.

import { version } from "../../package.json";
import type { Backend, DirEntry, Eol, FileStat, SearchEvent, SearchMatch, SearchOptions } from "./backend";

const ROOT = "/demo";
const STATE_PREFIX = "textlite:";

function seed(): Map<string, { text: string; mtime: number }> {
  const now = Date.now();
  const log = Array.from(
    { length: 20000 },
    (_, i) =>
      `2026-11-29T08:${String(i % 60).padStart(2, "0")}:${String((i * 7) % 60).padStart(2, "0")}Z ${["INFO", "WARN", "DEBUG", "ERROR"][i % 4]} request ${i} handled in ${(i * 13) % 250}ms`,
  ).join("\n");
  const entries: Record<string, string> = {
    "README.md":
      "# Demo project\n\nThis folder only exists in the browser preview of **TextLite**.\n\n- Open files from the sidebar\n- Press `Ctrl+P` to jump to a file\n- Press `Ctrl+Shift+F` to search across files\n",
    "notes.txt": "Plain text note.\nThe quick brown fox jumps over the lazy dog.\n\nTODO: water the plants\n",
    "src/main.ts":
      'import { greet } from "./greet";\n\ninterface User {\n  id: number;\n  name: string;\n}\n\nconst users: User[] = [\n  { id: 1, name: "Ada" },\n  { id: 2, name: "Linus" },\n];\n\nfor (const user of users) {\n  console.log(greet(user.name));\n}\n\n// TODO: load users from disk\nexport function total(values: number[]): number {\n  return values.reduce((sum, value) => sum + value, 0);\n}\n',
    "src/greet.ts": "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
    "src/app.py":
      'import json\nfrom dataclasses import dataclass\n\n@dataclass\nclass Point:\n    x: float\n    y: float\n\n    def norm(self) -> float:\n        return (self.x ** 2 + self.y ** 2) ** 0.5\n\ndef load(path: str) -> list[Point]:\n    with open(path) as f:\n        return [Point(**p) for p in json.load(f)]\n',
    "src/server.rs":
      'use std::collections::HashMap;\n\n#[derive(Debug, Clone)]\npub struct Config {\n    pub port: u16,\n    pub routes: HashMap<String, String>,\n}\n\nimpl Config {\n    pub fn new(port: u16) -> Self {\n        Self { port, routes: HashMap::new() }\n    }\n}\n\nfn main() {\n    let config = Config::new(8080);\n    println!("listening on {}", config.port); // TODO: bind socket\n}\n',
    "web/index.html": '<!doctype html>\n<html lang="en">\n  <head><meta charset="utf-8" /><title>Demo</title></head>\n  <body><main class="card"><h1>Hello</h1><p>Edit me.</p></main></body>\n</html>\n',
    "web/styles.css": ":root {\n  --accent: #6c7cff;\n}\n.card {\n  max-width: 40rem;\n  margin: 4rem auto;\n  padding: 2rem;\n  border-radius: 12px;\n}\n",
    "data/config.json": '{\n  "name": "demo",\n  "version": "1.0.0",\n  "features": ["tabs", "search", "themes"]\n}\n',
    "logs/server.log": log,
  };
  return new Map(Object.entries(entries).map(([rel, text]) => [`${ROOT}/${rel}`, { text, mtime: now }]));
}

function lineEndings(text: string): { eol: Eol | ""; mixedEol: boolean } {
  const crlf = text.split("\r\n").length - 1;
  const lf = text.split("\n").length - 1 - crlf;
  const cr = text.split("\r").length - 1 - crlf;
  return { eol: lf + crlf ? (lf >= crlf ? "lf" : "crlf") : cr ? "cr" : "", mixedEol: [lf, crlf, cr].filter(Boolean).length > 1 };
}

export function createWebBackend(): Backend {
  const files = seed();
  const emptyDirs = new Set<string>();
  let searchGen = 0;

  const statOf = (p: string): FileStat | null => {
    const f = files.get(p);
    return f ? { mtime: f.mtime, size: f.text.length, readonly: false } : null;
  };
  const isDir = (p: string) => {
    if (emptyDirs.has(p) || p === ROOT) return true;
    const prefix = p.endsWith("/") ? p : p + "/";
    for (const k of files.keys()) if (k.startsWith(prefix)) return true;
    for (const k of emptyDirs) if (k.startsWith(prefix)) return true;
    return false;
  };
  const buildRegex = (o: SearchOptions) => {
    let src = o.regex ? o.query : o.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (o.wholeWord) src = `(?:(?<![\\p{L}\\p{N}_])|(?![\\p{L}\\p{N}_]))(?:${src})(?:(?<![\\p{L}\\p{N}_])|(?![\\p{L}\\p{N}_]))`;
    return new RegExp(src, o.caseSensitive ? "gmu" : "gimu");
  };

  return {
    native: false,
    async readFile(p) {
      const f = files.get(p);
      if (!f) throw new Error(`File not found: ${p}`);
      return {
        text: f.text,
        encoding: "UTF-8",
        bom: false,
        ...lineEndings(f.text),
        binary: false,
        lossy: false,
        ...statOf(p)!,
      };
    },
    async writeFile(p, text) {
      files.set(p, { text, mtime: Date.now() });
      return statOf(p)!;
    },
    async readImage(p) {
      const f = files.get(p);
      return f && p.endsWith(".svg") ? new Blob([f.text], { type: "image/svg+xml" }) : null;
    },
    async statFiles(paths) {
      return paths.map(statOf);
    },
    async readDir(p) {
      const prefix = p.endsWith("/") ? p : p + "/";
      const seen = new Map<string, DirEntry>();
      const add = (full: string, forceDir: boolean) => {
        if (!full.startsWith(prefix)) return;
        const rest = full.slice(prefix.length);
        if (!rest) return;
        const slash = rest.indexOf("/");
        const name = slash < 0 ? rest : rest.slice(0, slash);
        const dir = forceDir || slash >= 0;
        if (!seen.has(name) || dir) seen.set(name, { name, path: prefix + name, isDir: dir });
      };
      for (const k of files.keys()) add(k, false);
      for (const k of emptyDirs) add(k, true);
      return [...seen.values()].sort(
        (a, b) => Number(b.isDir) - Number(a.isDir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
      );
    },
    async pathInfo(p) {
      return { path: p, exists: files.has(p) || isDir(p), isDir: isDir(p) };
    },
    async createFile(p) {
      if (files.has(p)) throw new Error("A file with that name already exists.");
      files.set(p, { text: "", mtime: Date.now() });
    },
    async createDir(p) {
      if (isDir(p)) throw new Error("A folder with that name already exists.");
      emptyDirs.add(p);
    },
    async renamePath(from, to) {
      if (from !== to && (files.has(to) || isDir(to))) throw new Error("A file or folder with that name already exists.");
      const f = files.get(from);
      if (f) {
        files.delete(from);
        files.set(to, f);
        return;
      }
      const prefix = from + "/";
      for (const [k, v] of [...files]) {
        if (k.startsWith(prefix)) {
          files.delete(k);
          files.set(to + k.slice(from.length), v);
        }
      }
      for (const d of [...emptyDirs]) {
        if (d === from || d.startsWith(prefix)) {
          emptyDirs.delete(d);
          emptyDirs.add(to + d.slice(from.length));
        }
      }
    },
    async trashPath(p) {
      const prefix = p + "/";
      files.delete(p);
      for (const k of [...files.keys()]) if (k.startsWith(prefix)) files.delete(k);
      for (const d of [...emptyDirs]) if (d === p || d.startsWith(prefix)) emptyDirs.delete(d);
    },
    loadState: async (k) => localStorage.getItem(STATE_PREFIX + k),
    saveState: async (k, v) => void localStorage.setItem(STATE_PREFIX + k, v),
    deleteState: async (k) => void localStorage.removeItem(STATE_PREFIX + k),
    listState: async (prefix) =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith(STATE_PREFIX + prefix))
        .map((k) => k.slice(STATE_PREFIX.length)),
    async listFiles(root) {
      const prefix = root + "/";
      return { files: [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)), truncated: false };
    },
    async searchInFiles(root, options, onEvent: (e: SearchEvent) => void) {
      const gen = ++searchGen;
      const started = performance.now();
      const re = buildRegex(options);
      const max = options.maxResults ?? 5000;
      let total = 0;
      let fileCount = 0;
      for (const [p, file] of files) {
        if (!p.startsWith(root + "/") || total >= max) continue;
        const matches: SearchMatch[] = [];
        const lines = file.text.split("\n");
        for (let i = 0; i < lines.length && total + matches.length < max; i++) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(lines[i])) && m[0].length > 0) {
            const indent = lines[i].length - lines[i].trimStart().length;
            const skip = Math.min(indent, m.index);
            matches.push({
              line: i + 1,
              col: m.index,
              len: m[0].length,
              text: lines[i].slice(skip, skip + 240),
              start: m.index - skip,
              end: m.index - skip + m[0].length,
            });
          }
        }
        if (matches.length) {
          total += matches.length;
          fileCount++;
          onEvent({ type: "file", path: p, rel: p.slice(root.length + 1), matches });
        }
      }
      onEvent({
        type: "done",
        files: fileCount,
        matches: total,
        truncated: total >= max,
        cancelled: gen !== searchGen,
        elapsedMs: Math.round(performance.now() - started),
      });
    },
    cancelSearch: async () => void searchGen++,
    async replaceInFiles(root, options, replacement) {
      const re = buildRegex(options);
      let fileCount = 0;
      let replacements = 0;
      for (const [p, file] of files) {
        if (!p.startsWith(root + "/")) continue;
        let count = 0;
        const text = file.text.replace(re, (full, ...args) => {
          if (full.length === 0) return "";
          count++;
          if (!options.regex) return replacement;
          return replacement.replace(/\$(\$|&|\d+)/g, (_, tok: string) =>
            tok === "$" ? "$" : tok === "&" ? full : String(args[Number(tok) - 1] ?? ""),
          );
        });
        if (count) {
          files.set(p, { text, mtime: Date.now() });
          fileCount++;
          replacements += count;
        }
      }
      return { files: fileCount, replacements, errors: [] };
    },
    appInfo: async () => ({ version, os: "browser", arch: "preview", debug: true }),
    async checkForUpdate() {
      const next = localStorage.getItem("textlite:mock-update");
      if (!next) return null;
      return {
        version: next,
        currentVersion: version,
        notes: "",
        async download(onProgress) {
          for (let downloaded = 0; downloaded <= 4_000_000; downloaded += 500_000) {
            onProgress({ downloaded, total: 4_000_000 });
            await new Promise((r) => setTimeout(r, 150));
          }
        },
        async installAndRestart() {
          localStorage.removeItem("textlite:mock-update");
          location.reload();
        },
        async dispose() {},
      };
    },
    takePendingPaths: async () => [],
    onOpenPaths: async () => {},
    onFileDrop() {},
    pickFiles: async () => {
      const name = window.prompt("Browser preview: path of the demo file to open", `${ROOT}/README.md`);
      return name ? [name] : [];
    },
    pickFolder: async () => ROOT,
    pickSavePath: async (s) => window.prompt("Browser preview: save as", s || `${ROOT}/untitled.txt`),
    setTitle: (t) => void (document.title = t),
    setWindowTheme() {},
    toggleFullscreen: async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    },
    onCloseRequested: (fn) => window.addEventListener("pagehide", () => void fn()),
    closeWindow: async () => void window.close(),
    readClipboard: () => navigator.clipboard.readText(),
    writeClipboard: (t) => navigator.clipboard.writeText(t),
    reveal: async () => {},
    openExternal: async (url) => void window.open(url, "_blank", "noopener"),
  };
}
