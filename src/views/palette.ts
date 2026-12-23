// Unified palette: files (""), commands (">"), line (":"), symbol ("@").

import { allCommands, commandFullTitle, commandKey, keyLabel, runCommand } from "../core/commands";
import { fuzzyPathScore, searchFileIndex } from "../core/fuzzy";
import { basename, dirname, joinPath, relativeTo, samePath } from "../core/paths";
import { workspace } from "../workspace/workspace";
import { findSymbols, MAX_SYMBOLS, symbolAt, type DocSymbol } from "../editor/symbols";
import { createPreview, jumpTo, type Place } from "../editor/locations";
import { filterItems, openQuickPick, type PickItem, type QuickPickHandle } from "../ui/quickpick";

const MAX_FILE_RESULTS = 60;
const MAX_RECENT_COMMANDS = 8;

type FileTarget = { path: string; line?: number; col?: number };
type SymbolTarget = Place & { symbol: true; line: number };

const isSymbol = (data: unknown): data is SymbolTarget => !!data && typeof data === "object" && "symbol" in data;

function recentCommands(): string[] {
  const list = workspace.uiState.recentCommands;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

function commandItems(query: string): PickItem[] {
  const recent = recentCommands();
  const items = allCommands()
    .filter((c) => !c.hidden && (!c.enabled || c.enabled()))
    .map<PickItem>((c) => ({
      label: commandFullTitle(c),
      hint: keyLabel(commandKey(c)),
      hintKbd: true,
      checked: c.checked?.(),
      data: c.id,
    }));
  if (query.trim()) return filterItems(items, query);
  const rank = (item: PickItem) => {
    const i = recent.indexOf(item.data as string);
    return i < 0 ? Infinity : i;
  };
  return items.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

function fileItem(path: string, display: string, positions?: number[]): PickItem {
  const slash = display.lastIndexOf("/") + 1;
  return {
    label: display.slice(slash),
    description: display.slice(0, Math.max(0, slash - 1)),
    positions: positions?.filter((p) => p >= slash).map((p) => p - slash),
    descriptionPositions: positions?.filter((p) => p < slash - 1),
    kind: "file",
    data: { path } satisfies FileTarget,
  };
}

function fileItems(rawQuery: string): PickItem[] {
  const m = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(rawQuery.trim())!;
  const query = m[1].trim().toLowerCase().replace(/\\/g, "/");
  const line = m[2] ? Number(m[2]) : undefined;
  const col = m[3] ? Number(m[3]) - 1 : undefined;
  const folder = workspace.folder;
  const withTarget = (item: PickItem): PickItem => ({ ...item, data: { ...(item.data as FileTarget), line, col } });

  if (!query) {
    const seen = new Set<string>();
    const items: PickItem[] = [];
    for (const doc of workspace.docs) {
      if (!doc.path || doc === workspace.active) continue;
      seen.add(doc.path);
      items.push({ ...fileItem(doc.path, folder ? relativeTo(doc.path, folder) : doc.path.replace(/\\/g, "/")), hint: "open" });
    }
    for (const p of workspace.recentFiles) {
      if (seen.has(p) || samePath(p, workspace.active?.path ?? null)) continue;
      items.push({ ...fileItem(p, folder ? relativeTo(p, folder) : p.replace(/\\/g, "/")), hint: "recent" });
    }
    return items.map(withTarget);
  }

  const index = workspace.fileIndex();
  if (index) {
    const compact = query.replace(/ /g, "");
    return searchFileIndex(index, query, MAX_FILE_RESULTS).map((i) => {
      const rel = index.files[i];
      const positions: number[] = [];
      fuzzyPathScore(query, rel, index.lower[i], positions, compact, index.slashes[i]);
      return withTarget(fileItem(joinPath(index.root, rel), rel, positions));
    });
  }

  const paths = [...new Set([...workspace.docs.map((d) => d.path).filter((p): p is string => !!p), ...workspace.recentFiles])];
  return paths
    .map((p) => {
      const display = p.replace(/\\/g, "/");
      const positions: number[] = [];
      return { path: p, display, positions, score: fuzzyPathScore(query, display, display.toLowerCase(), positions) };
    })
    .filter((x) => x.score > -Infinity)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_FILE_RESULTS)
    .map((x) => withTarget(fileItem(x.path, x.display, x.positions)));
}

function lineItems(query: string): PickItem[] {
  if (!workspace.active?.state) return [];
  const lines = workspace.view.state.doc.lines;
  const m = /^(\d+)(?:[:,](\d+))?$/.exec(query.trim());
  if (!m) return [{ label: `Type a line number between 1 and ${lines.toLocaleString()}`, data: null }];
  const line = Math.min(Math.max(1, Number(m[1])), lines);
  const col = m[2] ? Number(m[2]) : undefined;
  return [{ label: `Go to line ${line.toLocaleString()}${col ? `, column ${col}` : ""}`, data: { line, col: col ? col - 1 : 0 } }];
}

export function openPalette(prefix: "" | ">" | ":" | "@" = ""): void {
  let handle: QuickPickHandle | null = null;
  const off = workspace.events.on("index", () => handle?.refresh());
  const preview = createPreview(workspace.view);

  let symbols: PickItem[] | null = null;
  let symbolDoc = workspace.view.state.doc;
  let cursorLine = 1;
  function symbolItems(query: string): PickItem[] {
    const doc = workspace.active;
    if (!doc?.state) return [];
    if (!symbols) {
      const state = workspace.view.state;
      symbolDoc = state.doc;
      cursorLine = state.doc.lineAt(state.selection.main.head).number;
      symbols = findSymbols(state.doc, doc.language).map<PickItem>((s: DocSymbol) => {
        const from = state.doc.line(s.line).from + s.col;
        return {
          label: s.name,
          description: s.container ? `${s.kind} in ${s.container}` : s.kind,
          hint: `:${s.line}`,
          data: { symbol: true, line: s.line, from, to: from + s.length } satisfies SymbolTarget,
        };
      });
    }
    return query.trim() ? filterItems(symbols, query) : symbols;
  }

  handle = openQuickPick({
    placeholder: "Search files by name  ( > commands   : line   @ symbol )",
    value: prefix,
    maxItems: MAX_SYMBOLS,
    provide(query) {
      if (query.startsWith(">")) return commandItems(query.slice(1));
      if (query.startsWith(":")) return lineItems(query.slice(1));
      if (query.startsWith("@")) return symbolItems(query.slice(1));
      return fileItems(query);
    },
    initialIndex(items, query) {
      if (query.trim() !== "@") return 0;
      return Math.max(0, symbolAt(items.map((item) => ({ line: (item.data as SymbolTarget).line })), cursorLine));
    },
    onHighlight(item) {
      if (isSymbol(item?.data)) preview.show(item.data);
      else preview.restore();
    },
    emptyText(query) {
      if (query.startsWith(">")) return "No matching commands";
      if (query.startsWith(":")) return "Open a file to go to a line";
      if (query.startsWith("@")) return workspace.active?.state ? (symbols?.length ? "No matching symbols" : "No symbols found in this file") : "Open a file to list its symbols";
      if (!query.trim()) return workspace.folder ? "Type to search files in this folder" : "No recent files. Open a folder to search its files.";
      return workspace.folder && !workspace.fileIndex() ? "Indexing files…" : "No matching files";
    },
    onAccept(item, query) {
      off();
      if (isSymbol(item?.data)) {
        preview.keep();
        jumpTo(workspace.view, item.data, symbolDoc);
        return;
      }
      preview.restore();
      if (!item) return;
      if (query.startsWith(">")) {
        const id = item.data as string;
        workspace.uiState.recentCommands = [id, ...recentCommands().filter((c) => c !== id)].slice(0, MAX_RECENT_COMMANDS);
        workspace.touchSession();
        void runCommand(id);
      } else if (query.startsWith(":")) {
        const target = item.data as { line: number; col: number } | null;
        if (target && workspace.active) workspace.reveal(workspace.active, target);
      } else {
        const target = item.data as FileTarget;
        void workspace.openPath(target.path, { line: target.line, col: target.col });
      }
    },
    onCancel() {
      off();
      preview.restore();
    },
  });
}

export function openRecent(): void {
  const items: PickItem[] = [
    ...workspace.recentFolders.map<PickItem>((p) => ({ label: basename(p), description: dirname(p), hint: "folder", kind: "folder", data: { folder: p } })),
    ...workspace.recentFiles.map<PickItem>((p) => ({ label: basename(p), description: dirname(p), hint: "file", kind: "file", data: { file: p } })),
  ];
  openQuickPick({
    placeholder: "Open a recent file or folder",
    provide: (q) => filterItems(items, q),
    emptyText: () => "Nothing opened recently",
    onAccept(item) {
      const data = item?.data as { folder?: string; file?: string } | undefined;
      if (data?.folder) void workspace.setFolder(data.folder);
      else if (data?.file) void workspace.openPath(data.file);
    },
  });
}
