// Every command of the app, the menu bar, and the context menu of the editor.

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
  selectAll,
  selectLine,
  selectParentSyntax,
  toggleBlockComment,
  toggleComment,
} from "@codemirror/commands";
import { foldAll, indentUnit, unfoldAll } from "@codemirror/language";
import { findNext, findPrevious, selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";
import { backend } from "../core/backend";
import { commandEvents, commandKey, getCommand, keyLabel, registerCommands, runCommand, type Command } from "../core/commands";
import { schema, settings, type FlagKey } from "../core/settings";
import { errorMessage, isMac, isWindows } from "../core/util";
import { workspace } from "../workspace/workspace";
import { bookmarkLines, clearBookmarks, gotoBookmark, toggleBookmark } from "../editor/bookmarks";
import { copied, pasted } from "../editor/clipboard";
import { macroState } from "../editor/extensions";
import { listMatches, openFind } from "../editor/findPanel";
import { formatJson } from "../editor/json";
import { languageNames } from "../core/languages";
import { isRecording, playMacro, readSteps, recordCommand, startRecording, stopRecording, type MacroStep } from "../editor/macros";
import * as text from "../editor/textCommands";
import { applyTheme, themes } from "../core/themes";
import { confirmDialog, progressDialog, toast } from "../ui/dialogs";
import { openKeybindings } from "../views/keybindings";
import { pickLocation } from "../editor/locations";
import type { Layout } from "../views/layout";
import { openMenu } from "../ui/menu";
import type { MenuDefinition } from "../views/menubar";
import { openPalette, openRecent } from "../views/palette";
import { openQuickPick, pick } from "../ui/quickpick";
import { openSettingsDialog, resetSettings } from "../views/settingsDialog";
import { checkForUpdates } from "./updater";

const ENCODINGS: [string, string, boolean?][] = [
  ["UTF-8", "UTF-8"],
  ["UTF-8 with BOM", "UTF-8", true],
  ["UTF-16 LE", "UTF-16LE", true],
  ["UTF-16 BE", "UTF-16BE", true],
  ["Western (Windows-1252)", "windows-1252"],
  ["Western (ISO-8859-15)", "ISO-8859-15"],
  ["Central European (Windows-1250)", "windows-1250"],
  ["Central European (ISO-8859-2)", "ISO-8859-2"],
  ["Cyrillic (Windows-1251)", "windows-1251"],
  ["Cyrillic (KOI8-R)", "KOI8-R"],
  ["Cyrillic (KOI8-U)", "KOI8-U"],
  ["Greek (Windows-1253)", "windows-1253"],
  ["Turkish (Windows-1254)", "windows-1254"],
  ["Hebrew (Windows-1255)", "windows-1255"],
  ["Arabic (Windows-1256)", "windows-1256"],
  ["Baltic (Windows-1257)", "windows-1257"],
  ["Vietnamese (Windows-1258)", "windows-1258"],
  ["Thai (Windows-874)", "windows-874"],
  ["Chinese Simplified (GBK)", "GBK"],
  ["Chinese Simplified (GB18030)", "gb18030"],
  ["Chinese Traditional (Big5)", "Big5"],
  ["Japanese (Shift JIS)", "Shift_JIS"],
  ["Japanese (EUC-JP)", "EUC-JP"],
  ["Japanese (ISO-2022-JP)", "ISO-2022-JP"],
  ["Korean (EUC-KR)", "EUC-KR"],
  ["DOS Cyrillic (IBM866)", "IBM866"],
  ["Mac Roman", "macintosh"],
];

const hasDoc = () => !!workspace.active?.state;
const activeDoc = () => (workspace.active?.state ? workspace.active : null);
const editor = (fn: (view: EditorView) => unknown) => () => {
  if (!hasDoc()) return;
  fn(workspace.view);
  workspace.view.focus();
};

async function copy(cut: boolean): Promise<void> {
  if (!hasDoc()) return;
  const { view } = workspace;
  const { state } = view;
  const { text: clip, ranges } = copied(state);
  await backend.writeClipboard(clip);
  if (cut && !state.readOnly && view.state.doc === state.doc) view.dispatch({ changes: ranges, userEvent: "delete.cut", scrollIntoView: true });
  view.focus();
}

async function paste(): Promise<void> {
  if (!hasDoc()) return;
  const { view } = workspace;
  const clip = (await backend.readClipboard()).replace(/\r\n?/g, "\n");
  if (clip && !view.state.readOnly) view.dispatch(pasted(view.state, clip), { userEvent: "input.paste", scrollIntoView: true });
  view.focus();
}

const zoom = (step: number) => settings.set({ fontSize: step ? settings.get("fontSize") + step : schema.fontSize.value });

async function pickLanguage(): Promise<void> {
  const doc = activeDoc();
  if (!doc) return;
  const name = await pick("Select language mode", languageNames().map((n) => ({ label: n, value: n, checked: n === doc.language })));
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
    ENCODINGS.map(([label, name, bom = false]) => ({ label, value: { name, bom }, checked: doc.encoding === name && doc.bom === bom })),
  );
  if (!choice) return;
  if (action === "reopen") {
    if (doc.dirty) {
      const answer = await confirmDialog({
        title: "Discard changes?",
        message: `Reopening ${doc.name} with another encoding discards your unsaved changes.`,
        buttons: [{ id: "cancel", label: "Cancel", primary: true }, { id: "reopen", label: "Reopen", danger: true }],
      });
      if (answer !== "reopen") return;
    }
    await workspace.reload(doc, { encoding: choice.name });
  } else if (doc.path) {
    await workspace.save(doc, { encoding: choice });
  } else {
    doc.encoding = choice.name;
    doc.bom = choice.bom;
    doc.encodingForced = true;
    workspace.events.emit("doc", doc);
  }
}

