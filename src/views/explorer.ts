// File explorer: a tree that reads folders when they are opened and draws only what is visible.

import { backend, type DirEntry } from "../core/backend";
import { runCommand } from "../core/commands";
import { basename, dirname, fileNameProblem, isInside, joinPath, relativeTo, replacePathPrefix, samePath } from "../core/paths";
import { errorMessage } from "../core/util";
import { workspace } from "../workspace/workspace";
import { confirmDialog, promptDialog, toast } from "../ui/dialogs";
import { h, icon, iconButton } from "../ui/dom";
import { fileIcon, folderIcon } from "../ui/fileIcons";
import { menuOpen, openMenu, type MenuEntry } from "../ui/menu";
import { virtualList } from "../ui/virtualList";

interface Row {
  entry: DirEntry;
  depth: number;
  /** Position among, and number of, the entries of its folder. */
  position: number;
  siblings: number;
}

const ROW_HEIGHT = 26;
/** Letters typed within this time are one search. */
const TYPE_AHEAD_MS = 700;

export interface Explorer {
  el: HTMLElement;
  refresh(): Promise<void>;
  focus(): void;
}

export function createExplorer(): Explorer {
  const expanded = new Set<string>();
  const children = new Map<string, DirEntry[]>();
  let rows: Row[] = [];
  let cursor: string | null = null;
  let typed = { text: "", at: 0 };

  const title = h("h2", { class: "pane-title" });
  const actions = h(
    "div",
    { class: "pane-actions" },
    iconButton("newFile", "New File", () => createEntry(false, targetFolder())),
    iconButton("newFolder", "New Folder", () => createEntry(true, targetFolder())),
    iconButton("refresh", "Refresh", () => refresh()),
    iconButton("collapse", "Collapse All", () => {
      expanded.clear();
      saveExpanded();
      render();
    }),
  );
  const tree = h("div", { class: "tree", role: "tree", tabIndex: 0, "aria-label": "Files" });
  const list = virtualList(tree, ROW_HEIGHT, renderRow);
  const note = h("p", { class: "tree-note muted" });
  const empty = h(
    "div",
    { class: "pane-empty" },
    h("p", null, "Open a folder to see its files here."),
    h("button", { class: "button primary", type: "button", onClick: () => runCommand("file.openFolder") }, "Open Folder"),
    h("p", { class: "muted" }, "You can also drop one onto the window."),
  );
  const el = h("div", { class: "pane explorer" }, h("div", { class: "pane-header" }, title, actions), note, tree, empty);

  const saveExpanded = () => {
    workspace.uiState.expanded = [...expanded];
    workspace.touchSession();
  };

  /** Where a new entry goes: into the selected folder, or next to the selected file. */
  function targetFolder(): string {
    const entry = rows.find((r) => r.entry.path === cursor)?.entry;
    return entry ? (entry.isDir ? entry.path : dirname(entry.path)) : workspace.folder!;
  }

  function collect(dir: string, depth: number): void {
    const entries = children.get(dir) ?? [];
    entries.forEach((entry, i) => {
      rows.push({ entry, depth, position: i + 1, siblings: entries.length });
      if (entry.isDir && expanded.has(entry.path)) collect(entry.path, depth + 1);
    });
  }

  function renderRow(index: number): HTMLElement {
    const { entry, depth, position, siblings } = rows[index];
    const open = entry.isDir && expanded.has(entry.path);
    const active = samePath(entry.path, workspace.active?.path ?? null);
    const selected = entry.path === cursor;
    const row = h(
      "div",
      {
        class: `tree-row${entry.isDir ? " dir" : ""}${open ? " open" : ""}${active ? " active" : ""}${selected ? " cursor" : ""}`,
        id: `tree-${index}`,
        role: "treeitem",
        title: entry.path,
        dataset: { index: String(index) },
        style: `--depth:${depth}`,
        "aria-level": String(depth + 1),
        "aria-posinset": String(position),
        "aria-setsize": String(siblings),
        "aria-selected": String(selected),
      },
      h("span", { class: "tree-twist" }, entry.isDir ? icon("chevron", 14) : null),
      entry.isDir ? folderIcon(open) : fileIcon(entry.name),
      h("span", { class: "tree-name" }, entry.name),
    );
    if (entry.isDir) row.setAttribute("aria-expanded", String(open));
    return row;
  }

  function render(): void {
    const { folder } = workspace;
    el.classList.toggle("no-folder", !folder);
    title.textContent = folder ? basename(folder) : "Explorer";
    title.title = folder ?? "";
    actions.hidden = !folder;
    rows = [];
    if (folder) collect(folder, 0);
    note.hidden = !folder || rows.length > 0;
    note.textContent = folder && children.has(folder) ? "This folder is empty." : "Loading…";
    redraw();
  }

  function redraw(): void {
    list.update(rows.length);
    const index = rows.findIndex((r) => r.entry.path === cursor);
    if (index < 0) tree.removeAttribute("aria-activedescendant");
    else tree.setAttribute("aria-activedescendant", `tree-${index}`);
  }

  let shown: string | null = null;
  function markActive(): void {
    const path = workspace.active?.path ?? null;
    if (path === shown) return;
    shown = path;
    if (path) list.reveal(rows.findIndex((r) => samePath(r.entry.path, path)));
    redraw();
  }

  function setCursor(path: string | null): void {
    cursor = path;
    list.reveal(rows.findIndex((r) => r.entry.path === path));
    redraw();
  }

  async function loadDir(path: string): Promise<boolean> {
    const { folder } = workspace;
    try {
      const entries = await backend.readDir(path);
      // Another folder may have been opened meanwhile.
      if (workspace.folder === folder) children.set(path, entries);
      return true;
    } catch {
      if (workspace.folder === folder) {
        children.delete(path);
        expanded.delete(path);
      }
      return false;
    }
  }

  async function toggle(entry: DirEntry, open = !expanded.has(entry.path)): Promise<void> {
    if (open && !children.has(entry.path) && !(await loadDir(entry.path))) {
      toast(`Could not read ${entry.name}.`, { type: "error" });
      return;
    }
    if (open) expanded.add(entry.path);
    else expanded.delete(entry.path);
    saveExpanded();
    render();
  }

  function activateRow(entry: DirEntry): void {
    setCursor(entry.path);
    if (entry.isDir) void toggle(entry);
    else void workspace.openPath(entry.path);
  }

  async function refresh(): Promise<void> {
    const { folder } = workspace;
    if (!folder) return render();
    const [readable] = await Promise.all([folder, ...expanded].map(loadDir));
    if (workspace.folder !== folder) return;
    if (readable) return render();
    toast(`The folder ${folder} is no longer available.`, { type: "warning" });
    await workspace.setFolder(null);
  }

  async function createEntry(isDir: boolean, parent: string): Promise<void> {
    const name = await promptDialog({
      title: `${isDir ? "New Folder" : "New File"} in ${basename(parent)}`,
      placeholder: isDir ? "Folder name" : "File name, or a path like docs/notes.md",
      confirmLabel: "Create",
      validate: (value) => fileNameProblem(value, true),
    });
    if (!name) return;
    const path = joinPath(parent, name);
    try {
      if (isDir) await backend.createDir(path);
      else await backend.createFile(path);
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
      return;
    }
    const { folder } = workspace;
    for (let dir = dirname(path); folder && isInside(dir, folder) && !samePath(dir, folder); dir = dirname(dir)) expanded.add(dir);
    saveExpanded();
    await refresh();
    setCursor(path);
    void workspace.refreshFileIndex();
    if (!isDir) await workspace.openPath(path);
  }

  async function rename(entry: DirEntry): Promise<void> {
    const name = await promptDialog({
      title: `Rename ${entry.name}`,
      value: entry.name,
      confirmLabel: "Rename",
      validate: (value) => fileNameProblem(value),
      selectStem: !entry.isDir,
    });
    if (!name || name === entry.name) return;
    const target = joinPath(dirname(entry.path), name);
    try {
      await backend.renamePath(entry.path, target);
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
      return;
    }
    // Rewrite expanded state for the renamed folder AND all expanded descendants.
    for (const p of [...expanded]) {
      const moved = replacePathPrefix(p, entry.path, target);
      if (moved !== p) {
        expanded.delete(p);
        expanded.add(moved);
      }
    }
    workspace.pathRenamed(entry.path, target);
    await refresh();
    setCursor(target);
    void workspace.refreshFileIndex();
  }

  async function remove(entry: DirEntry): Promise<void> {
    const answer = await confirmDialog({
      title: `Delete ${entry.name}?`,
      message: entry.isDir
        ? `The folder “${entry.name}” and everything in it will be moved to the trash.`
        : `“${entry.name}” will be moved to the trash.`,
      buttons: [{ id: "delete", label: "Move to Trash", danger: true, primary: true }, { id: "cancel", label: "Cancel" }],
    });
    if (answer !== "delete") return;
    try {
      await workspace.trash(entry.path);
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
      return;
    }
    for (const p of [...expanded]) if (isInside(p, entry.path)) expanded.delete(p);
    await refresh();
    void workspace.refreshFileIndex();
  }

  function contextMenu(entry: DirEntry | null, x: number, y: number): void {
    const folder = workspace.folder;
    if (!folder) return;
    const parent = entry ? (entry.isDir ? entry.path : dirname(entry.path)) : folder;
    const items: MenuEntry[] = [
      { label: "New File…", run: () => createEntry(false, parent) },
      { label: "New Folder…", run: () => createEntry(true, parent) },
    ];
    if (entry) {
      items.push(
        "-",
        { label: "Rename…", key: "F2", run: () => rename(entry) },
        { label: "Delete", key: "Delete", danger: true, run: () => remove(entry) },
        "-",
        { label: "Copy Path", run: () => backend.writeClipboard(entry.path) },
        { label: "Copy Relative Path", run: () => backend.writeClipboard(relativeTo(entry.path, folder)) },
      );
    }
    items.push("-", { label: "Reveal in File Manager", run: () => backend.reveal(entry?.path ?? folder), disabled: !backend.native });
    openMenu(items, { x, y });
  }

  const entryOf = (target: EventTarget | null): DirEntry | null => {
    const index = (target as HTMLElement | null)?.closest<HTMLElement>(".tree-row")?.dataset.index;
    return index == null ? null : (rows[Number(index)]?.entry ?? null);
  };

  /** Jumps to the next entry that starts with what is typed, as file managers do. */
  function typeAhead(char: string, from: number): void {
    const now = performance.now();
    typed = { text: now - typed.at < TYPE_AHEAD_MS ? typed.text + char : char, at: now };
    const start = typed.text.length > 1 ? Math.max(0, from) : from + 1;
    for (let i = 0; i < rows.length; i++) {
      const { entry } = rows[(start + i) % rows.length];
      if (entry.name.toLowerCase().startsWith(typed.text.toLowerCase())) return setCursor(entry.path);
    }
  }

  tree.addEventListener("click", (e) => {
    const entry = entryOf(e.target);
    if (entry) activateRow(entry);
  });
  tree.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    // Windows sends this for the menu key too, after the key has already opened the menu below.
    if (e.button !== 2 && menuOpen()) return;
    const entry = entryOf(e.target);
    setCursor(entry?.path ?? null);
    contextMenu(entry, e.clientX, e.clientY);
  });
  tree.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const index = rows.findIndex((r) => r.entry.path === cursor);
    const current = rows[index]?.entry ?? null;
    const page = Math.max(1, Math.floor(tree.clientHeight / ROW_HEIGHT) - 1);
    const go = (i: number) => setCursor(rows[Math.max(0, Math.min(rows.length - 1, i))]?.entry.path ?? null);
    if (e.key === "ArrowDown") go(index + 1);
    else if (e.key === "ArrowUp") go(index - 1);
    else if (e.key === "PageDown") go(index + page);
    else if (e.key === "PageUp") go(index - page);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(rows.length - 1);
    else if (e.key === "Enter" && current) activateRow(current);
    else if (e.key === "ArrowRight" && current?.isDir) {
      if (!expanded.has(current.path)) void toggle(current, true);
      else if (rows[index + 1]?.depth > rows[index].depth) go(index + 1);
    } else if (e.key === "ArrowLeft" && current) {
      if (current.isDir && expanded.has(current.path)) void toggle(current, false);
      else if (rows[index].depth > 0) go(rows.findLastIndex((r, i) => i < index && r.depth < rows[index].depth));
    } else if (e.key === "F2" && current) void rename(current);
    else if (e.key === "Delete" && current) void remove(current);
    else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      const at = tree.querySelector(".tree-row.cursor")?.getBoundingClientRect() ?? tree.getBoundingClientRect();
      contextMenu(current, at.left + 40, at.bottom);
    } else if (e.key.length === 1 && e.key !== " " && rows.length) typeAhead(e.key, index);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  function restoreExpanded(): void {
    expanded.clear();
    const saved = workspace.uiState.expanded;
    const folder = workspace.folder;
    if (!folder || !Array.isArray(saved)) return;
    for (const p of saved) if (typeof p === "string" && isInside(p, folder)) expanded.add(p);
  }

  workspace.events.on("folder", (folder) => {
    children.clear();
    cursor = shown = null;
    restoreExpanded();
    render();
    tree.scrollTop = 0;
    if (folder) void refresh();
  });
  workspace.events.on("active", markActive);
  workspace.events.on("doc", markActive);

  restoreExpanded();
  render();
  if (workspace.folder) void refresh();

  return { el, refresh, focus: () => tree.focus() };
}
