// Every command in the app, plus the menu bar and editor context menu built
// from them.

import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  cursorMatchingBracket,
  deleteLine,
  indentLess,
  indentMore,
  moveLineDown,
  moveLineUp,
  redo,
  selectAll,
  selectLine,
  selectParentSyntax,
  toggleBlockComment,
  toggleComment,
  undo,
} from "@codemirror/commands";
import { foldAll, unfoldAll } from "@codemirror/language";
import { findNext, findPrevious, selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { backend } from "./core/backend";
import { registerCommands, type Command } from "./core/commands";
import { bookmarkLines, clearBookmarks, gotoBookmark, toggleBookmark } from "./editor/bookmarks";
import { settings, type Settings } from "./core/settings";
import { clamp, errorMessage, isMac, isWindows } from "./core/util";
import { workspace } from "./core/workspace";
import { listMatches, openFind } from "./editor/findPanel";
import { languageNames } from "./editor/languages";
import * as text from "./editor/textCommands";
import { applyTheme, themes } from "./themes";
import { checkForUpdates } from "./updater";
import { confirmDialog, toast } from "./ui/dialogs";
import { ICONS_LICENSE } from "./ui/fileIcons.data";
import { openKeybindings } from "./ui/keybindings";
import { pickLocation } from "./ui/locations";
import { openMenu } from "./ui/menu";
import type { MenuDefinition } from "./ui/menubar";
import { openPalette, openRecent } from "./ui/palette";
import { pick } from "./ui/quickpick";

/** What commands need from the window layout. */
export interface UiApi {
  showSidebar(view: "explorer" | "search"): void;
  focusSearch(query?: string): void;
}

/** [label, encoding name as the backend reports it, write a BOM] */
const ENCODINGS: [string, string, boolean][] = [
  ["UTF-8", "UTF-8", false],
  ["UTF-8 with BOM", "UTF-8", true],
  ["UTF-16 LE", "UTF-16LE", true],
  ["UTF-16 BE", "UTF-16BE", true],
  ["Western (Windows-1252)", "windows-1252", false],
  ["Western (ISO-8859-15)", "ISO-8859-15", false],
  ["Central European (Windows-1250)", "windows-1250", false],
  ["Central European (ISO-8859-2)", "ISO-8859-2", false],
  ["Cyrillic (Windows-1251)", "windows-1251", false],
  ["Cyrillic (KOI8-R)", "KOI8-R", false],
  ["Cyrillic (KOI8-U)", "KOI8-U", false],
  ["Greek (Windows-1253)", "windows-1253", false],
  ["Turkish (Windows-1254)", "windows-1254", false],
  ["Hebrew (Windows-1255)", "windows-1255", false],
  ["Arabic (Windows-1256)", "windows-1256", false],
  ["Baltic (Windows-1257)", "windows-1257", false],
  ["Vietnamese (Windows-1258)", "windows-1258", false],
  ["Thai (Windows-874)", "windows-874", false],
  ["Chinese Simplified (GBK)", "GBK", false],
  ["Chinese Simplified (GB18030)", "gb18030", false],
  ["Chinese Traditional (Big5)", "Big5", false],
  ["Japanese (Shift JIS)", "Shift_JIS", false],
  ["Japanese (EUC-JP)", "EUC-JP", false],
  ["Japanese (ISO-2022-JP)", "ISO-2022-JP", false],
  ["Korean (EUC-KR)", "EUC-KR", false],
  ["DOS Cyrillic (IBM866)", "IBM866", false],
  ["Mac Roman", "macintosh", false],
];

const hasDoc = () => !!workspace.active?.state;
const activeDoc = () => (workspace.active?.state ? workspace.active : null);

/** Wraps an editor command so it runs on the shared view and returns focus to it. */
const editor = (fn: (view: EditorView) => unknown) => () => {
  if (!hasDoc()) return;
  fn(workspace.view);
  workspace.view.focus();
};

/** Text of the selection; with no selection, the whole current line(s), like most editors. */
function clipboardText(state: EditorState): string {
  const ranges = state.selection.ranges.filter((r) => !r.empty);
  if (ranges.length) return ranges.map((r) => state.sliceDoc(r.from, r.to)).join("\n");
  const lines = new Set(state.selection.ranges.map((r) => state.doc.lineAt(r.head).number));
  return [...lines].map((n) => state.doc.line(n).text + "\n").join("");
}

async function copy(cut: boolean): Promise<void> {
  if (!hasDoc()) return;
  const view = workspace.view;
  const { state } = view;
  await backend.writeClipboard(clipboardText(state));
  if (cut && !state.readOnly) {
    if (state.selection.ranges.some((r) => !r.empty)) view.dispatch(state.replaceSelection(""), { userEvent: "delete.cut" });
    else deleteLine(view);
  }
  view.focus();
}

async function paste(): Promise<void> {
  if (!hasDoc()) return;
  let clip: string;
  try {
    clip = await backend.readClipboard();
  } catch (e) {
    toast(`Could not read the clipboard: ${errorMessage(e)}`, { type: "error" });
    return;
  }
  if (!clip) return;
  const view = workspace.view;
  view.dispatch(view.state.replaceSelection(clip.replace(/\r\n?/g, "\n")), { userEvent: "input.paste", scrollIntoView: true });
  view.focus();
}

function zoom(delta: number): void {
  settings.set({ fontSize: delta === 0 ? 14 : clamp(settings.get("fontSize") + delta, 8, 40) });
}

async function pickLanguage(): Promise<void> {
  const doc = activeDoc();
  if (!doc) return;
  const name = await pick(
    "Select language mode",
    languageNames().map((n) => ({ label: n, value: n, checked: n === doc.language })),
  );
  if (name) workspace.setLanguage(doc, name);
}

async function pickEncoding(): Promise<void> {
  const doc = activeDoc();
  if (!doc || doc.kind !== "file") return;
  const action = doc.path
    ? await pick("Encoding", [
        { label: "Reopen with Encoding…", description: "Re-read the file, interpreting its bytes differently", value: "reopen" as const },
        { label: "Save with Encoding…", description: "Convert the file to another encoding", value: "save" as const },
      ])
    : ("save" as const);
  if (!action) return;
  const choice = await pick(
    action === "reopen" ? "Reopen with encoding" : "Save with encoding",
    ENCODINGS.map(([label, name, bom]) => ({
      label,
      value: { name, bom },
      checked: doc.encoding === name && doc.bom === bom,
    })),
  );
  if (!choice) return;
  if (action === "reopen") {
    if (doc.dirty) {
      const answer = await confirmDialog({
        title: "Discard changes?",
        message: `Reopening ${doc.name} with another encoding discards your unsaved changes.`,
        buttons: [
          { id: "cancel", label: "Cancel", primary: true },
          { id: "reopen", label: "Reopen", danger: true },
        ],
      });
      if (answer !== "reopen") return;
    }
    await workspace.reload(doc, { encoding: choice.name });
  } else if (doc.path) {
    await workspace.save(doc, { encoding: choice });
  } else {
    doc.encoding = choice.name;
    doc.bom = choice.bom;
    workspace.events.emit("doc", doc);
  }
}

async function pickEol(): Promise<void> {
  const doc = activeDoc();
  if (!doc || doc.kind !== "file") return;
  const eol = await pick("Select line ending", [
    { label: "LF", description: "Unix, macOS", value: "lf" as const, checked: doc.eol === "lf" },
    { label: "CRLF", description: "Windows", value: "crlf" as const, checked: doc.eol === "crlf" },
  ]);
  if (eol) workspace.setEol(doc, eol);
}

async function pickIndentation(): Promise<void> {
  const doc = activeDoc();
  if (!doc) return;
  const action = await pick("Indentation", [
    { label: "Indent Using Spaces", value: "spaces" as const, checked: doc.insertSpaces },
    { label: "Indent Using Tabs", value: "tabs" as const, checked: !doc.insertSpaces },
    { label: "Convert Indentation to Spaces", value: "toSpaces" as const },
    { label: "Convert Indentation to Tabs", value: "toTabs" as const },
  ]);
  if (!action) return;
  if (action === "toSpaces" || action === "toTabs") {
    text.convertIndentation(workspace.view, action === "toSpaces", doc.indentSize);
    workspace.setIndent(doc, doc.indentSize, action === "toSpaces");
    return;
  }
  const size = await pick(
    action === "spaces" ? "Spaces per indent" : "Tab display width",
    [1, 2, 3, 4, 6, 8].map((n) => ({ label: String(n), value: n, checked: n === doc.indentSize })),
  );
  if (size) workspace.setIndent(doc, size, action === "spaces");
}

async function pickTheme(): Promise<void> {
  const original = settings.get("theme");
  const preview = (id: string) => {
    applyTheme(id);
    workspace.reconfigureAll();
  };
  const choice = await pick(
    "Select color theme",
    [{ id: "auto", label: "Auto (follow system)" }, ...themes].map((t) => ({
      label: t.label,
      value: t.id,
      checked: t.id === original,
    })),
    (id) => preview(id ?? original),
  );
  if (choice && choice !== original) settings.set({ theme: choice });
  else preview(original);
}

function jumpToBookmark(direction: 1 | -1): void {
  if (!hasDoc()) return;
  if (!gotoBookmark(workspace.view, direction)) toast("This file has no bookmarks. Add one with Toggle Bookmark.");
  workspace.view.focus();
}

function listBookmarks(): void {
  if (!hasDoc()) return;
  const view = workspace.view;
  const { state } = view;
  const here = state.doc.lineAt(state.selection.main.head).number;
  const lines = bookmarkLines(state);
  pickLocation(view, {
    placeholder: "Go to bookmark",
    emptyText: "This file has no bookmarks",
    maxItems: 1000,
    initial: Math.max(0, lines.findIndex((n) => n >= here)),
    items: lines.map((n) => {
      const line = state.doc.line(n);
      const text = line.text.trim().slice(0, 160).replace(/\t/g, " ");
      return { label: text || "(empty line)", hint: `:${n}`, from: line.from, to: line.from };
    }),
  });
}

async function about(): Promise<void> {
  const info = await backend.appInfo();
  const answer = await confirmDialog({
    title: "TextLite",
    message: `Version ${info.version} (${info.os} ${info.arch})`,
    detail: "A light-weight, fast, cross-platform text editor. Built with Tauri and CodeMirror.",
    buttons: [
      { id: "ok", label: "OK", primary: true },
      { id: "notices", label: "Third-Party Notices" },
    ],
    cancelId: "ok",
  });
  if (answer !== "notices") return;
  await confirmDialog({
    title: "Third-Party Notices",
    message: "The file-type icons are from Material Icon Theme.",
    detail: ICONS_LICENSE,
    buttons: [{ id: "ok", label: "OK", primary: true }],
    cancelId: "ok",
  });
}

export function registerAppCommands(ui: UiApi): void {
  const toggleSetting = (id: string, title: string, key: { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings], shortcut?: string): Command => ({
    id,
    title,
    category: "View",
    key: shortcut,
    run: () => settings.toggle(key),
    checked: () => settings.get(key),
  });

  const commands: Command[] = [
    // ---- File ----
    { id: "file.new", title: "New File", category: "File", key: "Mod+N", run: () => workspace.newFile() },
    { id: "file.open", title: "Open File…", category: "File", key: "Mod+O", run: () => workspace.openFileDialog() },
    { id: "file.openFolder", title: "Open Folder…", category: "File", key: "Mod+Shift+O", run: () => workspace.openFolderDialog() },
    { id: "file.openRecent", title: "Open Recent…", category: "File", run: openRecent },
    { id: "file.save", title: "Save", category: "File", key: "Mod+S", enabled: hasDoc, run: () => workspace.save(workspace.active!) },
    { id: "file.saveAs", title: "Save As…", category: "File", key: "Mod+Shift+S", enabled: () => hasDoc() && workspace.active!.kind === "file", run: () => workspace.save(workspace.active!, { saveAs: true }) },
    { id: "file.saveAll", title: "Save All", category: "File", run: () => workspace.saveAll() },
    {
      id: "file.revert",
      title: "Revert File",
      category: "File",
      enabled: () => !!activeDoc()?.path,
      run: () => workspace.reload(workspace.active!),
    },
    { id: "file.encoding", title: "Change Encoding…", category: "File", enabled: () => activeDoc()?.kind === "file", run: pickEncoding },
    { id: "file.eol", title: "Change Line Endings…", category: "File", enabled: () => activeDoc()?.kind === "file", run: pickEol },
    { id: "file.close", title: "Close Tab", category: "File", key: "Mod+W", enabled: () => !!workspace.active, run: () => workspace.close(workspace.active!) },
    { id: "file.closeAll", title: "Close All Tabs", category: "File", key: "Mod+Shift+W", enabled: () => workspace.docs.length > 0, run: () => workspace.closeMany([...workspace.docs]) },
    { id: "file.reopenClosed", title: "Reopen Closed Tab", category: "File", key: "Mod+Shift+T", run: () => workspace.reopenClosed() },
    { id: "file.closeFolder", title: "Close Folder", category: "File", enabled: () => !!workspace.folder, run: () => workspace.setFolder(null) },
    {
      id: "file.copyPath",
      title: "Copy Path of Active File",
      category: "File",
      enabled: () => !!workspace.active?.path,
      run: () => backend.writeClipboard(workspace.active!.path!),
    },
    {
      id: "file.reveal",
      title: "Reveal Active File in File Manager",
      category: "File",
      enabled: () => !!workspace.active?.path && backend.native,
      run: () => backend.reveal(workspace.active!.path!),
    },
    { id: "app.quit", title: "Exit", category: "File", keyHint: isWindows ? "Alt+F4" : undefined, key: isWindows ? undefined : "Mod+Q", run: () => backend.closeWindow() },

    // ---- Edit ----
    { id: "edit.undo", title: "Undo", category: "Edit", keyHint: "Mod+Z", enabled: hasDoc, run: editor(undo) },
    { id: "edit.redo", title: "Redo", category: "Edit", keyHint: isMac ? "Mod+Shift+Z" : "Mod+Y", enabled: hasDoc, run: editor(redo) },
    { id: "edit.cut", title: "Cut", category: "Edit", keyHint: "Mod+X", enabled: hasDoc, run: () => copy(true) },
    { id: "edit.copy", title: "Copy", category: "Edit", keyHint: "Mod+C", enabled: hasDoc, run: () => copy(false) },
    { id: "edit.paste", title: "Paste", category: "Edit", keyHint: "Mod+V", enabled: hasDoc, run: paste },
    { id: "edit.toggleComment", title: "Toggle Line Comment", category: "Edit", keyHint: "Mod+/", enabled: hasDoc, run: editor(toggleComment) },
    { id: "edit.toggleBlockComment", title: "Toggle Block Comment", category: "Edit", keyHint: "Alt+Shift+A", enabled: hasDoc, run: editor(toggleBlockComment) },
    { id: "edit.indent", title: "Indent Lines", category: "Edit", keyHint: "Mod+]", enabled: hasDoc, run: editor(indentMore) },
    { id: "edit.outdent", title: "Outdent Lines", category: "Edit", keyHint: "Mod+[", enabled: hasDoc, run: editor(indentLess) },
    { id: "edit.duplicateLine", title: "Duplicate Line", category: "Edit", key: "Mod+Shift+D", when: "editor", enabled: hasDoc, run: editor(copyLineDown) },
    { id: "edit.deleteLine", title: "Delete Line", category: "Edit", keyHint: "Mod+Shift+K", enabled: hasDoc, run: editor(deleteLine) },
    { id: "edit.moveLineUp", title: "Move Line Up", category: "Edit", keyHint: "Alt+ArrowUp", enabled: hasDoc, run: editor(moveLineUp) },
    { id: "edit.moveLineDown", title: "Move Line Down", category: "Edit", keyHint: "Alt+ArrowDown", enabled: hasDoc, run: editor(moveLineDown) },
    { id: "edit.joinLines", title: "Join Lines", category: "Edit", key: "Mod+J", when: "editor", enabled: hasDoc, run: editor(text.joinLines) },
    { id: "edit.sortLines", title: "Sort Lines Ascending", category: "Edit", key: "F9", when: "editor", enabled: hasDoc, run: editor(text.sortLinesAscending) },
    { id: "edit.sortLinesDesc", title: "Sort Lines Descending", category: "Edit", enabled: hasDoc, run: editor(text.sortLinesDescending) },
    { id: "edit.sortLinesNatural", title: "Sort Lines Naturally (Ignore Case, Numeric)", category: "Edit", enabled: hasDoc, run: editor(text.sortLinesNatural) },
    { id: "edit.uniqueLines", title: "Remove Duplicate Lines", category: "Edit", enabled: hasDoc, run: editor(text.removeDuplicateLines) },
    { id: "edit.reverseLines", title: "Reverse Lines", category: "Edit", enabled: hasDoc, run: editor(text.reverseLines) },
    { id: "edit.removeEmptyLines", title: "Remove Empty Lines", category: "Edit", enabled: hasDoc, run: editor(text.removeEmptyLines) },
    { id: "edit.upperCase", title: "Transform to Uppercase", category: "Edit", enabled: hasDoc, run: editor(text.toUpperCase) },
    { id: "edit.lowerCase", title: "Transform to Lowercase", category: "Edit", enabled: hasDoc, run: editor(text.toLowerCase) },
    { id: "edit.titleCase", title: "Transform to Title Case", category: "Edit", enabled: hasDoc, run: editor(text.toTitleCase) },
    { id: "edit.trimWhitespace", title: "Trim Trailing Whitespace", category: "Edit", enabled: hasDoc, run: editor(text.trimTrailingWhitespace) },

    // ---- Selection ----
    { id: "selection.all", title: "Select All", category: "Selection", keyHint: "Mod+A", enabled: hasDoc, run: editor(selectAll) },
    { id: "selection.line", title: "Select Line", category: "Selection", key: "Mod+L", when: "editor", enabled: hasDoc, run: editor(selectLine) },
    { id: "selection.expand", title: "Expand Selection to Enclosing Syntax", category: "Selection", keyHint: "Mod+I", enabled: hasDoc, run: editor(selectParentSyntax) },
    { id: "selection.nextOccurrence", title: "Add Next Occurrence", category: "Selection", key: "Mod+D", when: "editor", enabled: hasDoc, run: editor(selectNextOccurrence) },
    { id: "selection.allOccurrences", title: "Select All Occurrences", category: "Selection", key: "Mod+Shift+L", when: "editor", enabled: hasDoc, run: editor(selectSelectionMatches) },
    { id: "selection.cursorAbove", title: "Add Cursor Above", category: "Selection", key: "Mod+Alt+ArrowUp", when: "editor", enabled: hasDoc, run: editor(addCursorAbove) },
    { id: "selection.cursorBelow", title: "Add Cursor Below", category: "Selection", key: "Mod+Alt+ArrowDown", when: "editor", enabled: hasDoc, run: editor(addCursorBelow) },

    // ---- Find ----
    { id: "find.find", title: "Find…", category: "Find", key: "Mod+F", enabled: hasDoc, run: () => openFind(workspace.view, false) },
    { id: "find.replace", title: "Replace…", category: "Find", key: isMac ? "Mod+Alt+F" : "Mod+H", enabled: hasDoc, run: () => openFind(workspace.view, true) },
    { id: "find.next", title: "Find Next", category: "Find", key: "F3", enabled: hasDoc, run: () => findNext(workspace.view) },
    { id: "find.previous", title: "Find Previous", category: "Find", key: "Shift+F3", enabled: hasDoc, run: () => findPrevious(workspace.view) },
    { id: "find.listMatches", title: "List All Matches in File", category: "Find", enabled: hasDoc, run: () => listMatches(workspace.view) },
    {
      id: "find.inFiles",
      title: "Find in Files…",
      category: "Find",
      key: "Mod+Shift+F",
      run: () => {
        // Seed the search with a single-line selection, if there is one.
        const state = hasDoc() ? workspace.view.state : null;
        const selection = state?.selection.main;
        const seed = state && selection && !selection.empty ? state.sliceDoc(selection.from, selection.to) : "";
        ui.focusSearch(seed && !seed.includes("\n") && seed.length < 200 ? seed : undefined);
      },
    },

    // ---- View ----
    { id: "view.palette", title: "Command Palette…", category: "View", key: "Mod+Shift+P", altKeys: ["F1"], hidden: true, run: () => openPalette(">") },
    { id: "view.explorer", title: "Show Explorer", category: "View", key: "Mod+Shift+E", run: () => ui.showSidebar("explorer") },
    toggleSetting("view.sidebar", "Toggle Sidebar", "showSidebar", "Mod+B"),
    toggleSetting("view.statusBar", "Toggle Status Bar", "showStatusBar"),
    toggleSetting("view.menuBar", "Toggle Menu Bar", "showMenuBar"),
    toggleSetting("view.minimap", "Toggle Minimap", "minimap"),
    toggleSetting("view.fileIcons", "Toggle File Icons", "fileIcons"),
    toggleSetting("view.wordWrap", "Toggle Word Wrap", "wordWrap", "Alt+Z"),
    toggleSetting("view.lineNumbers", "Toggle Line Numbers", "lineNumbers"),
    toggleSetting("view.indentGuides", "Toggle Indent Guides", "indentGuides"),
    toggleSetting("view.whitespace", "Toggle Render Whitespace", "renderWhitespace"),
    { id: "view.zoomIn", title: "Zoom In", category: "View", key: "Mod+=", altKeys: ["Mod+Shift+="], run: () => zoom(1) },
    { id: "view.zoomOut", title: "Zoom Out", category: "View", key: "Mod+-", run: () => zoom(-1) },
    { id: "view.zoomReset", title: "Reset Zoom", category: "View", key: "Mod+0", run: () => zoom(0) },
    { id: "view.theme", title: "Color Theme…", category: "View", run: pickTheme },
    { id: "view.fullscreen", title: "Toggle Full Screen", category: "View", key: "F11", run: () => backend.toggleFullscreen() },
    { id: "view.foldAll", title: "Fold All", category: "View", enabled: hasDoc, run: editor(foldAll) },
    { id: "view.unfoldAll", title: "Unfold All", category: "View", enabled: hasDoc, run: editor(unfoldAll) },
    { id: "editor.language", title: "Change Language Mode…", category: "Editor", enabled: hasDoc, run: pickLanguage },
    { id: "editor.indentation", title: "Change Indentation…", category: "Editor", enabled: hasDoc, run: pickIndentation },

    // ---- Go ----
    { id: "go.file", title: "Go to File…", category: "Go", key: "Mod+P", hidden: true, run: () => openPalette("") },
    { id: "go.line", title: "Go to Line…", category: "Go", key: "Mod+G", enabled: hasDoc, hidden: true, run: () => openPalette(":") },
    { id: "go.symbol", title: "Go to Symbol…", category: "Go", key: "Mod+R", enabled: hasDoc, run: () => openPalette("@") },
    { id: "bookmarks.toggle", title: "Toggle Bookmark", category: "Bookmarks", key: "Mod+F2", when: "editor", enabled: hasDoc, run: editor(toggleBookmark) },
    { id: "bookmarks.next", title: "Next Bookmark", category: "Bookmarks", key: "F2", when: "editor", enabled: hasDoc, run: () => jumpToBookmark(1) },
    { id: "bookmarks.previous", title: "Previous Bookmark", category: "Bookmarks", key: "Shift+F2", when: "editor", enabled: hasDoc, run: () => jumpToBookmark(-1) },
    { id: "bookmarks.list", title: "List Bookmarks…", category: "Bookmarks", enabled: hasDoc, run: listBookmarks },
    { id: "bookmarks.clear", title: "Clear Bookmarks", category: "Bookmarks", enabled: hasDoc, run: editor(clearBookmarks) },
    { id: "go.bracket", title: "Go to Matching Bracket", category: "Go", keyHint: "Mod+Shift+\\", enabled: hasDoc, run: editor(cursorMatchingBracket) },
    { id: "go.nextTab", title: "Next Tab", category: "Go", key: "Mod+Tab", altKeys: ["Mod+PageDown"], run: () => workspace.activateOffset(1) },
    { id: "go.previousTab", title: "Previous Tab", category: "Go", key: "Mod+Shift+Tab", altKeys: ["Mod+PageUp"], run: () => workspace.activateOffset(-1) },
    ...Array.from({ length: 9 }, (_, i): Command => ({
      id: `go.tab${i + 1}`,
      title: `Go to Tab ${i + 1}`,
      key: `Alt+${i + 1}`,
      hidden: true,
      run: () => {
        const doc = workspace.docs[i];
        if (doc) void workspace.activate(doc);
      },
    })),

    // ---- Preferences / Help ----
    { id: "prefs.settings", title: "Open Settings", category: "Preferences", key: "Mod+,", run: () => workspace.openSettings() },
    { id: "prefs.resetSettings", title: "Reset All Settings to Defaults", category: "Preferences", run: () => settings.replace({}) },
    { id: "prefs.keybindings", title: "Keyboard Shortcuts…", category: "Preferences", run: () => openKeybindings() },
    { id: "help.checkUpdates", title: "Check for Updates…", category: "Help", run: () => checkForUpdates(true) },
    { id: "help.about", title: "About TextLite", category: "Help", run: about },
  ];
  registerCommands(commands);

  workspace.onContextMenu = (event) => {
    event.preventDefault();
    openMenu(
      [
        { command: "edit.cut" },
        { command: "edit.copy" },
        { command: "edit.paste" },
        "separator",
        { command: "selection.all" },
        { command: "selection.nextOccurrence" },
        "separator",
        { command: "edit.toggleComment" },
        { command: "bookmarks.toggle" },
        { command: "find.inFiles" },
        "separator",
        { command: "file.copyPath", label: "Copy File Path" },
        { command: "file.reveal", label: "Reveal in File Manager" },
        "separator",
        { command: "view.palette" },
      ],
      { x: event.clientX, y: event.clientY },
    );
  };
}

export const menuDefinitions: MenuDefinition[] = [
  {
    label: "File",
    entries: [
      { command: "file.new" },
      { command: "file.open" },
      { command: "file.openFolder" },
      { command: "file.openRecent" },
      "separator",
      { command: "file.save" },
      { command: "file.saveAs" },
      { command: "file.saveAll" },
      "separator",
      { command: "file.encoding" },
      { command: "file.eol" },
      { command: "file.revert" },
      "separator",
      { command: "file.close" },
      { command: "file.closeAll" },
      { command: "file.reopenClosed" },
      { command: "file.closeFolder" },
      "separator",
      { command: "prefs.settings", label: "Settings" },
      { command: "prefs.keybindings" },
      "separator",
      { command: "app.quit" },
    ],
  },
  {
    label: "Edit",
    entries: [
      { command: "edit.undo" },
      { command: "edit.redo" },
      "separator",
      { command: "edit.cut" },
      { command: "edit.copy" },
      { command: "edit.paste" },
      "separator",
      { command: "edit.toggleComment" },
      { command: "edit.toggleBlockComment" },
      { command: "edit.indent" },
      { command: "edit.outdent" },
      "separator",
      { command: "edit.duplicateLine" },
      { command: "edit.deleteLine" },
      { command: "edit.moveLineUp" },
      { command: "edit.moveLineDown" },
      { command: "edit.joinLines" },
      "separator",
      { command: "edit.sortLines" },
      { command: "edit.uniqueLines" },
      { command: "edit.upperCase" },
      { command: "edit.lowerCase" },
      { command: "edit.trimWhitespace" },
    ],
  },
  {
    label: "Selection",
    entries: [
      { command: "selection.all" },
      { command: "selection.line" },
      { command: "selection.expand" },
      "separator",
      { command: "selection.nextOccurrence" },
      { command: "selection.allOccurrences" },
      "separator",
      { command: "selection.cursorAbove" },
      { command: "selection.cursorBelow" },
    ],
  },
  {
    label: "Find",
    entries: [
      { command: "find.find" },
      { command: "find.replace" },
      { command: "find.next" },
      { command: "find.previous" },
      { command: "find.listMatches" },
      "separator",
      { command: "find.inFiles" },
    ],
  },
  {
    label: "View",
    entries: [
      { command: "view.palette" },
      "separator",
      { command: "view.sidebar", label: "Sidebar" },
      { command: "view.statusBar", label: "Status Bar" },
      { command: "view.minimap", label: "Minimap" },
      { command: "view.fileIcons", label: "File Icons" },
      "separator",
      { command: "view.wordWrap", label: "Word Wrap" },
      { command: "view.lineNumbers", label: "Line Numbers" },
      { command: "view.indentGuides", label: "Indent Guides" },
      { command: "view.whitespace", label: "Render Whitespace" },
      "separator",
      { command: "view.zoomIn" },
      { command: "view.zoomOut" },
      { command: "view.zoomReset" },
      "separator",
      { command: "view.theme" },
      { command: "editor.language" },
      { command: "editor.indentation" },
      "separator",
      { command: "view.fullscreen", label: "Full Screen" },
    ],
  },
  {
    label: "Go",
    entries: [
      { command: "go.file" },
      { command: "go.symbol" },
      { command: "go.line" },
      { command: "go.bracket" },
      "separator",
      { command: "bookmarks.toggle" },
      { command: "bookmarks.next" },
      { command: "bookmarks.previous" },
      { command: "bookmarks.list" },
      { command: "bookmarks.clear" },
      "separator",
      { command: "go.nextTab" },
      { command: "go.previousTab" },
      { command: "file.reopenClosed" },
    ],
  },
  {
    label: "Help",
    entries: [
      { command: "view.palette", label: "All Commands…" },
      { command: "prefs.keybindings" },
      { command: "prefs.settings" },
      "separator",
      { command: "help.checkUpdates" },
      { command: "help.about" },
    ],
  },
];