async function pickEol(): Promise<void> {
  const doc = activeDoc();
  if (!doc || doc.kind !== "file") return;
  const eol = await pick("Select line ending", [
    { label: "LF", description: "Unix, macOS", value: "lf" as const, checked: doc.eol === "lf" },
    { label: "CRLF", description: "Windows", value: "crlf" as const, checked: doc.eol === "crlf" },
    ...(doc.eol === "cr" ? [{ label: "CR", description: "Mac OS 9 and earlier", value: "cr" as const, checked: true }] : []),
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
    [{ id: "auto", label: "Auto (follow system)" }, ...themes].map((t) => ({ label: t.label, value: t.id, checked: t.id === original })),
    (id) => preview(id ?? original),
  );
  if (choice && choice !== original) settings.set({ theme: choice });
  else preview(original);
}

function jumpToBookmark(dir: 1 | -1): void {
  if (!hasDoc()) return;
  if (!gotoBookmark(workspace.view, dir)) toast("This file has no bookmarks. Add one with Toggle Bookmark.");
  workspace.view.focus();
}

function listBookmarks(): void {
  if (!hasDoc()) return;
  const { view } = workspace;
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
      return { label: line.text.trim().slice(0, 160).replace(/\t/g, " ") || "(empty line)", hint: `:${n}`, from: line.from, to: line.from };
    }),
  });
}

function reformatJson(view: EditorView, compact: boolean): void {
  const { state } = view;
  if (state.readOnly) return;
  const { main } = state.selection;
  let from = 0;
  let source = state.doc.toString();
  if (!main.empty) {
    // White space around the selected value separates it from the rest.
    const selected = state.sliceDoc(main.from, main.to);
    source = selected.trim();
    from = main.from + selected.indexOf(source);
  }
  let insert: string;
  try {
    insert = formatJson(source, compact ? null : state.facet(indentUnit));
  } catch (e) {
    toast(`Not valid JSON: ${errorMessage(e)}`, { type: "error" });
    return;
  }
  if (source.endsWith("\n")) insert += "\n";
  if (insert !== source) view.dispatch({ changes: { from, to: from + source.length, insert }, userEvent: "input" });
}

const savedMacro = (): MacroStep[] => readSteps(workspace.uiState.macro);

function toggleRecording(): void {
  if (isRecording()) {
    const steps = stopRecording();
    if (steps.length) {
      workspace.uiState.macro = steps;
      workspace.touchSession();
    }
    toast(steps.length ? `Macro recorded. Play it with ${keyLabel(commandKey(getCommand("macro.play"))) || "Play Macro"}.` : "Nothing was recorded.");
  } else {
    startRecording();
  }
  workspace.reconfigureAll();
  workspace.view.focus();
}

