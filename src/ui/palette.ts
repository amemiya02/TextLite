// The unified palette: files by default, ">" for commands, ":" for a line.

import { allCommands, keyLabel, runCommand } from "../core/commands";
import { basename, dirname, fuzzyPathScore, joinPath, relativeTo, samePath } from "../core/util";
import { workspace } from "../core/workspace";
import { filterItems, openQuickPick, type PickItem, type QuickPickHandle } from "./quickpick";

const MAX_FILE_RESULTS = 60;
const MAX_RECENT_COMMANDS = 8;

type FileTarget = { path: string; line?: number; col?: number };

function recentCommands(): string[] {
  const list = workspace.uiState.recentCommands;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

function commandItems(query: string): PickItem[] {
  const recent = recentCommands();
  const items = allCommands()
    .filter((c) => !c.hidden && (!c.enabled || c.enabled()))
    .map<PickItem>((c) => ({
      label: c.category ? `${c.category}: ${c.title}` : c.title,
      hint: keyLabel(c.key ?? c.keyHint),
      checked: c.checked?.(),
      data: c.id,
    }));
  if (query.trim()) return filterItems(items, query);
  // No query: recently used first, then alphabetical.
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
    data: { path } satisfies FileTarget,
  };
}

function fileItems(rawQuery: string): PickItem[] {
  // "name:12" or "name:12:5" jumps to a position in the chosen file.
  const m = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(rawQuery.trim())!;
  const query = m[1].trim().toLowerCase().replace(/\\/g, "/");
  const line = m[2] ? Number(m[2]) : undefined;
  const col = m[3] ? Number(m[3]) - 1 : undefined;
  const folder = workspace.folder;
  const withTarget = (item: PickItem): PickItem => ({ ...item, data: { ...(item.data as FileTarget), line, col } });

  if (!query) {
    // Open tabs (most useful: the others), then recent files.
    const seen = new Set<string>();
    const items: PickItem[] = [];
    for (const doc of workspace.docs) {
      if (!doc.path || doc === workspace.active) continue;
      seen.add(doc.path);
      items.push({ ...fileItem(doc.path, folder ? relativeTo(doc.path, folder) : doc.path.replace(/\\/g, "/")), hint: "open" });
    }
    for (const path of workspace.recentFiles) {
      if (seen.has(path) || samePath(path, workspace.active?.path ?? null)) continue;
      items.push({ ...fileItem(path, folder ? relativeTo(path, folder) : path.replace(/\\/g, "/")), hint: "recent" });
    }
    return items.map(withTarget);
  }

  const index = workspace.fileIndex();
  const scored: { i: number; score: number }[] = [];
  if (index) {
    for (let i = 0; i < index.files.length; i++) {
      const score = fuzzyPathScore(query, index.files[i], index.lower[i]);
      if (score > -Infinity) scored.push({ i, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, MAX_FILE_RESULTS).map(({ i }) => {
      const rel = index.files[i];
      const positions: number[] = [];
      fuzzyPathScore(query, rel, index.lower[i], positions);
      return withTarget(fileItem(joinPath(index.root, rel), rel, positions));
    });
  }

  // No folder: search open and recent files.
  const paths = [...new Set([...workspace.docs.map((d) => d.path).filter((p): p is string => !!p), ...workspace.recentFiles])];
  return paths
    .map((path) => {
      const display = path.replace(/\\/g, "/");
      const positions: number[] = [];
      return { path, display, positions, score: fuzzyPathScore(query, display, display.toLowerCase(), positions) };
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

/** Opens the palette. `prefix` selects the mode: "" files, ">" commands, ":" line. */
export function openPalette(prefix: "" | ">" | ":" = ""): void {
  let handle: QuickPickHandle | null = null;
  const off = workspace.events.on("index", () => handle?.refresh());
  handle = openQuickPick({
    placeholder: "Search files by name  ( > commands   : line )",
    value: prefix,
    provide(query) {
      if (query.startsWith(">")) return commandItems(query.slice(1));
      if (query.startsWith(":")) return lineItems(query.slice(1));
      return fileItems(query);
    },
    emptyText(query) {
      if (query.startsWith(">")) return "No matching commands";
      if (query.startsWith(":")) return "Open a file to go to a line";
      if (!query.trim()) return workspace.folder ? "Type to search files in this folder" : "No recent files. Open a folder to search its files.";
      if (workspace.folder && !workspace.fileIndex()) return "Indexing files…";
      return "No matching files";
    },
    onAccept(item, query) {
      off();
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
    onCancel: off,
  });
}

/** "Open Recent": recent folders and files in one list. */
export function openRecent(): void {
  const items: PickItem[] = [
    ...workspace.recentFolders.map<PickItem>((path) => ({
      label: basename(path),
      description: dirname(path),
      hint: "folder",
      data: { folder: path },
    })),
    ...workspace.recentFiles.map<PickItem>((path) => ({
      label: basename(path),
      description: dirname(path),
      hint: "file",
      data: { file: path },
    })),
  ];
  openQuickPick({
    placeholder: "Open a recent file or folder",
    provide: (query) => filterItems(items, query),
    emptyText: () => "Nothing opened recently",
    onAccept(item) {
      const data = item?.data as { folder?: string; file?: string } | undefined;
      if (data?.folder) void workspace.setFolder(data.folder);
      else if (data?.file) void workspace.openPath(data.file);
    },
  });
}
