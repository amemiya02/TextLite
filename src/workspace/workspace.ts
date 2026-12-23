// The workspace: open documents and what happens to them (opening, saving, closing,
// watching the disk), the folder, and the session that comes back at the next start.

import { redo, undo } from "@codemirror/commands";
import { EditorSelection, Text, Transaction, type ChangeSpec, type EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView, type Command, type ViewUpdate } from "@codemirror/view";
import { backend, type Eol, type OpenedFile } from "../core/backend";
import { resolveEditorConfig, type EditorConfigProps } from "../core/editorconfig";
import type { FileIndex } from "../core/fuzzy";
import { detectLanguage, findLanguage, PLAIN } from "../core/languages";
import { NavigationHistory, type Visit } from "../core/navigation";
import { basename, isInside, joinPath, normPath, replacePathPrefix, samePath } from "../core/paths";
import { settings } from "../core/settings";
import { loadState, saveState, stateSettled } from "../core/state";
import { currentTheme } from "../core/themes";
import { clamp, debounce, Emitter, errorMessage, isWindows } from "../core/util";
import { bookmarkLines, bookmarksChanged, withBookmarks } from "../editor/bookmarks";
import { cmp, createState, detectIndent, initEditor, settingsEffects, type DocConfig } from "../editor/extensions";
import { trimTrailingWhitespaceChanges } from "../editor/textCommands";
import { confirmDialog, toast } from "../ui/dialogs";
import { dropBackup, listBackups, readBackup, scheduleBackup, writeBackup } from "./backups";
import { changedRegion, cursorOf, LARGE_CHARS, LINE_BREAKS, toText, type Doc } from "./doc";
import { Panes, type Pane } from "./panes";
import { ProjectFiles } from "./projectFiles";
import { readSession, writeSession, type SplitDirection } from "./session";

const SESSION_KEY = "session.json";
/** How long closing the window waits for files that are being written. */
const SAVE_PATIENCE_MS = 3000;
const MAX_RECENT = 20;
const MAX_CLOSED = 50;
/** For what a pane shows while it has no document. */
const EMPTY_CONFIG: DocConfig = { indentSize: 4, insertSpaces: true, large: true, readOnly: true };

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
  /** Where to put the cursor if the file was not open yet. */
  cursor?: number;
}

