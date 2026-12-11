// Workspace: owns open documents, the shared EditorView, project folder,
// hot-exit backups, session persistence, and the indexed project file list.

import { EditorSelection, Text, type EditorState, type StateEffect, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { bookmarkLines, bookmarksChanged, withBookmarks } from "../editor/bookmarks";
import { cmp, createState, detectIndent, initEditor, settingsEffects, type DocConfig } from "../editor/extensions";
import { detectLanguage, findLanguage, PLAIN } from "../editor/languages";
import { trimTrailingWhitespaceChanges } from "../editor/textCommands";
import { currentTheme } from "../themes";
import { confirmDialog, toast } from "../ui/dialogs";
import { backend, type Eol, type OpenedFile } from "./backend";
import { settings } from "./settings";
import {
  basename,
  buildFileIndex,
  clamp,
  debounce,
  Emitter,
  errorMessage,
  isWindows,
  joinPath,
  normPath,
  replacePathPrefix,
  samePath,
  type FileIndex,
} from "./util";

const LARGE_CHARS = 4_000_000;
const SESSION_KEY = "session.json";
const LINE_BREAK = /\r\n?|\n/;
const MAX_RECENT = 20;
const backupKey = (id: string) => `backup-${id}`;
const toText = (s: string) => Text.of(s.split(LINE_BREAK));

export interface Doc {
  id: string;
  kind: "file" | "settings";
  path: string | null;
  name: string;
  state: EditorState | null;
  saved: Text | null;
  dirty: boolean;
  metaDirty: boolean;
  encoding: string;
  bom: boolean;
  encodingForced: boolean;
  eol: Eol;
  mtime: number;
  conflictMtime: number;
  readonly: boolean;
  language: string;
  languageLocked: boolean;
  indentSize: number;
  insertSpaces: boolean;
  indentLocked: boolean;
  large: boolean;
  scroll: StateEffect<unknown> | null;
  missing: boolean;
  unsavedNew: boolean;
  saving: boolean;
  restore: { cursor: number; hasBackup: boolean; bookmarks?: number[] } | null;
  loading?: Promise<boolean> | null;
  backupTimer?: ReturnType<typeof setTimeout>;
  autoSaveTimer?: ReturnType<typeof setTimeout>;
}

export interface RevealTarget {
  line: number;
  col?: number;
  len?: number;
}

interface SaveOptions {
  saveAs?: boolean;
  auto?: boolean;
  encoding?: { name: string; bom: boolean };
}

export interface OpenOptions extends Partial<RevealTarget> {
  encoding?: string;
}

interface SessionTab {
  id: string;
  path: string | null;
  name: string;
  dirty: boolean;
  cursor: number;
  encoding: string;
  bom: boolean;
  encodingForced: boolean;
  eol: Eol;
  metaDirty?: boolean;
  language: string | null;
  bookmarks?: number[];
}

type WorkspaceEvents = {
  tabs: undefined;
  active: Doc | null;
  doc: Doc;
  cursor: undefined;
  folder: string | null;
  folderOpened: string;
  index: undefined;
  restored: undefined;
};

class Workspace {
  readonly events = new Emitter<WorkspaceEvents>();
  docs: Doc[] = [];
  active: Doc | null = null;
  folder: string | null = null;
  recentFiles: string[] = [];
  recentFolders: string[] = [];
  view!: EditorView;
  uiState: Record<string, unknown> = {};
  onContextMenu: ((event: MouseEvent, view: EditorView) => void) | null = null;

  private shown: Doc | null = null;
  private closed: string[] = [];
  private emptyState!: EditorState;
  private idCounter = 0;
  private checkingDisk = false;
  private index: FileIndex | null = null;
  private indexing: Promise<void> | null = null;

  readonly touchSession = debounce(() => void this.persistSession().catch(console.error), 400);

  init(parent: HTMLElement): void {
    initEditor({
      onUpdate: (u) => this.onUpdate(u),
      onContextMenu: (e, v) => this.onContextMenu?.(e, v),
    });
    this.emptyState = createState("", settings.value, { indentSize: 4, insertSpaces: true, large: true, readOnly: true }, currentTheme().dark);
    this.view = new EditorView({ parent, state: this.emptyState });
  }

  private onUpdate(update: ViewUpdate): void {
    const doc = this.shown;
    if (!doc) return;
    doc.state = update.state;
    if (update.docChanged) {
      this.refreshDirty(doc);
      this.scheduleBackup(doc);
      this.scheduleAutoSave(doc);
    }
    if (update.docChanged || update.selectionSet) this.events.emit("cursor", undefined);
    if (bookmarksChanged(update.startState, update.state)) this.touchSession();
  }

  private refreshDirty(doc: Doc): void {
    const dirty = doc.metaDirty || !doc.state!.doc.eq(doc.saved!);
    if (dirty !== doc.dirty) {
      doc.dirty = dirty;
      this.events.emit("doc", doc);
      this.events.emit("tabs", undefined);
      this.touchSession();
    }
  }

  private defaultEol(): Eol {
    const setting = settings.get("defaultEol");
    return setting === "auto" ? (isWindows ? "crlf" : "lf") : setting;
  }

  private makeDoc(init: Partial<Doc> & { name: string }): Doc {
    return {
      id: `${Date.now().toString(36)}-${(this.idCounter++).toString(36)}`,
      kind: "file",
      path: null,
      state: null,
      saved: null,
      dirty: false,
      metaDirty: false,
      encoding: "UTF-8",
      bom: false,
      encodingForced: false,
      eol: this.defaultEol(),
      mtime: 0,
      conflictMtime: 0,
      readonly: false,
      language: PLAIN,
      languageLocked: false,
      indentSize: settings.get("tabSize"),
      insertSpaces: settings.get("insertSpaces"),
      indentLocked: false,
      large: false,
      scroll: null,
      missing: false,
      unsavedNew: false,
      saving: false,
      restore: null,
      ...init,
    };
  }

  private config = (doc: Doc): DocConfig => ({
    indentSize: doc.indentSize,
    insertSpaces: doc.insertSpaces,
    large: doc.large,
    readOnly: false,
  });

  private applyAutoIndent(doc: Doc, sample: string): void {
    if (doc.indentLocked) return;
    doc.indentSize = settings.get("tabSize");
    doc.insertSpaces = settings.get("insertSpaces");
    const guess = settings.get("detectIndentation") && !doc.large ? detectIndent(sample) : null;
    if (guess) {
      doc.indentSize = guess.size;
      doc.insertSpaces = guess.spaces;
    }
  }

  private setContent(doc: Doc, text: string): void {
    doc.large = text.length > LARGE_CHARS;
    this.applyAutoIndent(doc, text);
    const marks = doc.state ? bookmarkLines(doc.state) : [];
    doc.state = createState(text, settings.value, this.config(doc), currentTheme().dark);
    if (marks.length) doc.state = doc.state.update({ effects: withBookmarks(marks) }).state;
    doc.saved = doc.state.doc;
    doc.dirty = false;
    doc.metaDirty = false;
    void this.resolveLanguage(doc);
  }

  private applyFileMeta(doc: Doc, file: OpenedFile): void {
    doc.encoding = file.encoding;
    doc.bom = file.bom;
    if (file.eol) doc.eol = file.eol;
    doc.mtime = file.mtime;
    doc.readonly = file.readonly;
    doc.missing = false;
    doc.unsavedNew = false;
  }

  applyTransaction(doc: Doc, spec: TransactionSpec): void {
    if (!doc.state) return;
    if (doc === this.shown) {
      this.view.dispatch(spec);
    } else {
      doc.state = doc.state.update(spec).state;
      if (spec.changes) this.refreshDirty(doc);
    }
  }

  private async resolveLanguage(doc: Doc): Promise<void> {
    const firstLine = doc.state ? doc.state.doc.line(1).text.slice(0, 200) : "";
    const description = doc.large
      ? null
      : doc.languageLocked
        ? findLanguage(doc.language)
        : detectLanguage(doc.name, firstLine);
    doc.language = description?.name ?? PLAIN;
    this.events.emit("doc", doc);
    if (!description) {
      this.applyTransaction(doc, { effects: cmp.language.reconfigure([]) });
      return;
    }
    try {
      const support = await description.load();
      if (doc.language === description.name && doc.state) {
        this.applyTransaction(doc, { effects: cmp.language.reconfigure(support) });
      }
    } catch (e) {
      console.warn(`Could not load ${description.name} support`, e);
    }
  }

  setLanguage(doc: Doc, name: string): void {
    doc.language = name;
    doc.languageLocked = true;
    void this.resolveLanguage(doc);
    this.touchSession();
  }

  setIndent(doc: Doc, size: number, insertSpaces: boolean): void {
    doc.indentSize = size;
    doc.insertSpaces = insertSpaces;
    doc.indentLocked = true;
    this.applyTransaction(doc, { effects: settingsEffects(settings.value, this.config(doc), currentTheme().dark) });
    this.events.emit("doc", doc);
  }

  reconfigureAll(indentChanged = false): void {
    const dark = currentTheme().dark;
    for (const doc of this.docs) {
      if (!doc.state) continue;
      if (indentChanged) this.applyAutoIndent(doc, doc.state.sliceDoc(0, 65536));
      this.applyTransaction(doc, { effects: settingsEffects(settings.value, this.config(doc), dark) });
    }
    if (!this.shown) {
      this.view.dispatch({
        effects: settingsEffects(settings.value, { indentSize: 4, insertSpaces: true, large: true, readOnly: true }, dark),
      });
    }
    this.view.requestMeasure();
    this.events.emit("cursor", undefined);
  }

  // ---- opening --------------------------------------------------------------

  newFile(text = ""): Doc {
    const used = new Set(this.docs.filter((d) => !d.path).map((d) => d.name));
    let n = 1;
    while (used.has(`Untitled-${n}`)) n++;
    const doc = this.makeDoc({ name: `Untitled-${n}` });
    this.setContent(doc, text);
    if (text) {
      doc.saved = Text.empty;
      doc.dirty = true;
      this.scheduleBackup(doc);
    }
    this.insert(doc);
    void this.activate(doc);
    return doc;
  }

  private insert(doc: Doc): void {
    const current = this.active;
    const index = current ? this.docs.indexOf(current) : -1;
    const pristine =
      current &&
      !current.path &&
      !current.dirty &&
      current.kind === "file" &&
      current.state?.doc.length === 0 &&
      bookmarkLines(current.state).length === 0;
    if (pristine && doc.path) {
      this.docs.splice(index, 1, doc);
      if (this.shown === current) this.shown = null;
      this.active = null;
    } else {
      this.docs.splice(index < 0 ? this.docs.length : index + 1, 0, doc);
    }
    this.events.emit("tabs", undefined);
  }

  async openPath(path: string, options: OpenOptions = {}): Promise<Doc | null> {
    const find = () => this.docs.find((d) => samePath(d.path, path));
    let doc = find();
    if (!doc) {
      let file: OpenedFile;
      try {
        file = await backend.readFile(path, options.encoding);
      } catch (e) {
        toast(`Could not open ${basename(path)}: ${errorMessage(e)}`, { type: "error" });
        return null;
      }
      if (file.binary) {
        const answer = await confirmDialog({
          title: "Open binary file?",
          message: `${basename(path)} does not look like a text file.`,
          detail: "Opening it as text will show garbled content, and saving it may corrupt the file.",
          buttons: [
            { id: "cancel", label: "Cancel", primary: true },
            { id: "open", label: "Open Anyway" },
          ],
        });
        if (answer !== "open") return null;
      }
      doc = find();
      if (!doc) {
        doc = this.makeDoc({ path, name: basename(path), encodingForced: !!options.encoding });
        this.applyFileMeta(doc, file);
        this.setContent(doc, file.text);
        this.insert(doc);
        this.addRecent(this.recentFiles, path);
        if (file.lossy) {
          toast(
            `${doc.name} contains bytes that are not valid ${file.encoding}; they are shown as \uFFFD. Try “Reopen with Encoding” if the text looks wrong.`,
            { type: "warning", timeout: 9000 },
          );
        }
      }
    }
    await this.activate(doc);
    if (options.line != null) this.reveal(doc, { line: options.line, col: options.col, len: options.len });
    return doc;
  }

  async openPaths(paths: string[]): Promise<void> {
    for (const path of paths) {
      const info = await backend.pathInfo(path).catch(() => null);
      if (info?.isDir) await this.setFolder(path);
      else if (info?.exists) await this.openPath(path);
      else {
        const doc = this.makeDoc({ path, name: basename(path), unsavedNew: true });
        this.setContent(doc, "");
        this.insert(doc);
        await this.activate(doc);
      }
    }
  }

  async openFileDialog(): Promise<void> {
    for (const p of await backend.pickFiles()) await this.openPath(p);
  }

  async openFolderDialog(): Promise<void> {
    const folder = await backend.pickFolder();
    if (folder) await this.setFolder(folder);
  }

  async setFolder(folder: string | null): Promise<void> {
    if (samePath(folder, this.folder)) return;
    this.folder = folder;
    this.index = null;
    if (folder) {
      this.addRecent(this.recentFolders, folder);
      void this.refreshFileIndex();
    }
    this.events.emit("folder", folder);
    if (folder) this.events.emit("folderOpened", folder);
    this.touchSession();
  }

  private addRecent(list: string[], path: string): void {
    const key = normPath(path);
    const existing = list.findIndex((p) => normPath(p) === key);
    if (existing >= 0) list.splice(existing, 1);
    list.unshift(path);
    list.length = Math.min(list.length, MAX_RECENT);
    this.touchSession();
  }

  // ---- activation -----------------------------------------------------------

  async activate(doc: Doc, focus = true): Promise<void> {
    if (!this.docs.includes(doc)) return;
    if (this.active === doc && this.shown === doc) {
      if (focus) this.view.focus();
      return;
    }
    this.active = doc;
    this.events.emit("active", doc);
    if (!(await this.ensureLoaded(doc))) {
      toast(`${doc.name} was not restored: the file no longer exists.`, { type: "warning" });
      await this.close(doc, { force: true });
      return;
    }
    if (this.active !== doc) return;
    if (this.shown?.state) {
      this.shown.state = this.view.state;
      this.shown.scroll = this.view.scrollSnapshot();
    }
    this.shown = doc;
    this.view.setState(doc.state!);
    if (doc.scroll) {
      this.view.dispatch({ effects: doc.scroll });
    } else {
      this.view.scrollDOM.scrollTop = 0;
      this.view.scrollDOM.scrollLeft = 0;
      const head = doc.state!.selection.main.head;
      if (head > 0) this.view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "center" }) });
    }
    if (focus) this.view.focus();
    this.events.emit("active", doc);
    this.events.emit("cursor", undefined);
    this.touchSession();
  }

  private ensureLoaded(doc: Doc): Promise<boolean> {
    if (doc.state) return Promise.resolve(true);
    doc.loading ??= this.load(doc).finally(() => (doc.loading = null));
    return doc.loading;
  }

  private async load(doc: Doc): Promise<boolean> {
    const restore = doc.restore ?? { cursor: 0, hasBackup: false };
    const { eol, metaDirty } = doc;
    const backup = restore.hasBackup ? await backend.loadState(backupKey(doc.id)).catch(() => null) : null;
    let file: OpenedFile | null = null;
    if (doc.path) {
      file = await backend.readFile(doc.path, doc.encodingForced ? doc.encoding : undefined).catch(() => null);
      if (!file && backup == null) return false;
    }
    if (file) this.applyFileMeta(doc, file);
    this.setContent(doc, backup ?? file?.text ?? "");
    if (backup != null) {
      doc.eol = eol;
      doc.saved = file ? toText(file.text) : Text.empty;
      doc.missing = !!doc.path && !file;
      doc.dirty = doc.missing || !doc.state!.doc.eq(doc.saved);
    }
    if (metaDirty) {
      doc.eol = eol;
      doc.metaDirty = true;
      doc.dirty = true;
    }
    doc.state = doc.state!.update({
      selection: EditorSelection.cursor(clamp(restore.cursor, 0, doc.state!.doc.length)),
      effects: withBookmarks(restore.bookmarks ?? []),
    }).state;
    doc.restore = null;
    this.events.emit("tabs", undefined);
    return true;
  }

  reveal(doc: Doc, target: RevealTarget): void {
    if (doc !== this.shown) return;
    const text = this.view.state.doc;
    const line = text.line(clamp(target.line, 1, text.lines));
    const from = Math.min(line.from + (target.col ?? 0), line.to);
    const to = Math.min(from + (target.len ?? 0), line.to);
    this.view.dispatch({
      selection: EditorSelection.single(from, to),
      effects: EditorView.scrollIntoView(from, { y: "center" }),
      userEvent: "select",
    });
    this.view.focus();
  }

  activateOffset(delta: number): void {
    if (this.docs.length < 2 || !this.active) return;
    const i = this.docs.indexOf(this.active);
    void this.activate(this.docs[(i + delta + this.docs.length) % this.docs.length]);
  }

  moveDoc(doc: Doc, toIndex: number): void {
    const from = this.docs.indexOf(doc);
    const to = clamp(toIndex, 0, this.docs.length - 1);
    if (from < 0 || from === to) return;
    this.docs.splice(from, 1);
    this.docs.splice(to, 0, doc);
    this.events.emit("tabs", undefined);
    this.touchSession();
  }

  // ---- saving ---------------------------------------------------------------

  async save(doc: Doc, options: SaveOptions = {}): Promise<boolean> {
    if (doc.saving) return false;
    doc.saving = true;
    try {
      return await this.saveNow(doc, options);
    } finally {
      doc.saving = false;
    }
  }

  private async saveNow(doc: Doc, options: SaveOptions): Promise<boolean> {
    if (!(await this.ensureLoaded(doc))) return false;
    if (doc.kind === "settings") return this.saveSettingsDoc(doc);

    let path = doc.path;
    if (!path || options.saveAs) {
      if (options.auto) return false;
      const picked = await backend.pickSavePath(doc.path ?? (this.folder ? joinPath(this.folder, doc.name) : doc.name));
      if (!picked) return false;
      path = picked;
    } else if (doc.mtime && !doc.missing) {
      const [stat] = await backend.statFiles([path]).catch(() => [null]);
      if (stat && stat.mtime !== doc.mtime) {
        if (options.auto) return false;
        const answer = await confirmDialog({
          title: "File changed on disk",
          message: `${doc.name} was modified by another program since you opened it.`,
          detail: "Saving will overwrite those changes.",
          buttons: [
            { id: "cancel", label: "Cancel", primary: true },
            { id: "overwrite", label: "Overwrite", danger: true },
          ],
        });
        if (answer !== "overwrite") return false;
      }
    }

    try {
      if (!options.auto && !doc.large) {
        if (settings.get("trimTrailingWhitespace")) {
          const changes = trimTrailingWhitespaceChanges(doc.state!);
          if (changes.length) this.applyTransaction(doc, { changes });
        }
        if (settings.get("insertFinalNewline")) {
          const t = doc.state!.doc;
          if (t.length > 0 && t.line(t.lines).length > 0) this.applyTransaction(doc, { changes: { from: t.length, insert: "\n" } });
        }
      }
      const state = doc.state!;
      const text = state.doc.sliceString(0, undefined, doc.eol === "crlf" ? "\r\n" : "\n");
      const encoding = options.encoding ?? { name: doc.encoding, bom: doc.bom };
      const stat = await backend.writeFile(path, text, encoding.name, encoding.bom);

      if (!samePath(doc.path, path)) {
        const clash = this.docs.find((d) => d !== doc && samePath(d.path, path));
        if (clash) await this.close(clash, { force: true });
        doc.path = path;
        doc.name = basename(path);
        this.addRecent(this.recentFiles, path);
        if (!doc.languageLocked) void this.resolveLanguage(doc);
      }
      doc.encoding = encoding.name;
      doc.bom = encoding.bom;
      if (options.encoding) doc.encodingForced = true;
      doc.mtime = stat.mtime;
      doc.conflictMtime = 0;
      doc.readonly = stat.readonly;
      doc.missing = false;
      doc.unsavedNew = false;
      doc.saved = state.doc;
      doc.metaDirty = false;
      doc.dirty = !doc.state!.doc.eq(state.doc);
      // Only discard the crash-recovery backup when no edits occurred during async save.
      if (!doc.dirty) {
        clearTimeout(doc.backupTimer);
        void backend.deleteState(backupKey(doc.id)).catch(() => {});
      } else {
        this.scheduleBackup(doc);
      }
      this.events.emit("doc", doc);
      this.events.emit("tabs", undefined);
      this.touchSession();
      return true;
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
      return false;
    }
  }

  async saveAll(): Promise<void> {
    for (const doc of [...this.docs]) {
      if (doc.dirty && (doc.path || doc.kind === "settings")) await this.save(doc);
    }
  }

  setEol(doc: Doc, eol: Eol): void {
    if (doc.eol === eol) return;
    doc.eol = eol;
    doc.metaDirty = true;
    if (doc.state) this.refreshDirty(doc);
    this.events.emit("doc", doc);
  }

  async reload(doc: Doc, options: { encoding?: string; ifClean?: boolean } = {}): Promise<void> {
    if (!doc.path || !doc.state) return;
    let file: OpenedFile;
    try {
      file = await backend.readFile(doc.path, options.encoding ?? (doc.encodingForced ? doc.encoding : undefined));
    } catch (e) {
      toast(`Could not reload ${doc.name}: ${errorMessage(e)}`, { type: "error" });
      return;
    }
    if (!doc.state || !this.docs.includes(doc) || (options.ifClean && doc.dirty)) return;
    if (options.encoding) doc.encodingForced = true;
    this.applyFileMeta(doc, file);
    doc.conflictMtime = 0;
    const state = doc.state;
    const text = toText(file.text);
    const head = state.selection.main.head;
    const oldLine = state.doc.lineAt(head);
    const newLine = text.line(Math.min(oldLine.number, text.lines));
    this.applyTransaction(doc, {
      changes: { from: 0, to: state.doc.length, insert: text },
      selection: EditorSelection.cursor(Math.min(newLine.from + (head - oldLine.from), newLine.to)),
    });
    doc.saved = doc.state!.doc;
    doc.metaDirty = false;
    doc.dirty = false;
    void backend.deleteState(backupKey(doc.id)).catch(() => {});
    this.events.emit("doc", doc);
    this.events.emit("tabs", undefined);
  }

  // ---- closing --------------------------------------------------------------

  async close(doc: Doc, options: { force?: boolean } = {}): Promise<boolean> {
    if (!this.docs.includes(doc)) return true;
    if (!options.force && doc.dirty) {
      await this.activate(doc);
      const answer = await confirmDialog({
        title: "Save changes?",
        message: `Do you want to save the changes you made to ${doc.name}?`,
        detail: "Your changes will be lost if you don't save them.",
        buttons: [
          { id: "save", label: "Save", primary: true },
          { id: "discard", label: "Don't Save" },
          { id: "cancel", label: "Cancel" },
        ],
      });
      if (answer === "cancel") return false;
      if (answer === "save" && !(await this.save(doc))) return false;
    }
    const index = this.docs.indexOf(doc);
    if (index < 0) return true;
    this.docs.splice(index, 1);
    clearTimeout(doc.backupTimer);
    clearTimeout(doc.autoSaveTimer);
    void backend.deleteState(backupKey(doc.id)).catch(() => {});
    if (doc.path && doc.kind === "file") this.closed.push(doc.path);
    if (this.shown === doc) this.shown = null;
    this.events.emit("tabs", undefined);
    if (this.active === doc) {
      const next = this.docs[index] ?? this.docs[index - 1] ?? null;
      if (next) {
        await this.activate(next);
      } else {
        this.active = null;
        this.view.setState(this.emptyState);
        this.events.emit("active", null);
      }
    }
    this.touchSession();
    return true;
  }

  async closeMany(docs: Doc[]): Promise<boolean> {
    for (const doc of docs) if (!(await this.close(doc))) return false;
    return true;
  }

  async reopenClosed(): Promise<void> {
    while (this.closed.length) {
      const p = this.closed.pop()!;
      if (!this.docs.some((d) => samePath(d.path, p)) && (await this.openPath(p))) return;
    }
  }

  // ---- disk watching --------------------------------------------------------

  async checkDisk(): Promise<void> {
    if (this.checkingDisk) return;
    const docs = this.docs.filter((d) => d.path && d.state && d.kind === "file" && !d.unsavedNew && !d.saving);
    if (docs.length === 0) return;
    this.checkingDisk = true;
    try {
      const before = docs.map((d) => d.mtime);
      const stats = await backend.statFiles(docs.map((d) => d.path!));
      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        const stat = stats[i];
        if (!this.docs.includes(doc) || doc.saving || doc.mtime !== before[i]) continue;
        if (!stat) {
          if (!doc.missing) {
            doc.missing = true;
            this.events.emit("tabs", undefined);
            toast(`${doc.name} was deleted or moved on disk. Save to write it again.`, { type: "warning" });
          }
          continue;
        }
        if (doc.missing) {
          doc.missing = false;
          this.events.emit("tabs", undefined);
        }
        if (stat.mtime === doc.mtime) continue;
        if (!doc.dirty) {
          await this.reload(doc, { ifClean: true });
        } else if (stat.mtime !== doc.conflictMtime) {
          const seen = stat.mtime;
          doc.conflictMtime = seen;
          toast(`${doc.name} changed on disk while you have unsaved changes.`, {
            type: "warning",
            actions: [
              { label: "Reload from Disk", run: () => this.reload(doc) },
              { label: "Keep My Changes", run: () => void (doc.mtime = seen) },
            ],
          });
        }
      }
    } catch (e) {
      console.warn("disk check failed", e);
    } finally {
      this.checkingDisk = false;
    }
  }

  pathRenamed(from: string, to: string): void {
    for (const doc of this.docs) {
      if (!doc.path) continue;
      const next = replacePathPrefix(doc.path, from, to);
      if (next === doc.path) continue;
      doc.path = next;
      doc.name = basename(next);
      if (!doc.languageLocked && doc.state) void this.resolveLanguage(doc);
      this.events.emit("doc", doc);
    }
    this.events.emit("tabs", undefined);
    this.touchSession();
  }

  // ---- backups & auto-save --------------------------------------------------

  private scheduleBackup(doc: Doc): void {
    if (doc.kind !== "file") return;
    clearTimeout(doc.backupTimer);
    doc.backupTimer = setTimeout(() => void this.writeBackup(doc), doc.large ? 10000 : 1000);
  }

  private async writeBackup(doc: Doc): Promise<boolean> {
    clearTimeout(doc.backupTimer);
    doc.backupTimer = undefined;
    if (!doc.state || doc.kind !== "file" || !this.docs.includes(doc)) return true;
    try {
      if (doc.dirty) await backend.saveState(backupKey(doc.id), doc.state.doc.toString());
      else await backend.deleteState(backupKey(doc.id));
      return true;
    } catch (e) {
      console.warn("backup failed", e);
      return false;
    }
  }

  private scheduleAutoSave(doc: Doc): void {
    clearTimeout(doc.autoSaveTimer);
    if (settings.get("autoSave") !== "afterDelay" || !doc.path || doc.kind !== "file") return;
    doc.autoSaveTimer = setTimeout(() => {
      if (doc.dirty && this.docs.includes(doc)) void this.save(doc, { auto: true });
    }, settings.get("autoSaveDelay"));
  }

  autoSaveOnBlur(): void {
    if (settings.get("autoSave") !== "onFocusChange") return;
    for (const doc of this.docs) {
      if (doc.dirty && doc.path && doc.state && doc.kind === "file") void this.save(doc, { auto: true });
    }
  }

  // ---- settings document ----------------------------------------------------

  private settingsText = () => JSON.stringify(settings.value, null, 2) + "\n";

  async openSettings(): Promise<void> {
    let doc = this.docs.find((d) => d.kind === "settings");
    if (!doc) {
      doc = this.makeDoc({ name: "Settings.json", kind: "settings", language: "JSON", languageLocked: true, eol: "lf", indentSize: 2, indentLocked: true });
      this.setContent(doc, this.settingsText());
      this.insert(doc);
    }
    await this.activate(doc);
  }

  private saveSettingsDoc(doc: Doc): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(doc.state!.doc.toString());
    } catch (e) {
      toast(`Settings were not saved: ${errorMessage(e)}`, { type: "error" });
      return false;
    }
    doc.saved = doc.state!.doc;
    doc.dirty = false;
    settings.replace(parsed);
    this.syncSettingsDoc();
    this.events.emit("tabs", undefined);
    return true;
  }

  syncSettingsDoc(): void {
    const doc = this.docs.find((d) => d.kind === "settings");
    if (!doc?.state || doc.dirty) return;
    const text = this.settingsText();
    if (doc.state.doc.toString() === text) return;
    this.applyTransaction(doc, {
      changes: { from: 0, to: doc.state.doc.length, insert: text },
      selection: EditorSelection.cursor(Math.min(doc.state.selection.main.head, text.length)),
    });
    doc.saved = doc.state.doc;
    doc.dirty = false;
    this.events.emit("tabs", undefined);
  }

  // ---- project file index ---------------------------------------------------

  fileIndex(): FileIndex | null {
    if (!this.folder) return null;
    const fresh = this.index && samePath(this.index.root, this.folder);
    if (!fresh || Date.now() - this.index!.at > 20000) void this.refreshFileIndex();
    return fresh ? this.index : null;
  }

  refreshFileIndex(): Promise<void> {
    const root = this.folder;
    if (!root) return Promise.resolve();
    this.indexing ??= backend
      .listFiles(root)
      .then(({ files, truncated }) => {
        if (!samePath(root, this.folder)) return;
        this.index = buildFileIndex(root, files, truncated);
        this.events.emit("index", undefined);
      })
      .catch((e) => console.warn("file index failed", e))
      .finally(() => (this.indexing = null));
    return this.indexing;
  }

  // ---- session & shutdown ---------------------------------------------------

  private async persistSession(): Promise<void> {
    const tabs: SessionTab[] = this.docs
      .filter((d) => d.kind === "file" && (d.path || d.dirty))
      .map((d) => ({
        id: d.id,
        path: d.path,
        name: d.name,
        dirty: d.dirty,
        cursor: d.state ? d.state.selection.main.head : (d.restore?.cursor ?? 0),
        encoding: d.encoding,
        bom: d.bom,
        encodingForced: d.encodingForced,
        eol: d.eol,
        metaDirty: d.metaDirty,
        language: d.languageLocked ? d.language : null,
        bookmarks: d.state ? bookmarkLines(d.state) : (d.restore?.bookmarks ?? []),
      }));
    await backend.saveState(
      SESSION_KEY,
      JSON.stringify({ version: 1, folder: this.folder, active: this.active?.id ?? null, tabs, recentFiles: this.recentFiles, recentFolders: this.recentFolders, ui: this.uiState }),
    );
  }

  async restoreSession(): Promise<void> {
    let data: Record<string, unknown> | null = null;
    try {
      const raw = await backend.loadState(SESSION_KEY);
      if (raw) data = JSON.parse(raw);
    } catch (e) {
      console.warn("Could not read the previous session", e);
    }
    if (!data) return;
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    this.recentFiles = strings(data.recentFiles);
    this.recentFolders = strings(data.recentFolders);
    if (data.ui && typeof data.ui === "object") this.uiState = data.ui as Record<string, unknown>;
    this.events.emit("restored", undefined);

    const backups = new Set(await backend.listState("backup-").catch(() => [] as string[]));
    for (const tab of Array.isArray(data.tabs) ? (data.tabs as SessionTab[]) : []) {
      if (!tab || typeof tab.id !== "string" || typeof tab.name !== "string") continue;
      const hasBackup = backups.has(backupKey(tab.id));
      const dirty = !!tab.dirty || hasBackup;
      if (!tab.path && !dirty) continue;
      const doc = this.makeDoc({
        id: tab.id,
        path: tab.path ?? null,
        name: tab.name,
        dirty,
        metaDirty: !!tab.metaDirty,
        encoding: tab.encoding || "UTF-8",
        bom: !!tab.bom,
        encodingForced: !!tab.encodingForced,
        eol: tab.eol === "crlf" || tab.eol === "lf" ? tab.eol : this.defaultEol(),
        restore: {
          cursor: Number(tab.cursor) || 0,
          hasBackup,
          bookmarks: Array.isArray(tab.bookmarks) ? tab.bookmarks.filter((n) => Number.isInteger(n)).slice(0, 5000) : [],
        },
      });
      if (tab.language) {
        doc.language = tab.language;
        doc.languageLocked = true;
      }
      this.docs.push(doc);
    }
    this.events.emit("tabs", undefined);

    if (typeof data.folder === "string") {
      const info = await backend.pathInfo(data.folder).catch(() => null);
      if (info?.isDir) {
        this.folder = data.folder;
        this.events.emit("folder", this.folder);
        void this.refreshFileIndex();
      }
    }
    const active = this.docs.find((d) => d.id === data!.active) ?? this.docs[0];
    if (active) await this.activate(active, false);

    const ids = new Set(this.docs.map((d) => backupKey(d.id)));
    for (const key of backups) if (!ids.has(key)) void backend.deleteState(key).catch(() => {});
  }

  private async flushBeforeExit(allowPrompt: boolean): Promise<boolean> {
    const settingsDoc = this.docs.find((d) => d.kind === "settings" && d.dirty);
    if (settingsDoc && !(await this.close(settingsDoc))) return false;

    const dirty = this.docs.filter((d) => d.dirty && d.kind === "file");
    let stored = true;
    if (allowPrompt && !settings.get("hotExit") && dirty.length > 0) {
      const answer = await confirmDialog({
        title: "Unsaved changes",
        message: dirty.length === 1 ? `Do you want to save the changes you made to ${dirty[0].name}?` : `Do you want to save the changes to ${dirty.length} files?`,
        detail: "Your changes will be lost if you don't save them.",
        buttons: [
          { id: "save", label: dirty.length === 1 ? "Save" : "Save All", primary: true },
          { id: "discard", label: "Don't Save" },
          { id: "cancel", label: "Cancel" },
        ],
      });
      if (answer === "cancel") return false;
      for (const doc of dirty) {
        if (answer === "save") {
          if (!(await this.save(doc))) return false;
        } else {
          doc.dirty = false;
          clearTimeout(doc.backupTimer);
          await backend.deleteState(backupKey(doc.id)).catch(() => {});
        }
      }
    } else {
      stored = (await Promise.all(dirty.map((d) => this.writeBackup(d)))).every(Boolean);
    }
    this.touchSession.cancel();
    await this.persistSession().catch((e) => {
      console.error(e);
      if (!allowPrompt || dirty.length > 0) stored = false;
    });
    settings.flush();
    if (!stored && allowPrompt) {
      const answer = await confirmDialog({
        title: "Unsaved changes could not be stored",
        message: "TextLite could not write your unsaved changes to its restore folder (the disk may be full or read-only).",
        detail: "If you close now, those changes will be lost. Cancel to go back and save your files.",
        buttons: [
          { id: "cancel", label: "Cancel", primary: true },
          { id: "close", label: "Close Anyway", danger: true },
        ],
      });
      return answer === "close";
    }
    return stored;
  }

  prepareRestart = (): Promise<boolean> => this.flushBeforeExit(false);
  prepareClose = (): Promise<boolean> => this.flushBeforeExit(true);
}

export const workspace = new Workspace();
