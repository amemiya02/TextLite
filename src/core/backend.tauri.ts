// Desktop implementation of Backend, backed by the Rust commands in src-tauri.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import type { Backend, FileStat, OpenedFile, SearchEvent } from "./backend";

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml",
};

export function createTauriBackend(): Backend {
  const win = getCurrentWindow();
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  const encoder = new TextEncoder();

  return {
    native: true,
    async readFile(path, encoding) {
      const raw = await invoke<ArrayBuffer | number[]>("read_file", { path, encoding: encoding ?? null });
      const buffer = raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer;
      const headerLen = new DataView(buffer).getUint32(0, true);
      const meta = JSON.parse(utf8.decode(new Uint8Array(buffer, 4, headerLen)));
      return { ...meta, text: utf8.decode(new Uint8Array(buffer, 4 + headerLen)) } as OpenedFile;
    },
    writeFile: (path, text, encoding, bom) =>
      invoke<FileStat>("write_file", encoder.encode(text), {
        headers: { "x-path": encodeURIComponent(path), "x-encoding": encodeURIComponent(encoding), "x-bom": bom ? "1" : "0" },
      }),
    async readImage(path) {
      const type = IMAGE_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];
      if (!type) return null;
      const raw = await invoke<ArrayBuffer | number[]>("read_image", { path });
      return new Blob([raw instanceof ArrayBuffer ? raw : new Uint8Array(raw)], { type });
    },
    statFiles: (paths) => invoke("stat_files", { paths }),
    readDir: (path) => invoke("read_dir", { path }),
    pathInfo: (path) => invoke("path_info", { path }),
    createFile: (path) => invoke("create_file", { path }),
    createDir: (path) => invoke("create_dir", { path }),
    renamePath: (from, to) => invoke("rename_path", { from, to }),
    trashPath: (path) => invoke("trash_path", { path }),
    loadState: (key) => invoke("load_state", { key }),
    saveState: (key, value) => invoke("save_state", { key, value }),
    deleteState: (key) => invoke("delete_state", { key }),
    listState: (prefix) => invoke("list_state", { prefix }),
    listFiles: (root) => invoke("list_files", { root }),
    searchInFiles(root, options, onEvent) {
      const channel = new Channel<SearchEvent>();
      channel.onmessage = onEvent;
      return invoke("search_in_files", { root, options, onEvent: channel });
    },
    cancelSearch: () => invoke("cancel_search"),
    replaceInFiles: (root, options, replacement) => invoke("replace_in_files", { root, options, replacement }),
    appInfo: () => invoke("app_info"),
    async checkForUpdate() {
      const update = await check({ timeout: 30000 });
      if (!update) return null;
      return {
        version: update.version,
        currentVersion: update.currentVersion,
        notes: update.body ?? "",
        async download(onProgress) {
          let downloaded = 0;
          let total: number | null = null;
          await update.download((ev) => {
            if (ev.event === "Started") total = ev.data.contentLength ?? null;
            else if (ev.event === "Progress") downloaded += ev.data.chunkLength;
            onProgress({ downloaded, total });
          });
        },
        async installAndRestart() {
          await invoke("save_window_state").catch(console.error);
          await update.install();
          await relaunch();
        },
        dispose: () => update.close().catch(() => {}),
      };
    },
    takePendingPaths: () => invoke("take_pending_paths"),
    onOpenPaths: async (handler) => void (await listen<string[]>("open-paths", (e) => handler(e.payload))),
    onFileDrop: (handler) => void getCurrentWebview().onDragDropEvent((e) => e.payload.type === "drop" && handler(e.payload.paths)),
    async pickFiles() {
      const picked = await open({ multiple: true, directory: false, title: "Open File" });
      return !picked ? [] : Array.isArray(picked) ? picked : [picked];
    },
    pickFolder: async () => {
      const picked = await open({ directory: true, multiple: false, title: "Open Folder" });
      return typeof picked === "string" ? picked : null;
    },
    pickSavePath: (defaultPath) => save({ defaultPath, title: "Save As" }),
    setTitle: (title) => void win.setTitle(title),
    setWindowTheme: (dark) => void win.setTheme(dark ? "dark" : "light").catch(() => {}),
    toggleFullscreen: async () => win.setFullscreen(!(await win.isFullscreen())),
    onCloseRequested(handler) {
      void win.onCloseRequested(async (event) => {
        event.preventDefault();
        let ok = true;
        try {
          ok = await handler();
        } catch (e) {
          console.error("close handler failed", e);
        }
        if (ok) await win.destroy();
      });
    },
    closeWindow: () => win.close(),
    readClipboard: readText,
    writeClipboard: writeText,
    reveal: revealItemInDir,
    openExternal: openUrl,
  };
}
