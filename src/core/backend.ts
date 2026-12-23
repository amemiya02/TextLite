// The boundary between the UI and the host. In the desktop app this is the
// Rust backend; in a plain browser (dev/testing) an in-memory stand-in.

/** "cr" is what Mac OS 9 and some old devices write. */
export type Eol = "lf" | "crlf" | "cr";

export interface FileStat {
  mtime: number;
  size: number;
  readonly: boolean;
}

export interface OpenedFile extends FileStat {
  text: string;
  encoding: string;
  bom: boolean;
  /** Empty when the file has no line breaks to judge by. */
  eol: Eol | "";
  /** Some lines end differently from the others. Saving makes them all alike. */
  mixedEol: boolean;
  binary: boolean;
  lossy: boolean;
}

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface SearchOptions {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  include: string[];
  exclude: string[];
  maxResults?: number;
}

export interface SearchMatch {
  /** 1-based line. */
  line: number;
  /** Column and length in UTF-16 units. */
  col: number;
  len: number;
  /** Preview of the line and the match range inside it. */
  text: string;
  start: number;
  end: number;
}

export type SearchEvent =
  | { type: "file"; path: string; rel: string; matches: SearchMatch[] }
  | { type: "done"; files: number; matches: number; truncated: boolean; cancelled: boolean; elapsedMs: number };

export interface ReplaceSummary {
  files: number;
  replacements: number;
  /** One line for each file that could not be read or changed. */
  errors: string[];
}

export interface AppInfo {
  version: string;
  os: string;
  arch: string;
  debug: boolean;
}

export interface UpdateProgress {
  downloaded: number;
  /** Null when the server does not say how large the download is. */
  total: number | null;
}

export interface AvailableUpdate {
  version: string;
  currentVersion: string;
  notes: string;
  /** Downloads the update and verifies its signature. */
  download(onProgress: (progress: UpdateProgress) => void): Promise<void>;
  /** Installs the downloaded update and restarts. On Windows this ends the process. */
  installAndRestart(): Promise<void>;
  /** Releases the update (and its downloaded data) when it will not be installed. */
  dispose(): Promise<void>;
}

export interface Backend {
  /** True in the desktop app, false for the in-browser stand-in. */
  readonly native: boolean;

  readFile(path: string, encoding?: string): Promise<OpenedFile>;
  writeFile(path: string, text: string, encoding: string, bom: boolean): Promise<FileStat>;
  /** A picture for the Markdown preview, or null when the file is not one. */
  readImage(path: string): Promise<Blob | null>;
  statFiles(paths: string[]): Promise<(FileStat | null)[]>;

  readDir(path: string): Promise<DirEntry[]>;
  pathInfo(path: string): Promise<{ path: string; exists: boolean; isDir: boolean }>;
  createFile(path: string): Promise<void>;
  createDir(path: string): Promise<void>;
  renamePath(from: string, to: string): Promise<void>;
  trashPath(path: string): Promise<void>;

  loadState(key: string): Promise<string | null>;
  saveState(key: string, value: string): Promise<void>;
  deleteState(key: string): Promise<void>;
  listState(prefix: string): Promise<string[]>;

  listFiles(root: string): Promise<{ files: string[]; truncated: boolean }>;
  searchInFiles(root: string, options: SearchOptions, onEvent: (e: SearchEvent) => void): Promise<void>;
  cancelSearch(): Promise<void>;
  replaceInFiles(root: string, options: SearchOptions, replacement: string): Promise<ReplaceSummary>;

  appInfo(): Promise<AppInfo>;
  /** Resolves to null when this is the latest version. */
  checkForUpdate(): Promise<AvailableUpdate | null>;
  takePendingPaths(): Promise<string[]>;
  /** Resolves once the listener is registered. */
  onOpenPaths(handler: (paths: string[]) => void): Promise<void>;
  onFileDrop(handler: (paths: string[]) => void): void;

  pickFiles(): Promise<string[]>;
  pickFolder(): Promise<string | null>;
  pickSavePath(suggested?: string): Promise<string | null>;

  setTitle(title: string): void;
  setWindowTheme(dark: boolean): void;
  toggleFullscreen(): Promise<void>;
  /** `handler` resolves to true when the window may close. */
  onCloseRequested(handler: () => Promise<boolean>): void;
  closeWindow(): Promise<void>;

  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  reveal(path: string): Promise<void>;
  openExternal(url: string): Promise<void>;
}

export let backend: Backend;

export async function initBackend(): Promise<Backend> {
  if ("__TAURI_INTERNALS__" in window) {
    backend = (await import("./backend.tauri")).createTauriBackend();
  } else {
    backend = (await import("./backend.web")).createWebBackend();
  }
  return backend;
}
