// Desktop implementation of Backend, backed by the Rust commands in src-tauri.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { Backend, FileStat, OpenedFile, SearchEvent } from "./backend";

export function createTauriBackend(): Backend {
  const win = getCurrentWindow();
  // Keep a literal U+FEFF at the start of the text if the file really has one.
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  const encoder = new TextEncoder();

  return {
    native: true,

    async readFile(path, encoding) {
      // Payload: [u32 LE header length][JSON metadata][UTF-8 text].
      const raw = await invoke<ArrayBuffer | number[]>("read_file", { path, encoding: encoding ?? null });
      const buffer = raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer;
      const headerLength = new DataView(buffer).getUint32(0, true);
      const meta = JSON.parse(utf8.decode(new Uint8Array(buffer, 4, headerLength)));
      const text = utf8.decode(new Uint8Array(buffer, 4 + headerLength));
      return { ...meta, text } as OpenedFile;
    },

    writeFile(path, text, encoding, bom) {
      return invoke<FileStat>("write_file", encoder.encode(text), {
        headers: {
          "x-path": encodeURIComponent(path),
          "x-encoding": encodeURIComponent(encoding),
          "x-bom": bom ? "1" : "0",
        },
      });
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
    takePendingPaths: () => invoke("take_pending_paths"),

    async onOpenPaths(handler) {
      await listen<string[]>("open-paths", (event) => handler(event.payload));
    },

    onFileDrop(handler) {
      void getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "drop") handler(event.payload.paths);
      });
    },

    async pickFiles() {
      const picked = await open({ multiple: true, directory: false, title: "Open File" });
      if (!picked) return [];
      return Array.isArray(picked) ? picked : [picked];
    },

    async pickFolder() {
      const picked = await open({ directory: true, multiple: false, title: "Open Folder" });
      return typeof picked === "string" ? picked : null;
    },

    pickSavePath: (suggested) => save({ defaultPath: suggested, title: "Save As" }),

    setTitle(title) {
      void win.setTitle(title);
    },

    setWindowTheme(dark) {
      void win.setTheme(dark ? "dark" : "light").catch(() => {});
    },

    async toggleFullscreen() {
      await win.setFullscreen(!(await win.isFullscreen()));
    },

    onCloseRequested(handler) {
      void win.onCloseRequested(async (event) => {
        event.preventDefault();
        let mayClose = true;
        try {
          mayClose = await handler();
        } catch (e) {
          console.error("close handler failed", e);
        }
        if (mayClose) await win.destroy();
      });
    },

    closeWindow: () => win.close(),

    readClipboard: () => readText(),
    writeClipboard: (text) => writeText(text),
    reveal: (path) => revealItemInDir(path),
    openExternal: (url) => openUrl(url),
  };
}