type WorkspaceEvents = {
  tabs: undefined;
  active: Doc | null;
  doc: Doc;
  text: Doc;
  panes: undefined;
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
  uiState: Record<string, unknown> = {};
  onContextMenu: ((event: MouseEvent, view: EditorView) => void) | null = null;

  private area!: Panes;
  private stage: EditorView | null = null;
  private readonly trail = new NavigationHistory();
  private travelling = false;
  private closed: { path: string; cursor: number }[] = [];
  private idCounter = 0;
  private checkingDisk = false;
  /** The session file is there but could not be read: then it must not be overwritten. */
  private sessionUnreadable = false;
  private readonly files = new ProjectFiles(() => this.events.emit("index", undefined));

  readonly touchSession = debounce(() => void this.persistSession().catch(console.error), 400);

  init(area: HTMLElement): void {
    initEditor({
      onUpdate: (u) => this.onUpdate(u),
      onContextMenu: (e, v) => this.onContextMenu?.(e, v),
      undo: (v) => this.stepHistory(v, undo),
      redo: (v) => this.stepHistory(v, redo),
    });
    this.area = new Panes(area, createState("", settings.value, EMPTY_CONFIG, currentTheme().dark), (pane) => this.focusPane(pane));
  }

  get panes(): readonly Pane[] {
    return this.area.list;
  }

  get splitDirection(): SplitDirection {
    return this.area.direction;
  }

  get focusedPane(): Pane {
    return this.area.focused;
  }

  /** The editor commands act on: the focused pane, or the stage while a macro plays. */
  get view(): EditorView {
    return this.stage ?? this.focusedPane.view;
  }

  /** Runs editor commands against another view for the duration of `fn`. */
  async withStage<T>(view: EditorView, fn: () => Promise<T>): Promise<T> {
    this.stage = view;
    try {
      return await fn();
    } finally {
      this.stage = null;
    }
  }

  private onUpdate(update: ViewUpdate): void {
    const pane = this.panes.find((p) => p.view === update.view);
    const doc = pane?.doc;
    if (!pane || !doc) return;
    if (!pane.mirror) {
      doc.state = update.state;
      if (update.docChanged) {
        this.trail.edited(doc.id, update.changes, (pos) => update.state.doc.lineAt(pos).number);
        this.refreshDirty(doc);
        scheduleBackup(doc);
        this.scheduleAutoSave(doc);
        this.events.emit("text", doc);
      }
      if (bookmarksChanged(update.startState, update.state)) this.touchSession();
    }
    if (pane !== this.focusedPane || !(update.docChanged || update.selectionSet)) return;
    this.events.emit("cursor", undefined);
    // Moves without a user event are previews: they are not places the user went to.
    if (update.transactions.some((tr) => tr.annotation(Transaction.userEvent))) this.recordVisit(pane);
  }

  // ---- panes ----------------------------------------------------------------

  private stepHistory(view: EditorView, command: Command): void {
    const pane = this.panes.find((p) => p.view === view);
    if (pane) this.area.takeOver(pane);
    command(view);
  }

  undo = (view = this.view): void => this.stepHistory(view, undo);
  redo = (view = this.view): void => this.stepHistory(view, redo);

  focusPane(pane: Pane): void {
    if (this.focusedPane === pane || !this.panes.includes(pane)) return;
    this.area.focused = pane;
    this.area.takeOver(pane);
    this.active = pane.doc;
    this.events.emit("active", this.active);
    this.events.emit("cursor", undefined);
    this.recordVisit(pane);
    this.touchSession();
  }

  focusOtherPane(): void {
    const other = this.area.other(this.focusedPane);
    if (!other) return;
    this.focusPane(other);
    other.view.focus();
  }

  /** Splits the window, turns an existing split the other way, or ends it. */
  async toggleSplit(direction: SplitDirection): Promise<void> {
    if (this.panes.length > 1) {
      if (this.splitDirection === direction) return this.removePane(this.area.other(this.focusedPane)!);
      this.area.direction = direction;
      this.events.emit("panes", undefined);
      this.touchSession();
    } else if (this.focusedPane.doc) {
      this.area.direction = direction;
      await this.openBeside(this.focusedPane.doc);
    }
  }

  /** Shows a document in the pane that does not have the focus, splitting the window if needed. */
  async openBeside(doc: Doc): Promise<void> {
    if (!(await this.ensureLoaded(doc))) {
      toast(`Could not open ${doc.name}: the file no longer exists.`, { type: "warning" });
      return;
    }
    if (!this.docs.includes(doc)) return;
    const pane = this.area.other(this.focusedPane) ?? this.area.add();
    if (pane.doc !== doc) this.show(pane, doc);
    this.focusPane(pane);
    pane.view.focus();
  }

  removePane(pane: Pane): void {
    const other = this.area.other(pane);
    if (!other) return;
    this.area.remove(pane);
    this.focusPane(other);
    this.events.emit("panes", undefined);
    this.touchSession();
    other.view.focus();
  }

  private show(pane: Pane, doc: Doc): void {
    this.area.show(pane, doc);
    this.events.emit("panes", undefined);
  }

  // ---- back and forward -----------------------------------------------------

  private recordVisit(pane: Pane): void {
    const { doc } = pane;
    if (!doc?.state || this.travelling) return;
    const { state } = pane.view;
    const pos = state.selection.main.head;
    this.trail.visit({ docId: doc.id, path: doc.path, pos, line: state.doc.lineAt(pos).number });
  }

  private reachable = (place: Visit): boolean => !!place.path || this.docs.some((d) => d.id === place.docId);

  canTravel = (direction: 1 | -1): boolean => !this.travelling && this.trail.canStep(direction, this.reachable);

  async travel(direction: 1 | -1): Promise<void> {
    if (this.travelling) return;
    const place = this.trail.step(direction, this.reachable);
    if (!place) return;
    this.travelling = true;
    try {
      let doc = this.docs.find((d) => d.id === place.docId) ?? this.docs.find((d) => samePath(d.path, place.path)) ?? null;
      if (doc) await this.activate(doc);
      else if (place.path) doc = await this.openPath(place.path);
      if (!doc || doc !== this.focusedPane.doc) return;
      place.docId = doc.id;
      const { view } = this.focusedPane;
      const pos = Math.min(place.pos, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }), userEvent: "select" });
      view.focus();
    } finally {
      this.travelling = false;
    }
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

  private newId = (): string => `${Date.now().toString(36)}-${(this.idCounter++).toString(36)}`;

  private makeDoc(init: Partial<Doc> & { name: string }): Doc {
    return {
      id: this.newId(),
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
      mixedEol: false,
      mtime: 0,
      conflictMtime: 0,
      readonly: false,
      language: PLAIN,
      languageLocked: false,
      indentSize: settings.get("tabSize"),
      insertSpaces: settings.get("insertSpaces"),
      indentLocked: false,
      editorConfig: {},
      large: false,
      scroll: null,
      missing: false,
      unsavedNew: false,
      saving: null,
      restore: null,
      loading: null,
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
    doc.indentSize = doc.editorConfig.indentSize ?? doc.indentSize;
    doc.insertSpaces = doc.editorConfig.insertSpaces ?? doc.insertSpaces;
  }

  private readEditorConfig(path: string | null): Promise<EditorConfigProps> {
    if (!path || !settings.get("editorConfig")) return Promise.resolve({});
    return resolveEditorConfig(path, (p) => backend.readFile(p).then((f) => f.text, () => null));
  }

  /** Reads the .editorconfig files again, after one was edited or the setting changed. */
  async refreshEditorConfig(): Promise<void> {
    await Promise.all(
      this.docs.map(async (doc) => {
        if (doc.kind !== "file" || !doc.path || !doc.state) return;
        doc.editorConfig = await this.readEditorConfig(doc.path);
        this.reindent(doc);
      }),
    );
  }

  private reindent(doc: Doc): void {
    if (!doc.state) return;
    this.applyAutoIndent(doc, doc.state.sliceDoc(0, 65536));
    this.applyTransaction(doc, { effects: settingsEffects(settings.value, this.config(doc), currentTheme().dark) });
    this.events.emit("doc", doc);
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
    doc.mixedEol = file.mixedEol;
    doc.mtime = file.mtime;
    doc.readonly = file.readonly;
    doc.missing = false;
    doc.unsavedNew = false;
    const { eol, encoding, bom } = this.newFileFormat(doc, doc.editorConfig);
    if (!file.eol) doc.eol = eol;
    // The explorer creates files empty.
    if (file.size === 0) Object.assign(doc, { encoding, bom });
  }

  applyTransaction(doc: Doc, spec: TransactionSpec): void {
    if (!doc.state) return;
    if (this.area.dispatch(doc, spec)) return;
    const tr = doc.state.update(spec);
    doc.state = tr.state;
    if (tr.docChanged) this.trail.edited(doc.id, tr.changes, (pos) => tr.state.doc.lineAt(pos).number);
    if (spec.changes) this.refreshDirty(doc);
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
    for (const { doc, view } of this.panes) {
      if (!doc) view.dispatch({ effects: settingsEffects(settings.value, EMPTY_CONFIG, dark) });
      view.requestMeasure();
    }
    this.events.emit("cursor", undefined);
  }

  // ---- opening --------------------------------------------------------------

  newFile(text = ""): Doc {
    const doc = this.makeDoc({ name: this.untitledName() });
    this.setContent(doc, text);
    if (text) {
      doc.saved = Text.empty;
      doc.dirty = true;
      scheduleBackup(doc);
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
      !this.panes.some((p) => p !== this.focusedPane && p.doc === current) &&
      !current.path &&
      !current.dirty &&
      current.kind === "file" &&
      current.state?.doc.length === 0 &&
      bookmarkLines(current.state).length === 0;
    if (pristine && doc.path) {
      this.docs.splice(index, 1, doc);
      if (this.focusedPane.doc === current) this.focusedPane.doc = null;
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
      const config = this.readEditorConfig(path);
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
      const editorConfig = await config;
      doc = find();
      if (!doc) {
        doc = this.makeDoc({ path, name: basename(path), encodingForced: !!options.encoding, editorConfig });
        this.applyFileMeta(doc, file);
        this.setContent(doc, file.text);
        if (options.cursor) doc.state = doc.state!.update({ selection: { anchor: Math.min(options.cursor, doc.state!.doc.length) } }).state;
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
        const editorConfig = await this.readEditorConfig(path);
        const doc = this.makeDoc({ path, name: basename(path), unsavedNew: true, editorConfig });
        Object.assign(doc, this.newFileFormat(doc, editorConfig));
        this.setContent(doc, "");
        this.insert(doc);
        await this.activate(doc);
      }
    }
  }

  /** Encoding and line endings where the content does not settle them: a file is never converted. What was picked by hand stays. */
  private newFileFormat(doc: Doc, { eol, charset }: EditorConfigProps): Pick<Doc, "eol" | "encoding" | "bom"> {
    const picked = !charset || doc.encodingForced || doc.encoding !== "UTF-8" || doc.bom;
    return {
      eol: eol && !doc.metaDirty ? eol : doc.eol,
      encoding: picked ? doc.encoding : charset.name,
      bom: picked ? doc.bom : charset.bom,
    };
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
    this.files.clear();
    if (folder) {
      this.addRecent(this.recentFolders, folder);
      void this.files.refresh(folder);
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
    // A document that is already visible is brought to the front where it is.
    const visible = this.focusedPane.doc === doc ? this.focusedPane : this.area.showing(doc)[0];
    if (visible) {
      this.focusPane(visible);
      if (this.active !== doc) {
        this.active = doc;
        this.events.emit("active", doc);
      }
      if (focus) visible.view.focus();
      return;
    }
    const pane = this.focusedPane;
    this.active = doc;
    this.events.emit("active", doc);
    const loaded = await this.ensureLoaded(doc);
    // It may have been closed meanwhile.
    if (!loaded && this.docs.includes(doc)) {
      toast(`${doc.name} was not restored: the file no longer exists.`, { type: "warning" });
      await this.close(doc, { force: true });
    }
    if (!this.docs.includes(doc)) return this.refillPane(pane, 0);
    if (this.focusedPane === pane && this.active === doc) {
      this.present(pane, doc, focus);
    } else if (this.panes.includes(pane) && !pane.doc && !(pane === this.focusedPane && this.active)) {
      // The focus moved meanwhile, but this pane still has nothing to show.
      if (this.area.isShown(doc)) await this.refillPane(pane, 0);
      else this.present(pane, doc, focus);
    }
  }

  /** Shows a loaded document in a pane and makes it the active one if that pane has the focus. */
  private present(pane: Pane, doc: Doc, focus: boolean): void {
    this.show(pane, doc);
    if (pane === this.focusedPane) {
      this.area.takeOver(pane);
      this.active = doc;
      if (focus) pane.view.focus();
      this.events.emit("active", doc);
      this.events.emit("cursor", undefined);
      this.recordVisit(pane);
    }
    this.touchSession();
  }

  private ensureLoaded(doc: Doc): Promise<boolean> {
    if (doc.state) return Promise.resolve(true);
    doc.loading ??= this.load(doc).finally(() => (doc.loading = null));
    return doc.loading;
  }

  private async load(doc: Doc): Promise<boolean> {
    const restore = doc.restore ?? { cursor: 0, hasBackup: false, bookmarks: [] };
    const { eol, metaDirty, mtime } = doc;
    const backup = restore.hasBackup ? await this.takeBackup(doc) : null;
    let file: OpenedFile | null = null;
    const config = this.readEditorConfig(doc.path);
    if (doc.path) {
      file = await backend.readFile(doc.path, doc.encodingForced ? doc.encoding : undefined).catch(() => null);
      if (!file && backup == null) return false;
    }
    doc.editorConfig = await config;
    if (file) this.applyFileMeta(doc, file);
    this.setContent(doc, backup ?? file?.text ?? "");
    if (backup != null) {
      doc.eol = eol;
      doc.saved = file ? toText(file.text) : Text.empty;
      doc.missing = !!doc.path && !file;
      doc.dirty = doc.missing || !doc.state!.doc.eq(doc.saved);
      // Changed by another program since: saving has to ask, as it would have in the last session.
      if (doc.dirty && mtime) doc.mtime = mtime;
    }
    if (metaDirty) {
      doc.eol = eol;
      doc.metaDirty = true;
      doc.dirty = true;
    }
    doc.state = doc.state!.update({
      selection: EditorSelection.cursor(clamp(restore.cursor, 0, doc.state!.doc.length)),
      effects: withBookmarks(restore.bookmarks),
    }).state;
    doc.restore = null;
    this.events.emit("tabs", undefined);
    return true;
  }

  private async takeBackup(doc: Doc): Promise<string | null> {
    try {
      return await readBackup(doc);
    } catch (e) {
      console.warn("could not read a backup", e);
      // Under another id this document leaves the backup alone, and the next start finds it unclaimed.
      doc.id = this.newId();
      toast(`The unsaved text of ${doc.name} could not be read. TextLite will try again the next time it starts.`, { type: "warning", timeout: 0 });
      return null;
    }
  }

  reveal(doc: Doc, target: RevealTarget): void {
    if (doc !== this.focusedPane.doc) return;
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
    if (!this.active) return;
    // Tabs shown in the other pane are skipped, so that cycling leaves that pane alone.
    const docs = this.docs.filter((d) => d === this.active || !this.panes.some((p) => p !== this.focusedPane && p.doc === d));
    if (docs.length < 2) return this.focusOtherPane();
    void this.activate(docs[(docs.indexOf(this.active) + delta + docs.length) % docs.length]);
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

  /** Writes one document. One write runs at a time: asking again waits for it, and only then sees what is left to do. */
  async save(doc: Doc, options: SaveOptions = {}): Promise<boolean> {
    while (doc.saving) {
      if (options.auto) return false;
      const saved = await doc.saving;
      if (saved && !doc.dirty && !options.saveAs && !options.encoding) return true;
    }
    doc.saving = this.saveNow(doc, options);
    try {
      const saved = await doc.saving;
      // For what was typed meanwhile: an automatic save that came due during this one was skipped.
      if (saved && doc.dirty) this.scheduleAutoSave(doc);
      return saved;
    } finally {
      doc.saving = null;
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
    } else if ((doc.mtime || doc.unsavedNew) && !doc.missing) {
      const [stat] = await backend.statFiles([path]).catch(() => [null]);
      if (stat && stat.mtime !== doc.mtime) {
        if (options.auto) return false;
        const answer = await confirmDialog({
          title: "File changed on disk",
          message: `${doc.name} was ${doc.unsavedNew ? "created" : "modified"} by another program since you opened it.`,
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
      const moved = !samePath(doc.path, path);
      // The rules of another folder only become the document's own once it has been written there.
      const editorConfig = moved ? await this.readEditorConfig(path) : doc.editorConfig;
      const { eol, encoding: name, bom } = doc.path ? doc : this.newFileFormat(doc, editorConfig);
      const { doc: before } = doc.state!;
      const eolBefore = doc.eol;
      // Like the rules, the tidied text is only taken over once it has been written.
      const tidy = options.auto || doc.large ? null : doc.state!.changes(this.tidyingChanges(doc.state!, editorConfig));
      const written = tidy ? tidy.apply(before) : before;
      const text = written.sliceString(0, undefined, LINE_BREAKS[eol]);
      const encoding = options.encoding ?? { name, bom };
      const stat = await backend.writeFile(path, text, encoding.name, encoding.bom);

      if (moved) {
        const clash = this.docs.find((d) => d !== doc && samePath(d.path, path));
        if (clash) await this.close(clash, { force: true });
        doc.path = path;
        doc.name = basename(path);
        doc.editorConfig = editorConfig;
        this.reindent(doc);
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
      doc.saved = written;
      // Other line endings may have been picked while the file was being written.
      doc.mixedEol = false;
      doc.metaDirty = doc.eol !== eolBefore && doc.eol !== eol;
      if (!doc.metaDirty) doc.eol = eol;
      // With edits made in the meantime, tidying waits for the next save.
      if (tidy && !tidy.empty && doc.state!.doc.eq(before)) this.applyTransaction(doc, { changes: tidy });
      doc.dirty = doc.metaDirty || !doc.state!.doc.eq(written);
      // Only discard the crash-recovery backup when no edits occurred during async save.
      if (!doc.dirty) void dropBackup(doc);
      // If it was closed meanwhile, that text was given up.
      else if (this.docs.includes(doc)) scheduleBackup(doc);
      this.events.emit("doc", doc);
      this.events.emit("tabs", undefined);
      this.touchSession();
      if (doc.name.toLowerCase() === ".editorconfig") void this.refreshEditorConfig();
      return true;
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
      return false;
    }
  }

  private tidyingChanges(state: EditorState, { trimTrailingWhitespace, insertFinalNewline }: EditorConfigProps): ChangeSpec[] {
    const trim = trimTrailingWhitespace ?? settings.get("trimTrailingWhitespace");
    const changes = trim ? trimTrailingWhitespaceChanges(state) : [];
    const last = state.doc.line(state.doc.lines).text;
    if ((insertFinalNewline ?? settings.get("insertFinalNewline")) && (trim ? /[^ \t]/.test(last) : last)) {
      changes.push({ from: state.doc.length, insert: "\n" });
    }
    return changes;
  }

  /**
   * Saves everything it can, new files last because they need a name; the first that gets
   * none ends the questions. Resolves to whether all were saved.
   */
  async saveAll(docs: readonly Doc[] = this.docs): Promise<boolean> {
    let all = true;
    const unnamed = (doc: Doc) => !doc.path && doc.kind === "file";
    const dirty = docs.filter((d) => d.dirty);
    for (const doc of [...dirty.filter((d) => !unnamed(d)), ...dirty.filter(unnamed)]) {
      // Another one may have been saved over its file, which closes it.
      if (!this.docs.includes(doc)) continue;
      const asks = unnamed(doc);
      // So that the question about a name is about something that can be seen.
      if (asks) await this.activate(doc);
      if (await this.save(doc)) continue;
      if (asks) return false;
      all = false;
    }
    return all;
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
    this.replaceText(doc, file.text.includes("\r") ? file.text.replace(/\r\n?/g, "\n") : file.text);
    doc.saved = doc.state!.doc;
    doc.metaDirty = false;
    doc.dirty = false;
    void dropBackup(doc);
    this.events.emit("doc", doc);
    this.events.emit("tabs", undefined);
    this.touchSession();
  }

  /** Replaces only what differs, so that a growing log or a small outside edit stays cheap and leaves the view alone. */
  private replaceText(doc: Doc, next: string): void {
    const { doc: before, selection } = doc.state!;
    const change = changedRegion(before.toString(), next);
    if (!change) return;
    const spec: TransactionSpec = { changes: { ...change, insert: toText(change.insert) } };
    const { head } = selection.main;
    if (change.from === before.length && head === before.length && selection.main.empty && head > 0) {
      // The cursor was at the end and text was added there: follow it, like `tail -f`.
      spec.selection = EditorSelection.cursor(next.length);
      spec.scrollIntoView = true;
    } else if (head > change.from && head < change.to) {
      const after = before.replace(change.from, change.to, toText(change.insert));
      const oldLine = before.lineAt(head);
      const newLine = after.line(Math.min(oldLine.number, after.lines));
      spec.selection = EditorSelection.cursor(Math.min(newLine.from + (head - oldLine.from), newLine.to));
    }
    this.applyTransaction(doc, spec);
  }

  // ---- closing --------------------------------------------------------------

  /**
   * Asks once what to do with unsaved changes, and saves them if wanted. Resolves to the
   * documents whose changes were given up, or to null if the documents have to stay.
   */
  private async settleChanges(docs: readonly Doc[]): Promise<Doc[] | null> {
    const dirty = docs.filter((d) => d.dirty);
    if (dirty.length === 0) return [];
    const [first] = dirty;
    const single = dirty.length === 1;
    if (single) await this.activate(first);
    const more = dirty.length - 8;
    const answer = await confirmDialog({
      title: single ? "Save changes?" : `Save changes to ${dirty.length} files?`,
      message: single ? `Do you want to save the changes you made to ${first.name}?` : dirty.slice(0, 8).map((d) => d.name).join(", ") + (more > 0 ? ` and ${more} more` : ""),
      detail: "Your changes will be lost if you don't save them.",
      buttons: [
        { id: "save", label: single ? "Save" : "Save All", primary: true },
        { id: "discard", label: "Don't Save" },
        { id: "cancel", label: "Cancel" },
      ],
    });
    if (answer === "cancel") return null;
    if (answer === "discard") return dirty;
    // Whatever was typed while the files were being written is not to be dropped either.
    return (await this.saveAll(dirty)) && !dirty.some((d) => d.dirty && this.docs.includes(d)) ? [] : null;
  }

  /** `force` drops unsaved changes without asking; `forget` also keeps the file out of Reopen Closed Tab. */
  async close(doc: Doc, options: { force?: boolean; forget?: boolean } = {}): Promise<boolean> {
    if (!this.docs.includes(doc)) return true;
    if (!options.force && !(await this.settleChanges([doc]))) return false;
    const index = this.docs.indexOf(doc);
    if (index < 0) return true;
    this.docs.splice(index, 1);
    clearTimeout(doc.autoSaveTimer);
    void dropBackup(doc);
    if (doc.path && doc.kind === "file" && !options.forget) {
      this.closed.push({ path: doc.path, cursor: cursorOf(doc) });
      if (this.closed.length > MAX_CLOSED) this.closed.shift();
    }
    const showing = this.area.showing(doc);
    for (const pane of showing) this.area.blank(pane);
    this.events.emit("tabs", undefined);
    const wasActive = this.active === doc;
    for (const pane of showing) await this.refillPane(pane, index);
    if (wasActive && this.active === doc) {
      // It was closed before it was ever shown.
      this.active = this.focusedPane.doc;
      if (this.active) this.events.emit("active", this.active);
      else await this.refillPane(this.focusedPane, index);
    }
    this.touchSession();
    return true;
  }

  /** Finds something to show in a pane whose document was closed, or ends the split. */
  private async refillPane(pane: Pane, index: number): Promise<void> {
    // Something else may have been opened here, or be on its way.
    const taken = () =>
      !this.panes.includes(pane) || !!pane.doc || (pane === this.focusedPane && !!this.active && this.docs.includes(this.active));
    if (taken()) return;
    const hidden = (d: Doc | undefined): d is Doc => !!d && !this.area.isShown(d);
    const next = [this.docs[index], this.docs[index - 1], ...this.docs].find(hidden);
    if (pane === this.focusedPane && next) return this.activate(next);
    const loaded = next && (await this.ensureLoaded(next));
    if (taken()) return;
    if (loaded && this.docs.includes(next) && hidden(next)) {
      this.present(pane, next, false);
    } else if (this.panes.length > 1) {
      this.removePane(pane);
    } else if (!pane.doc) {
      this.active = null;
      this.area.blank(pane);
      this.events.emit("active", null);
      this.events.emit("panes", undefined);
    }
  }

  async closeMany(docs: Doc[]): Promise<boolean> {
    const givenUp = await this.settleChanges(docs);
    if (!givenUp) return false;
    // The visible ones last: otherwise each would make room for one that is closed next.
    for (const doc of [...docs].sort((a, b) => Number(this.area.isShown(a)) - Number(this.area.isShown(b)))) {
      // Asks again about text that was typed while others were being saved.
      if (!(await this.close(doc, { force: givenUp.includes(doc) }))) return false;
    }
    return true;
  }

  async reopenClosed(): Promise<void> {
    while (this.closed.length) {
      const { path, cursor } = this.closed.pop()!;
      if (!this.docs.some((d) => samePath(d.path, path)) && (await this.openPath(path, { cursor }))) return;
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
          const name = this.docs.some((d) => d !== doc && d.name === doc.name) ? doc.path : doc.name;
          toast(`${name} changed on disk while you have unsaved changes.`, {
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

  /** Moves a file or folder to the trash. Its tabs go too, unless they hold text that is nowhere else. */
  async trash(path: string): Promise<void> {
    const affected = this.docs.filter((d) => d.path && isInside(d.path, path));
    const alreadyGone = affected.filter((d) => d.missing);
    await backend.trashPath(path);
    for (const doc of affected) {
      if (doc.dirty || alreadyGone.includes(doc)) doc.missing = true;
      else await this.close(doc, { force: true, forget: true });
    }
    this.events.emit("tabs", undefined);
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
    void this.refreshEditorConfig();
    this.events.emit("tabs", undefined);
    this.touchSession();
  }

  // ---- auto-save ------------------------------------------------------------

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

  // ---- project files --------------------------------------------------------

  fileIndex = (): FileIndex | null => this.files.get(this.folder);

  async refreshFileIndex(): Promise<void> {
    if (this.folder) await this.files.refresh(this.folder);
  }

  // ---- session & shutdown ---------------------------------------------------

  private async persistSession(): Promise<void> {
    if (this.sessionUnreadable) return;
    const { panes } = this;
    const text = writeSession({
      folder: this.folder,
      active: this.active?.id ?? null,
      split: panes.length > 1 ? { direction: this.splitDirection, focused: panes[0] === this.focusedPane ? 0 : 1, docs: panes.map((p) => p.doc?.id ?? null) } : null,
      tabs: this.docs
        .filter((d) => d.kind === "file" && (d.path || d.dirty))
        .map((d) => ({
          id: d.id,
          path: d.path,
          name: d.name,
          dirty: d.dirty,
          // For a file that did not exist: whatever is there at the next start is not what was edited.
          mtime: d.unsavedNew ? -1 : d.mtime,
          cursor: cursorOf(d),
          encoding: d.encoding,
          bom: d.bom,
          encodingForced: d.encodingForced,
          eol: d.eol,
          metaDirty: d.metaDirty,
          language: d.languageLocked ? d.language : null,
          bookmarks: d.state ? bookmarkLines(d.state) : (d.restore?.bookmarks ?? []),
        })),
      recentFiles: this.recentFiles,
      recentFolders: this.recentFolders,
      ui: this.uiState,
    });
    await saveState(SESSION_KEY, text);
  }

  private untitledName(): string {
    const used = new Set(this.docs.filter((d) => !d.path).map((d) => d.name));
    let n = 1;
    while (used.has(`Untitled-${n}`)) n++;
    return `Untitled-${n}`;
  }

  async restoreSession(): Promise<void> {
    this.sessionUnreadable = false;
    const raw = await loadState(SESSION_KEY).catch((e) => {
      console.warn("Could not read the previous session", e);
      this.sessionUnreadable = true;
      toast("The list of open files from the last session could not be read. It is left as it is, and TextLite will try again the next time it starts.", { type: "warning", timeout: 0 });
      return null;
    });
    const { session, damaged } = readSession(raw);
    this.recentFiles = session.recentFiles;
    this.recentFolders = session.recentFolders;
    this.uiState = session.ui;
    this.events.emit("restored", undefined);

    const found = await listBackups();
    const backups = new Set(found);
    for (const tab of session.tabs) {
      const listed = backups.delete(tab.id);
      const dirty = tab.dirty || listed;
      // Looking for one that is not there does no harm.
      const hasBackup = dirty || !found;
      if (!tab.path && !dirty) continue;
      const { cursor, bookmarks, language, eol, ...rest } = tab;
      const doc = this.makeDoc({ ...rest, dirty, eol: eol ?? this.defaultEol(), restore: { cursor, bookmarks, hasBackup } });
      if (language) Object.assign(doc, { language, languageLocked: true });
      this.docs.push(doc);
    }
    // Text that no tab of the session claims: the session was damaged, or never written.
    for (const id of backups) this.docs.push(this.makeDoc({ id, name: this.untitledName(), dirty: true, restore: { cursor: 0, bookmarks: [], hasBackup: true } }));
    this.events.emit("tabs", undefined);
    if (backups.size) {
      const what = backups.size === 1 ? "Unsaved text from an earlier session was recovered. It is" : `Unsaved text of ${backups.size} files from an earlier session was recovered. It is`;
      toast(`${what} in the new untitled ${backups.size === 1 ? "tab" : "tabs"}.`, { type: "warning", timeout: 0 });
    } else if (damaged) {
      toast("The list of open files from the last session was damaged and could not be restored.", { type: "warning" });
    }

    if (session.folder) {
      const info = await backend.pathInfo(session.folder).catch(() => null);
      if (info?.isDir) {
        this.folder = session.folder;
        this.events.emit("folder", this.folder);
        void this.refreshFileIndex();
      }
    }
    const byId = (id: string | null | undefined) => this.docs.find((d) => d.id === id);
    const active = byId(session.active) ?? this.docs[0];
    if (active) await this.activate(active, false);
    const { split } = session;
    const other = split && byId(split.docs[1 - split.focused]);
    if (!this.focusedPane.doc || !other || !(await this.ensureLoaded(other)) || this.panes.length > 1) return;
    this.area.direction = split.direction;
    this.show(this.area.add(split.focused === 1), other);
  }

  private async flushBeforeExit(allowPrompt: boolean): Promise<boolean> {
    const settingsDoc = this.docs.find((d) => d.kind === "settings" && d.dirty);
    if (settingsDoc && !(await this.close(settingsDoc))) return false;

    // What is being written now may be on the disk in a moment, and is not unsaved then.
    await Promise.race([Promise.allSettled(this.docs.map((d) => d.saving)), new Promise((resolve) => setTimeout(resolve, SAVE_PATIENCE_MS))]);
    const unsaved = () => this.docs.filter((d) => d.dirty && d.kind === "file");
    if (allowPrompt && !settings.get("hotExit")) {
      const givenUp = new Set<Doc>();
      // Again for as long as something is typed while the rest is being saved.
      for (let open = unsaved(); open.length; open = unsaved().filter((d) => !givenUp.has(d))) {
        const answer = await this.settleChanges(open);
        if (!answer) return false;
        for (const doc of answer) givenUp.add(doc);
      }
      for (const doc of givenUp) doc.dirty = false;
      await Promise.all([...givenUp].map(dropBackup));
    }
    const dirty = unsaved();
    let stored = (await Promise.all(dirty.map(writeBackup))).every(Boolean);
    this.touchSession.cancel();
    await this.persistSession().catch((e) => {
      console.error(e);
      if (!allowPrompt || dirty.length > 0) stored = false;
    });
    settings.flush();
    await stateSettled();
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