let playing = false;
async function play(times: number | "end"): Promise<void> {
  if (playing || !hasDoc()) return;
  playing = true;
  const { view } = workspace;
  try {
    const result = await playMacro(
      { view, prepare: macroState, runCommand, withStage: (stage, fn) => workspace.withStage(stage, fn), progress: (onCancel) => progressDialog("Playing the macro…", onCancel) },
      savedMacro(),
      times,
    );
    if (result.stopped === "conflict") toast("The text changed while the macro was playing, so nothing was applied.", { type: "warning" });
    else if (result.stopped === "limit") toast(`The macro was stopped after ${result.runs.toLocaleString()} runs, the most that are played at once.`, { type: "warning" });
  } finally {
    playing = false;
    view.focus();
  }
}

function playMany(): void {
  openQuickPick({
    placeholder: "How many times? Type a number",
    provide(query) {
      const count = /^\d{1,6}$/.test(query.trim()) ? Math.min(Number(query), 100_000) : 0;
      if (count) return [{ label: `Play ${count.toLocaleString()} time${count === 1 ? "" : "s"}`, data: count }];
      return query.trim() ? [] : [{ label: "Play until the end of the file", data: "end" }];
    },
    emptyText: () => "Type a whole number",
    onAccept(item) {
      if (item) void play(item.data as number | "end");
    },
  });
}

async function about(): Promise<void> {
  const info = await backend.appInfo();
  const ans = await confirmDialog({
    title: "TextLite",
    message: `Version ${info.version} (${info.os} ${info.arch})`,
    detail: "A light-weight, fast, cross-platform text editor. Built with Tauri and CodeMirror.",
    buttons: [{ id: "ok", label: "OK", primary: true }, { id: "notices", label: "Third-Party Notices" }],
    cancelId: "ok",
  });
  if (ans !== "notices") return;
  const { ICONS_LICENSE } = await import("../ui/fileIcons.data");
  await confirmDialog({
    title: "Third-Party Notices",
    message: "The file-type icons are from Material Icon Theme.",
    detail: ICONS_LICENSE,
    buttons: [{ id: "ok", label: "OK", primary: true }],
    cancelId: "ok",
  });
}

