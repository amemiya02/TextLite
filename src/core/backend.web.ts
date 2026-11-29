// In-browser stand-in for the Rust backend, used by `npm run dev` without Tauri
// and by UI tests. Files live in memory; settings and session in localStorage.

import type { Backend, DirEntry, FileStat, SearchEvent, SearchMatch, SearchOptions } from "./backend";

const ROOT = "/demo";
const STATE_PREFIX = "textlite:";

interface MemFile {
  text: string;
  mtime: number;
}

function seed(): Map<string, MemFile> {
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
      'import json\nfrom dataclasses import dataclass\n\n\n@dataclass\nclass Point:\n    x: float\n    y: float\n\n    def norm(self) -> float:\n        return (self.x ** 2 + self.y ** 2) ** 0.5\n\n\ndef load(path: str) -> list[Point]:\n    """Load points from a JSON file."""\n    with open(path) as f:\n        return [Point(**p) for p in json.load(f)]\n\n\nif __name__ == "__main__":\n    print(sum(p.norm() for p in load("points.json")))\n',
    "src/server.rs":
      'use std::collections::HashMap;\n\n#[derive(Debug, Clone)]\npub struct Config {\n    pub port: u16,\n    pub routes: HashMap<String, String>,\n}\n\nimpl Config {\n    pub fn new(port: u16) -> Self {\n        Self { port, routes: HashMap::new() }\n    }\n}\n\nfn main() {\n    let config = Config::new(8080);\n    println!("listening on {}", config.port); // TODO: bind socket\n}\n',
    "web/index.html":
      '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n    <title>Demo</title>\n    <link rel="stylesheet" href="styles.css" />\n  </head>\n  <body>\n    <main class="card">\n      <h1>Hello</h1>\n      <p>Edit me.</p>\n    </main>\n  </body>\n</html>\n',
    "web/styles.css":
      ":root {\n  --accent: #6c7cff;\n}\n\n.card {\n  max-width: 40rem;\n  margin: 4rem auto;\n  padding: 2rem;\n  border-radius: 12px;\n  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);\n}\n",
    "data/config.json": '{\n  "name": "demo",\n  "version": "1.0.0",\n  "features": ["tabs", "search", "themes"],\n  "nested": { "enabled": true, "limit": 42 }\n}\n',
    "logs/server.log": log,
  };
  const files = new Map<string, MemFile>();
  for (const [rel, text] of Object.entries(entries)) files.set(`${ROOT}/${rel}`, { text, mtime: now });
  return files;
}

