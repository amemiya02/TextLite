// File explorer: a lazily loaded tree of the open folder.

import { backend, type DirEntry } from "../core/backend";
import { runCommand } from "../core/commands";
import { basename, dirname, errorMessage, h, icon, isInside, joinPath, normPath, samePath } from "../core/util";
import { workspace } from "../core/workspace";
import { confirmDialog, promptDialog, toast } from "./dialogs";
import { fileIcon, folderIcon } from "./fileIcons";
import { openMenu, type MenuEntry } from "./menu";

interface Row {
  entry: DirEntry;
  depth: number;
}

const INVALID_NAME = /[\\/:*?"<>|]/;

export interface Explorer {
  el: HTMLElement;
  refresh(): Promise<void>;
  focus(): void;
}

export function createExplorer(): Explorer {
  const expanded = new Set<string>();
  const children = new Map<string, DirEntry[]>();
  const rowElements = new Map<string, HTMLElement>();
  let rows: Row[] = [];
  let cursor: string | null = null; // keyboard-focused path

  const title = h("span", { class: "pane-title" });
  const actions = h(
    "div",
    { class: "pane-actions" },
    actionButton("newFile", "New File", () => createEntry(false, workspace.folder!)),
    actionButton("newFolder", "New Folder", () => createEntry(true, workspace.folder!)),
    actionButton("refresh", "Refresh", () => refresh()),
    actionButton("collapse", "Collapse All", () => {
      expanded.clear();
      saveExpanded();
      render();
    }),
  );
  const tree = h("div", { class: "tree", role: "tree", tabIndex: 0, "aria-label": "Files" });
  const empty = h(
    "div",
    { class: "pane-empty" },
    h("p", null, "No folder opened."),
    h("button", { class: "button primary", type: "button", onClick: () => runCommand("file.openFolder") }, "Open Folder"),
    h("p", { class: "muted" }, "Or drop a folder onto the window."),
  );
  const el = h("div", { class: "pane explorer" }, h("div", { class: "pane-header" }, title, actions), tree, empty);

  function actionButton(name: string, label: string, run: () => unknown): HTMLElement {
    return h("button", { class: "icon-button", type: "button", title: label, "aria-label": label, onClick: run }, icon(name));
  }

  function saveExpanded(): void {
    workspace.uiState.expanded = [...expanded];
    workspace.touchSession();
  }

  async function loadDir(path: string): Promise<boolean> {
    try {
      children.set(path, await backend.readDir(path));
      return true;
    } catch {
      children.delete(path);
      expanded.delete(path);
      return false;
    }
  }

  function collect(dir: string, depth: number, out: Row[]): void {
    for (const entry of children.get(dir) ?? []) {
      out.push({ entry, depth });
      if (entry.isDir && expanded.has(entry.path)) collect(entry.path, depth + 1, out);
    }
  }

  function render(): void {
    const folder = workspace.folder;
    el.classList.toggle("no-folder", !folder);
    title.textContent = folder ? basename(folder) : "Explorer";
    title.title = folder ?? "";
    actions.hidden = !folder;
    rowElements.clear();
    if (!folder) {
      tree.replaceChildren();
      return;
    }
    rows = [];
    collect(folder, 0, rows);
    const activePath = workspace.active?.path ?? null;
    const fragment = document.createDocumentFragment();
    for (const { entry, depth } of rows) {
      const open = entry.isDir && expanded.has(entry.path);
      const row = h(
        "div",
        {
          class: `tree-row${entry.isDir ? " dir" : ""}${open ? " open" : ""}`,
          role: "treeitem",
          title: entry.path,
          dataset: { path: entry.path },
          style: `padding-left:${8 + depth * 14}px`,
        },
        h("span", { class: "tree-twist" }, entry.isDir ? icon("chevron", 14) : null),
        entry.isDir ? folderIcon(open) : fileIcon(entry.name),
        h("span", { class: "tree-name" }, entry.name),
      );
      if (entry.isDir) row.setAttribute("aria-expanded", String(open));
      if (samePath(entry.path, activePath)) row.classList.add("active");
      if (entry.path === cursor) row.classList.add("cursor");
      rowElements.set(entry.path, row);
      fragment.append(row);
    }
    tree.replaceChildren(fragment);
  }

  function markActive(): void {
    tree.querySelector(".tree-row.active")?.classList.remove("active");
    const path = workspace.active?.path;
    if (!path) return;
    for (const [rowPath, row] of rowElements) {
      if (samePath(rowPath, path)) {
        row.classList.add("active");
        row.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }

  function setCursor(path: string | null): void {
    if (cursor) rowElements.get(cursor)?.classList.remove("cursor");
    cursor = path;
    const row = path ? rowElements.get(path) : null;
    row?.classList.add("cursor");
    row?.scrollIntoView({ block: "nearest" });
  }

  async function toggle(entry: DirEntry, open?: boolean): Promise<void> {
    const willOpen = open ?? !expanded.has(entry.path);
    if (willOpen) {
      if (!children.has(entry.path) && !(await loadDir(entry.path))) {
        toast(`Could not read ${entry.name}.`, { type: "error" });
        return;
      }
      expanded.add(entry.path);
    } else {
      expanded.delete(entry.path);
    }
    saveExpanded();
    render();
  }

  function activateRow(entry: DirEntry): void {
    setCursor(entry.path);
    if (entry.isDir) void toggle(entry);
    else void workspace.openPath(entry.path);
  }

  /** Re-reads every visible folder; cheap enough to run on window focus. */
  async function refresh(): Promise<void> {
    const folder = workspace.folder;
    if (!folder) {
      render();
      return;
    }
    const dirs = [folder, ...expanded];
    await Promise.all(dirs.map(loadDir));
    if (!children.has(folder)) {
      toast(`The folder ${folder} is no longer available.`, { type: "warning" });
      await workspace.setFolder(null);
      return;
    }
    if (workspace.folder === folder) render();
  }

  // ---- file operations ---------------------------------------------------------

  function validateName(name: string): string | null {
    if (INVALID_NAME.test(name)) return 'A name cannot contain \\ / : * ? " < > |';
    if (name === "." || name === "..") return "That name is reserved.";
    return null;
  }

  async function createEntry(isDir: boolean, parent: string): Promise<void> {
    const name = await promptDialog({
      title: isDir ? "New Folder" : "New File",
      placeholder: isDir ? "Folder name" : "File name",
      confirmLabel: "Create",
      validate: validateName,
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
    if (!samePath(parent, workspace.folder)) expanded.add(parent);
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
      validate: validateName,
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
    if (expanded.delete(entry.path)) expanded.add(target);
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
      buttons: [
        { id: "delete", label: "Move to Trash", danger: true, primary: true },
        { id: "cancel", label: "Cancel" },
      ],
    });
    if (answer !== "delete") return;
    try {
      await backend.trashPath(entry.path);
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
      return;
    }
    expanded.delete(entry.path);
    await refresh();
    void workspace.refreshFileIndex();
    void workspace.checkDisk();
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
        "separator",
        { label: "Rename…", key: "F2", run: () => rename(entry) },
        { label: "Delete", key: "Delete", danger: true, run: () => remove(entry) },
        "separator",
        { label: "Copy Path", run: () => backend.writeClipboard(entry.path) },
        {
          label: "Copy Relative Path",
          run: () => backend.writeClipboard(entry.path.slice(folder.length).replace(/^[\\/]/, "")),
        },
      );
    }
    items.push("separator", {
      label: "Reveal in File Manager",
      run: () => backend.reveal(entry?.path ?? folder),
      disabled: !backend.native,
    });
    openMenu(items, { x, y });
  }

  // ---- events -------------------------------------------------------------------

  const entryOf = (target: EventTarget | null): DirEntry | null => {
    const path = (target as HTMLElement | null)?.closest<HTMLElement>(".tree-row")?.dataset.path;
    return rows.find((r) => r.entry.path === path)?.entry ?? null;
  };

  tree.addEventListener("click", (e) => {
    const entry = entryOf(e.target);
    if (entry) activateRow(entry);
  });
  tree.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const entry = entryOf(e.target);
    setCursor(entry?.path ?? null);
    contextMenu(entry, e.clientX, e.clientY);
  });
  tree.addEventListener("keydown", (e) => {
    const index = rows.findIndex((r) => r.entry.path === cursor);
    const current = rows[index]?.entry ?? null;
    let handled = true;
    if (e.key === "ArrowDown") setCursor(rows[Math.min(rows.length - 1, index + 1)]?.entry.path ?? null);
    else if (e.key === "ArrowUp") setCursor(rows[Math.max(0, index - 1)]?.entry.path ?? null);
    else if (e.key === "Home") setCursor(rows[0]?.entry.path ?? null);
    else if (e.key === "End") setCursor(rows[rows.length - 1]?.entry.path ?? null);
    else if (e.key === "Enter" && current) activateRow(current);
    else if (e.key === "ArrowRight" && current?.isDir) {
      if (!expanded.has(current.path)) void toggle(current, true);
      else setCursor(rows[index + 1]?.entry.path ?? cursor);
    } else if (e.key === "ArrowLeft" && current) {
      if (current.isDir && expanded.has(current.path)) void toggle(current, false);
      else {
        const parent = normPath(dirname(current.path));
        const parentRow = rows.find((r) => normPath(r.entry.path) === parent);
        if (parentRow) setCursor(parentRow.entry.path);
      }
    } else if (e.key === "F2" && current) void rename(current);
    else if (e.key === "Delete" && current) void remove(current);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  /** Expanded folders remembered from the last session, limited to the current root. */
  function restoreExpanded(): void {
    expanded.clear();
    const saved = workspace.uiState.expanded;
    const folder = workspace.folder;
    if (!folder || !Array.isArray(saved)) return;
    for (const p of saved) if (typeof p === "string" && isInside(p, folder)) expanded.add(p);
  }

  workspace.events.on("folder", (folder) => {
    children.clear();
    cursor = null;
    restoreExpanded();
    render();
    if (folder) void refresh();
  });
  workspace.events.on("active", markActive);
  workspace.events.on("doc", markActive);

  restoreExpanded();
  render();
  if (workspace.folder) void refresh();

  return { el, refresh, focus: () => tree.focus() };
}