/** Commands reach for the window only when they run, so they can be registered before it is built. */
export function registerAppCommands(layout: () => Layout): void {
  commandEvents.on("run", (command) => command.macro && recordCommand(command.id));
  commandEvents.on("failed", ({ command, error }) => toast(`${command.title} failed: ${errorMessage(error)}`, { type: "error" }));

  const toggle = (id: string, title: string, key: FlagKey, shortcut?: string): Command => ({
    id, title, category: "View", key: shortcut, run: () => settings.toggle(key), checked: () => settings.get(key),
  });
  const ed = (id: string, title: string, category: string, fn: (v: EditorView) => unknown, extra?: Partial<Command>): Command => ({
    id, title, category, enabled: hasDoc, macro: true, run: editor(fn), ...extra,
  });

  registerCommands([
    // File
    { id: "file.new", title: "New File", category: "File", key: "Mod+N", run: () => workspace.newFile() },
    { id: "file.open", title: "Open File…", category: "File", key: "Mod+O", run: () => workspace.openFileDialog() },
    { id: "file.openFolder", title: "Open Folder…", category: "File", key: "Mod+Shift+O", run: () => workspace.openFolderDialog() },
    { id: "file.openRecent", title: "Open Recent…", category: "File", run: openRecent },
    { id: "file.save", title: "Save", category: "File", key: "Mod+S", enabled: hasDoc, run: () => workspace.save(workspace.active!) },
    { id: "file.saveAs", title: "Save As…", category: "File", key: "Mod+Shift+S", enabled: () => hasDoc() && workspace.active!.kind === "file", run: () => workspace.save(workspace.active!, { saveAs: true }) },
    { id: "file.saveAll", title: "Save All", category: "File", enabled: () => workspace.docs.some((d) => d.dirty), run: () => workspace.saveAll() },
    { id: "file.revert", title: "Revert File", category: "File", enabled: () => !!activeDoc()?.path, run: () => workspace.reload(workspace.active!) },
    { id: "file.encoding", title: "Change Encoding…", category: "File", enabled: () => activeDoc()?.kind === "file", run: pickEncoding },
    { id: "file.eol", title: "Change Line Endings…", category: "File", enabled: () => activeDoc()?.kind === "file", run: pickEol },
    { id: "file.close", title: "Close Tab", category: "File", key: "Mod+W", enabled: () => !!workspace.active, run: () => workspace.close(workspace.active!) },
    { id: "file.closeAll", title: "Close All Tabs", category: "File", key: "Mod+Shift+W", enabled: () => workspace.docs.length > 0, run: () => workspace.closeMany([...workspace.docs]) },
    { id: "file.reopenClosed", title: "Reopen Closed Tab", category: "File", key: "Mod+Shift+T", run: () => workspace.reopenClosed() },
    { id: "file.closeFolder", title: "Close Folder", category: "File", enabled: () => !!workspace.folder, run: () => workspace.setFolder(null) },
    { id: "file.copyPath", title: "Copy Path of Active File", category: "File", enabled: () => !!workspace.active?.path, run: () => backend.writeClipboard(workspace.active!.path!) },
    { id: "file.reveal", title: "Reveal Active File in File Manager", category: "File", enabled: () => !!workspace.active?.path && backend.native, run: () => backend.reveal(workspace.active!.path!) },
    { id: "app.quit", title: "Exit", category: "File", keyHint: isWindows ? "Alt+F4" : undefined, key: isWindows ? undefined : "Mod+Q", run: () => backend.closeWindow() },

    // Edit
    ed("edit.undo", "Undo", "Edit", workspace.undo, { keyHint: "Mod+Z" }),
    ed("edit.redo", "Redo", "Edit", workspace.redo, { keyHint: isMac ? "Mod+Shift+Z" : "Mod+Y" }),
    { id: "edit.cut", title: "Cut", category: "Edit", keyHint: "Mod+X", macro: true, enabled: hasDoc, run: () => copy(true) },
    { id: "edit.copy", title: "Copy", category: "Edit", keyHint: "Mod+C", macro: true, enabled: hasDoc, run: () => copy(false) },
    { id: "edit.paste", title: "Paste", category: "Edit", keyHint: "Mod+V", macro: true, enabled: hasDoc, run: paste },
    ed("edit.toggleComment", "Toggle Line Comment", "Edit", toggleComment, { keyHint: "Mod+/" }),
    ed("edit.toggleBlockComment", "Toggle Block Comment", "Edit", toggleBlockComment, { keyHint: "Alt+Shift+A" }),
    ed("edit.indent", "Indent Lines", "Edit", indentMore, { keyHint: "Mod+]" }),
    ed("edit.outdent", "Outdent Lines", "Edit", indentLess, { keyHint: "Mod+[" }),
    ed("edit.duplicateLine", "Duplicate Line", "Edit", copyLineDown, { key: "Mod+Shift+D", when: "editor" }),
    ed("edit.deleteLine", "Delete Line", "Edit", deleteLine, { keyHint: "Mod+Shift+K" }),
    ed("edit.moveLineUp", "Move Line Up", "Edit", moveLineUp, { keyHint: "Alt+ArrowUp" }),
    ed("edit.moveLineDown", "Move Line Down", "Edit", moveLineDown, { keyHint: "Alt+ArrowDown" }),
    ed("edit.joinLines", "Join Lines", "Edit", text.joinLines, { key: "Mod+J", when: "editor" }),
    ed("edit.sortLines", "Sort Lines Ascending", "Edit", text.sortLinesAscending, { key: "F9", when: "editor" }),
    ed("edit.sortLinesDesc", "Sort Lines Descending", "Edit", text.sortLinesDescending),
    ed("edit.sortLinesNatural", "Sort Lines Naturally (Ignore Case, Numeric)", "Edit", text.sortLinesNatural),
    ed("edit.uniqueLines", "Remove Duplicate Lines", "Edit", text.removeDuplicateLines),
    ed("edit.reverseLines", "Reverse Lines", "Edit", text.reverseLines),
    ed("edit.removeEmptyLines", "Remove Empty Lines", "Edit", text.removeEmptyLines),
    ed("edit.upperCase", "Transform to Uppercase", "Edit", text.toUpperCase),
    ed("edit.lowerCase", "Transform to Lowercase", "Edit", text.toLowerCase),
    ed("edit.titleCase", "Transform to Title Case", "Edit", text.toTitleCase),
    ed("edit.trimWhitespace", "Trim Trailing Whitespace", "Edit", text.trimTrailingWhitespace),
    ed("edit.formatJson", "Format JSON", "Edit", (v) => reformatJson(v, false)),
    ed("edit.minifyJson", "Minify JSON", "Edit", (v) => reformatJson(v, true)),

    // Selection
    ed("selection.all", "Select All", "Selection", selectAll, { keyHint: "Mod+A" }),
    ed("selection.line", "Select Line", "Selection", selectLine, { key: "Mod+L", when: "editor" }),
    ed("selection.expand", "Expand Selection to Enclosing Syntax", "Selection", selectParentSyntax, { keyHint: "Mod+I" }),
    ed("selection.nextOccurrence", "Add Next Occurrence", "Selection", selectNextOccurrence, { key: "Mod+D", when: "editor" }),
    ed("selection.allOccurrences", "Select All Occurrences", "Selection", selectSelectionMatches, { key: "Mod+Shift+L", when: "editor" }),
    ed("selection.cursorAbove", "Add Cursor Above", "Selection", addCursorAbove, { key: "Mod+Alt+ArrowUp", when: "editor" }),
    ed("selection.cursorBelow", "Add Cursor Below", "Selection", addCursorBelow, { key: "Mod+Alt+ArrowDown", when: "editor" }),

    // Find
    { id: "find.find", title: "Find…", category: "Find", key: "Mod+F", enabled: hasDoc, run: () => openFind(workspace.view, false) },
    { id: "find.replace", title: "Replace…", category: "Find", key: isMac ? "Mod+Alt+F" : "Mod+H", enabled: hasDoc, run: () => openFind(workspace.view, true) },
    { id: "find.next", title: "Find Next", category: "Find", key: "F3", macro: true, enabled: hasDoc, run: () => findNext(workspace.view) },
    { id: "find.previous", title: "Find Previous", category: "Find", key: "Shift+F3", macro: true, enabled: hasDoc, run: () => findPrevious(workspace.view) },
    { id: "find.listMatches", title: "List All Matches in File", category: "Find", enabled: hasDoc, run: () => listMatches(workspace.view) },
    {
      id: "find.inFiles",
      title: "Find in Files…",
      category: "Find",
      key: "Mod+Shift+F",
      run: () => {
        const st = hasDoc() ? workspace.view.state : null;
        const sel = st?.selection.main;
        const seed = st && sel && !sel.empty ? st.sliceDoc(sel.from, sel.to) : "";
        layout().focusSearch(seed && !seed.includes("\n") && seed.length < 200 ? seed : undefined);
      },
    },

    // Macros
    { id: "macro.toggle", title: "Start or Stop Recording", category: "Macro", key: "Mod+Shift+R", enabled: hasDoc, checked: isRecording, run: toggleRecording },
    { id: "macro.play", title: "Play Macro", category: "Macro", key: "Mod+Shift+M", enabled: () => hasDoc() && !isRecording() && savedMacro().length > 0, run: () => play(1) },
    { id: "macro.playMany", title: "Play Macro Multiple Times…", category: "Macro", enabled: () => hasDoc() && !isRecording() && savedMacro().length > 0, run: playMany },

    // View & Editor
    { id: "view.splitRight", title: "Split Editor Side by Side", category: "View", key: "Mod+\\", enabled: hasDoc, checked: () => workspace.panes.length > 1 && workspace.splitDirection === "row", run: () => workspace.toggleSplit("row") },
    { id: "view.splitDown", title: "Split Editor Top and Bottom", category: "View", enabled: hasDoc, checked: () => workspace.panes.length > 1 && workspace.splitDirection === "column", run: () => workspace.toggleSplit("column") },
    { id: "view.otherPane", title: "Focus Other Pane", category: "View", key: "F6", enabled: () => workspace.panes.length > 1, run: () => workspace.focusOtherPane() },
    { id: "view.showBeside", title: "Show Tab in Other Pane", category: "View", enabled: hasDoc, run: () => workspace.openBeside(workspace.active!) },
    { id: "view.markdownPreview", title: "Toggle Markdown Preview", category: "View", key: "Mod+Shift+V", enabled: () => layout().preview.available(), checked: () => layout().preview.isOpen(), run: () => layout().preview.toggle() },
    { id: "view.palette", title: "Command Palette…", category: "View", key: "Mod+Shift+P", altKeys: ["F1"], hidden: true, run: () => openPalette(">") },
    { id: "view.explorer", title: "Show Explorer", category: "View", key: "Mod+Shift+E", run: () => layout().showSidebar("explorer") },
    toggle("view.sidebar", "Toggle Sidebar", "showSidebar", "Mod+B"),
    toggle("view.statusBar", "Toggle Status Bar", "showStatusBar"),
    toggle("view.menuBar", "Toggle Menu Bar", "showMenuBar"),
    toggle("view.minimap", "Toggle Minimap", "minimap"),
    toggle("view.fileIcons", "Toggle File Icons", "fileIcons"),
    toggle("view.wordWrap", "Toggle Word Wrap", "wordWrap", "Alt+Z"),
    toggle("view.lineNumbers", "Toggle Line Numbers", "lineNumbers"),
    toggle("view.indentGuides", "Toggle Indent Guides", "indentGuides"),
    toggle("view.whitespace", "Toggle Render Whitespace", "renderWhitespace"),
    { id: "view.zoomIn", title: "Zoom In", category: "View", key: "Mod+=", altKeys: ["Mod+Shift+="], run: () => zoom(1) },
    { id: "view.zoomOut", title: "Zoom Out", category: "View", key: "Mod+-", run: () => zoom(-1) },
    { id: "view.zoomReset", title: "Reset Zoom", category: "View", key: "Mod+0", run: () => zoom(0) },
    { id: "view.theme", title: "Color Theme…", category: "View", run: pickTheme },
    { id: "view.fullscreen", title: "Toggle Full Screen", category: "View", key: "F11", run: () => backend.toggleFullscreen() },
    ed("view.foldAll", "Fold All", "View", foldAll),
    ed("view.unfoldAll", "Unfold All", "View", unfoldAll),
    { id: "editor.language", title: "Change Language Mode…", category: "Editor", enabled: hasDoc, run: pickLanguage },
    { id: "editor.indentation", title: "Change Indentation…", category: "Editor", enabled: hasDoc, run: pickIndentation },

    // Go & Bookmarks
    { id: "go.file", title: "Go to File…", category: "Go", key: "Mod+P", hidden: true, run: () => openPalette("") },
    { id: "go.line", title: "Go to Line…", category: "Go", key: "Mod+G", enabled: hasDoc, hidden: true, run: () => openPalette(":") },
    { id: "go.symbol", title: "Go to Symbol…", category: "Go", key: "Mod+R", enabled: hasDoc, run: () => openPalette("@") },
    { id: "go.back", title: "Back", category: "Go", key: isMac ? "Ctrl+-" : "Alt+ArrowLeft", enabled: () => workspace.canTravel(-1), run: () => workspace.travel(-1) },
    { id: "go.forward", title: "Forward", category: "Go", key: isMac ? "Ctrl+Shift+-" : "Alt+ArrowRight", enabled: () => workspace.canTravel(1), run: () => workspace.travel(1) },
    ed("bookmarks.toggle", "Toggle Bookmark", "Bookmarks", toggleBookmark, { key: "Mod+F2", when: "editor" }),
    { id: "bookmarks.next", title: "Next Bookmark", category: "Bookmarks", key: "F2", when: "editor", macro: true, enabled: hasDoc, run: () => jumpToBookmark(1) },
    { id: "bookmarks.previous", title: "Previous Bookmark", category: "Bookmarks", key: "Shift+F2", when: "editor", macro: true, enabled: hasDoc, run: () => jumpToBookmark(-1) },
    { id: "bookmarks.list", title: "List Bookmarks…", category: "Bookmarks", enabled: hasDoc, run: listBookmarks },
    ed("bookmarks.clear", "Clear Bookmarks", "Bookmarks", clearBookmarks),
    ed("go.bracket", "Go to Matching Bracket", "Go", cursorMatchingBracket, { keyHint: "Mod+Shift+\\" }),
    { id: "go.nextTab", title: "Next Tab", category: "Go", key: "Mod+Tab", altKeys: ["Mod+PageDown"], run: () => workspace.activateOffset(1) },
    { id: "go.previousTab", title: "Previous Tab", category: "Go", key: "Mod+Shift+Tab", altKeys: ["Mod+PageUp"], run: () => workspace.activateOffset(-1) },
    ...Array.from({ length: 9 }, (_, i): Command => ({
      id: `go.tab${i + 1}`, title: `Go to Tab ${i + 1}`, key: `Alt+${i + 1}`, hidden: true,
      run: () => { const doc = workspace.docs[i]; if (doc) void workspace.activate(doc); },
    })),

    // Preferences & Help
    { id: "prefs.settings", title: "Settings…", category: "Preferences", key: "Mod+,", run: openSettingsDialog },
    { id: "prefs.settingsFile", title: "Edit Settings as JSON", category: "Preferences", run: () => workspace.openSettings() },
    { id: "prefs.resetSettings", title: "Reset All Settings…", category: "Preferences", run: resetSettings },
    { id: "prefs.keybindings", title: "Keyboard Shortcuts…", category: "Preferences", run: () => openKeybindings() },
    { id: "help.checkUpdates", title: "Check for Updates…", category: "Help", run: () => checkForUpdates(true) },
    { id: "help.about", title: "About TextLite", category: "Help", run: about },
  ]);

  workspace.onContextMenu = (event) => {
    event.preventDefault();
    openMenu(
      [
        "edit.cut", "edit.copy", "edit.paste", "-",
        "selection.all", "selection.nextOccurrence", "-",
        "edit.toggleComment", "bookmarks.toggle", "find.inFiles", "-",
        { command: "file.copyPath", label: "Copy File Path" },
        { command: "file.reveal", label: "Reveal in File Manager" }, "-",
        "view.palette",
      ],
      { x: event.clientX, y: event.clientY },
    );
  };
}