export function createWebBackend(): Backend {
  const files = seed();
  const emptyDirs = new Set<string>();
  let searchGeneration = 0;

  const statOf = (path: string): FileStat | null => {
    const f = files.get(path);
    return f ? { mtime: f.mtime, size: f.text.length, readonly: false } : null;
  };
  const isDir = (path: string) => {
    if (emptyDirs.has(path) || path === ROOT) return true;
    const prefix = path.endsWith("/") ? path : path + "/";
    for (const key of files.keys()) if (key.startsWith(prefix)) return true;
    for (const key of emptyDirs) if (key.startsWith(prefix)) return true;
    return false;
  };

  function buildRegex(o: SearchOptions): RegExp {
    let source = o.regex ? o.query : o.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (o.wholeWord) source = `\\b(?:${source})\\b`;
    return new RegExp(source, o.caseSensitive ? "gm" : "gim");
  }

  return {
    native: false,

    async readFile(path) {
      const f = files.get(path);
      if (!f) throw new Error(`File not found: ${path}`);
      return {
        text: f.text,
        encoding: "UTF-8",
        bom: false,
        eol: f.text.includes("\r\n") ? "crlf" : f.text.includes("\n") ? "lf" : "",
        binary: false,
        lossy: false,
        ...statOf(path)!,
      };
    },

    async writeFile(path, text) {
      files.set(path, { text, mtime: Date.now() });
      return statOf(path)!;
    },

    async statFiles(paths) {
      return paths.map(statOf);
    },

    async readDir(path) {
      const prefix = path.endsWith("/") ? path : path + "/";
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
      for (const key of files.keys()) add(key, false);
      for (const key of emptyDirs) add(key, true);
      return [...seen.values()].sort(
        (a, b) => Number(b.isDir) - Number(a.isDir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
      );
    },

    async pathInfo(path) {
      return { path, exists: files.has(path) || isDir(path), isDir: isDir(path) };
    },

    async createFile(path) {
      if (files.has(path)) throw new Error("A file with that name already exists.");
      files.set(path, { text: "", mtime: Date.now() });
    },

    async createDir(path) {
      if (isDir(path)) throw new Error("A folder with that name already exists.");
      emptyDirs.add(path);
    },

    async renamePath(from, to) {
      const f = files.get(from);
      if (f) {
        files.delete(from);
        files.set(to, f);
        return;
      }
      for (const [key, value] of [...files]) {
        if (key.startsWith(from + "/")) {
          files.delete(key);
          files.set(to + key.slice(from.length), value);
        }
      }
      if (emptyDirs.delete(from)) emptyDirs.add(to);
    },

    async trashPath(path) {
      files.delete(path);
      emptyDirs.delete(path);
      for (const key of [...files.keys()]) if (key.startsWith(path + "/")) files.delete(key);
    },

    async loadState(key) {
      return localStorage.getItem(STATE_PREFIX + key);
    },
    async saveState(key, value) {
      localStorage.setItem(STATE_PREFIX + key, value);
    },
    async deleteState(key) {
      localStorage.removeItem(STATE_PREFIX + key);
    },
    async listState(prefix) {
      return Object.keys(localStorage)
        .filter((k) => k.startsWith(STATE_PREFIX + prefix))
        .map((k) => k.slice(STATE_PREFIX.length));
    },

    async listFiles(root) {
      const prefix = root + "/";
      return { files: [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)), truncated: false };
    },

    async searchInFiles(root, options, onEvent: (e: SearchEvent) => void) {
      const generation = ++searchGeneration;
      const started = performance.now();
      const re = buildRegex(options);
      const max = options.maxResults ?? 5000;
      let total = 0;
      let fileCount = 0;
      for (const [path, file] of files) {
        if (!path.startsWith(root + "/") || total >= max) continue;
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
          onEvent({ type: "file", path, rel: path.slice(root.length + 1), matches });
        }
      }
      onEvent({
        type: "done",
        files: fileCount,
        matches: total,
        truncated: total >= max,
        cancelled: generation !== searchGeneration,
        elapsedMs: Math.round(performance.now() - started),
      });
    },

    async cancelSearch() {
      searchGeneration++;
    },

    async replaceInFiles(root, options, replacement) {
      const re = buildRegex(options);
      let fileCount = 0;
      let replacements = 0;
      for (const [path, file] of files) {
        if (!path.startsWith(root + "/")) continue;
        let count = 0;
        const text = file.text.replace(re, (...args) => {
          count++;
          if (!options.regex) return replacement;
          return replacement.replace(/\$(\d)/g, (_, d) => String(args[Number(d)] ?? ""));
        });
        if (count) {
          files.set(path, { text, mtime: Date.now() });
          fileCount++;
          replacements += count;
        }
      }
      return { files: fileCount, replacements, errors: [] };
    },

    async appInfo() {
      return { version: "0.2.0", os: "browser", arch: "preview", debug: true };
    },
    async checkForUpdate() {
      // Set localStorage["textlite:mock-update"] to a version to try the update flow.
      const version = localStorage.getItem("textlite:mock-update");
      if (!version) return null;
      return {
        version,
        currentVersion: "0.2.0",
        notes: "",
        async download(onProgress) {
          const total = 4_000_000;
          for (let downloaded = 0; downloaded <= total; downloaded += 500_000) {
            onProgress({ downloaded, total });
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
    async takePendingPaths() {
      return [];
    },
    async onOpenPaths() {},
    onFileDrop() {},

    async pickFiles() {
      const name = window.prompt("Browser preview: path of the demo file to open", `${ROOT}/README.md`);
      return name ? [name] : [];
    },
    async pickFolder() {
      return ROOT;
    },
    async pickSavePath(suggested) {
      return window.prompt("Browser preview: save as", suggested || `${ROOT}/untitled.txt`);
    },

    setTitle(title) {
      document.title = title;
    },
    setWindowTheme() {},
    async toggleFullscreen() {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    },
    onCloseRequested(handler) {
      window.addEventListener("pagehide", () => void handler());
    },
    async closeWindow() {
      window.close();
    },

    async readClipboard() {
      return navigator.clipboard.readText();
    },
    async writeClipboard(text) {
      await navigator.clipboard.writeText(text);
    },
    async reveal() {},
    async openExternal(url) {
      window.open(url, "_blank", "noopener");
    },
  };
}