export const menuDefinitions: MenuDefinition[] = [
  { label: "File", entries: ["file.new", "file.open", "file.openFolder", "file.openRecent", "-", "file.save", "file.saveAs", "file.saveAll", "file.revert", "-", "file.close", "file.closeAll", "file.reopenClosed", "file.closeFolder", "-", "prefs.settings", "prefs.keybindings", "-", "app.quit"] },
  { label: "Edit", entries: ["edit.undo", "edit.redo", "-", "edit.cut", "edit.copy", "edit.paste", "-", "find.find", "find.replace", "find.next", "find.previous", "find.listMatches", "find.inFiles", "-", "edit.toggleComment", "edit.toggleBlockComment", "-", "edit.duplicateLine", "edit.deleteLine", "edit.moveLineUp", "edit.moveLineDown", "edit.joinLines"] },
  { label: "Selection", entries: ["selection.all", "selection.line", "selection.expand", "-", "selection.nextOccurrence", "selection.allOccurrences", "-", "selection.cursorAbove", "selection.cursorBelow"] },
  { label: "View", entries: [{ command: "view.splitRight", label: "Split Side by Side" }, { command: "view.splitDown", label: "Split Top and Bottom" }, { command: "view.markdownPreview", label: "Markdown Preview" }, "-", { command: "view.sidebar", label: "Sidebar" }, { command: "view.minimap", label: "Minimap" }, { command: "view.wordWrap", label: "Word Wrap" }, { command: "view.whitespace", label: "Whitespace" }, "-", "view.zoomIn", "view.zoomOut", "view.zoomReset", "-", "view.theme", { command: "view.fullscreen", label: "Full Screen" }] },
  { label: "Go", entries: ["go.back", "go.forward", "-", "go.file", "go.symbol", "go.line", "go.bracket", "-", "bookmarks.toggle", "bookmarks.next", "bookmarks.previous", "bookmarks.list", "bookmarks.clear", "-", "go.nextTab", "go.previousTab"] },
  { label: "Tools", entries: [{ command: "macro.toggle", label: "Record Macro" }, "macro.play", "macro.playMany", "-", "edit.formatJson", "edit.minifyJson", "-", "edit.sortLines", "edit.sortLinesNatural", "edit.reverseLines", "edit.uniqueLines", "edit.removeEmptyLines", "edit.trimWhitespace", "-", "edit.upperCase", "edit.lowerCase", "edit.titleCase"] },
  { label: "Help", entries: [{ command: "view.palette", label: "All Commands…" }, "-", "help.checkUpdates", "help.about"] },
];
