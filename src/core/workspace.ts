// Workspace: owns open documents, the editor panes that show them, project folder,
// hot-exit backups, session persistence, and the indexed project file list.

import { closeCompletion } from "@codemirror/autocomplete";
import { historyField, isolateHistory, redo, undo } from "@codemirror/commands";
import {
  Annotation,
  EditorSelection,
  Text,
  Transaction,
  type ChangeSpec,
  type EditorState,
  type StateEffect,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, type Command, type ViewUpdate } from "@codemirror/view";
import { bookmarkLines, bookmarksChanged, isBookmarkEffect, withBookmarks } from "../editor/bookmarks";
import { cmp, createState, detectIndent, historyFrom, initEditor, mirrorState, settingsEffects, type DocConfig } from "../editor/extensions";
import { detectLanguage, findLanguage, PLAIN } from "../editor/languages";
import { trimTrailingWhitespaceChanges } from "../editor/textCommands";
import { currentTheme } from "../themes";
import { confirmDialog, toast } from "../ui/dialogs";
import { backend, type Eol, type OpenedFile } from "./backend";
import { resolveEditorConfig, type EditorConfigProps } from "./editorconfig";
import { NavigationHistory, type Visit } from "./navigation";
import { settings } from "./settings";
import {
  basename,
  buildFileIndex,
  clamp,
  debounce,
  Emitter,
  errorMessage,
  h,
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

/** Marks a change that was copied from the other pane showing the same document. */
const fromTwin = Annotation.define<boolean>();

/** The single changed region between two texts, or null when they are the same. */
export function changedRegion(before: string, after: string): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  // Keep surrogate pairs whole.
  if (start > 0 && (before.charCodeAt(start - 1) & 0xfc00) === 0xd800) start--;
  if (end > 0 && (before.charCodeAt(before.length - end) & 0xfc00) === 0xdc00) end--;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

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
  editorConfig: EditorConfigProps;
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

/** An editor area. With the window split there are two, and they may show the same document. */
export interface Pane {
  readonly el: HTMLElement;
  readonly view: EditorView;
  doc: Doc | null;
  /** True for the second view of a document: the other pane, the focused one if any, keeps its state and history. */
  mirror: boolean;
}

export type SplitDirection = "row" | "column";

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
  panes: Pane[] = [];
  splitDirection: SplitDirection = "row";
  uiState: Record<string, unknown> = {};
  onContextMenu: ((event: MouseEvent, view: EditorView) => void) | null = null;

  private focused!: Pane;
  private area!: HTMLElement;
  private stage: EditorView | null = null;
  private readonly trail = new NavigationHistory();
  private travelling = false;
  private closed: string[] = [];
  private emptyState!: EditorState;
  private idCounter = 0;
  private checkingDisk = false;
  private index: FileIndex | null = null;
  private indexing: Promise<void> | null = null;

  readonly touchSession = debounce(() => void this.persistSession().catch(console.error), 400);

  init(area: HTMLElement): void {
    initEditor({
      onUpdate: (u) => this.onUpdate(u),
      onContextMenu: (e, v) => this.onContextMenu?.(e, v),
      undo: (v) => this.stepHistory(v, undo),
      redo: (v) => this.stepHistory(v, redo),
    });
    this.emptyState = createState("", settings.value, { indentSize: 4, insertSpaces: true, large: true, readOnly: true }, currentTheme().dark);
    this.area = area;
    this.focused = this.addPane();
  }

  /** The editor commands act on: the focused pane, or the stage while a macro plays. */
  get view(): EditorView {
    return this.stage ?? this.focused.view;
  }

  get focusedPane(): Pane {
    return this.focused;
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
        this.scheduleBackup(doc);
        this.scheduleAutoSave(doc);
        this.events.emit("text", doc);
      }
      if (bookmarksChanged(update.startState, update.state)) this.touchSession();
    }
    if (pane !== this.focused || !(update.docChanged || update.selectionSet)) return;
    this.events.emit("cursor", undefined);
    // Moves without a user event are previews: they are not places the user went to.
    if (update.transactions.some((tr) => tr.annotation(Transaction.userEvent))) this.recordVisit(pane);
  }

  // ---- panes ----------------------------------------------------------------

  private addPane(before = false): Pane {
    const el = h("div", { class: "editor-pane" });
    const pane: Pane = {
      el,
      doc: null,
      mirror: false,
      view: new EditorView({
        parent: el,
        state: this.emptyState,
        dispatchTransactions: (trs, view) => {
          view.update(trs);
          this.copyToTwin(pane, trs);
        },
      }),
    };
    el.addEventListener("focusin", () => this.focusPane(pane));
    if (before) {
      this.area.prepend(el);
      this.panes.unshift(pane);
    } else {
      this.area.append(el);
      this.panes.push(pane);
    }
    return pane;
  }

  /** The other pane, if it shows the same document. */
  private twinOf(pane: Pane): Pane | null {
    return pane.doc ? (this.panes.find((p) => p !== pane && p.doc === pane.doc) ?? null) : null;
  }

  private copyToTwin(pane: Pane, transactions: readonly Transaction[]): void {
    const twin = this.twinOf(pane);
    if (!twin) return;
    for (const tr of transactions) {
      const effects = tr.effects.filter(isBookmarkEffect);
      if (tr.annotation(fromTwin) || (!tr.docChanged && !effects.length)) continue;
      const annotations: Annotation<unknown>[] = [fromTwin.of(true)];
      const { length } = twin.view.state.doc;
      if (length !== tr.changes.length) {
        // Never expected, but a pane that shows something else than what is saved would lose text.
        console.error("The two panes were out of step");
        twin.view.dispatch({ changes: { from: 0, to: length, insert: pane.view.state.doc }, annotations, filter: false });
        return;
      }
      const userEvent = tr.annotation(Transaction.userEvent);
      // Nobody types in the other pane, so it must not offer completions.
      if (userEvent && !tr.isUserEvent("input.type")) annotations.push(Transaction.userEvent.of(userEvent));
      if (tr.annotation(Transaction.addToHistory) === false) annotations.push(Transaction.addToHistory.of(false));
      const isolate = tr.annotation(isolateHistory);
      if (isolate) annotations.push(isolateHistory.of(isolate));
      // Unfiltered: what reacts to typing (such as re-indenting after a brace) has already done so.
      twin.view.dispatch({ changes: tr.changes, effects, annotations, filter: false });
    }
  }

  private stepHistory(view: EditorView, command: Command): void {
    const pane = this.panes.find((p) => p.view === view);
    if (pane?.mirror) this.takeOver(pane);
    command(view);
  }

  undo = (view = this.view): void => this.stepHistory(view, undo);
  redo = (view = this.view): void => this.stepHistory(view, redo);

  /** Puts a loaded document in a pane. */
  private show(pane: Pane, doc: Doc): void {
    this.clearPane(pane);
    const owner = this.panes.find((p) => p !== pane && p.doc === doc);
    pane.doc = doc;
    pane.mirror = !!owner;
    const { view } = pane;
    view.setState(owner ? mirrorState(doc.state!) : doc.state!);
    const scroll = owner ? owner.view.scrollSnapshot() : doc.scroll;
    if (scroll) {
      view.dispatch({ effects: scroll });
    } else {
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
      const head = doc.state!.selection.main.head;
      if (head > 0) view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "center" }) });
    }
    this.events.emit("panes", undefined);
  }

  /** Takes the document out of a pane, keeping its state for the next time it is shown. */
  private clearPane(pane: Pane): void {
    const { doc, view } = pane;
    if (!doc) return;
    // Its timer would run into the next state otherwise.
    closeCompletion(view);
    const twin = this.twinOf(pane);
    if (twin && !pane.mirror) this.takeOver(twin);
    if (!pane.mirror) {
      doc.state = view.state;
      doc.scroll = view.scrollSnapshot();
    }
    pane.doc = null;
    pane.mirror = false;
  }

  /**
   * Makes a mirror the owner of its document by moving the undo history to it. The
   * history remembers cursors, so it has to be with the pane that is being edited.
   */
  private takeOver(pane: Pane): void {
    const owner = this.twinOf(pane);
    if (!owner) return;
    // Setting the selection makes the history note it, so that redo returns to the edit and not to this pane's cursor.
    const { state } = owner.view;
    const past = state.update({ selection: state.selection }).state.field(historyField, false);
    owner.mirror = true;
    owner.view.dispatch({ effects: cmp.history.reconfigure([]) });
    pane.mirror = false;
    pane.view.dispatch({ effects: cmp.history.reconfigure(historyFrom(past)) });
  }

  focusPane(pane: Pane): void {
    if (this.focused === pane || !this.panes.includes(pane)) return;
    this.focused = pane;
    if (pane.mirror) this.takeOver(pane);
    this.active = pane.doc;
    this.events.emit("active", this.active);
    this.events.emit("cursor", undefined);
    this.recordVisit(pane);
    this.touchSession();
  }

  focusOtherPane(): void {
    const other = this.panes.find((p) => p !== this.focused);
    if (!other) return;
    this.focusPane(other);
    other.view.focus();
  }

  /** Splits the window, turns an existing split the other way, or ends it. */
  async toggleSplit(direction: SplitDirection): Promise<void> {
    if (this.panes.length > 1) {
      if (this.splitDirection === direction) return this.removePane(this.panes.find((p) => p !== this.focused)!);
      this.splitDirection = direction;
      this.events.emit("panes", undefined);
      this.touchSession();
    } else if (this.focused.doc) {
      this.splitDirection = direction;
      await this.openBeside(this.focused.doc);
    }
  }

  /** Shows a document in the pane that does not have the focus, splitting the window if needed. */
  async openBeside(doc: Doc): Promise<void> {
    if (!(await this.ensureLoaded(doc))) {
      toast(`Could not open ${doc.name}: the file no longer exists.`, { type: "warning" });
      return;
    }
    if (!this.docs.includes(doc)) return;
    const pane = this.panes.find((p) => p !== this.focused) ?? this.addPane();
    if (pane.doc !== doc) this.show(pane, doc);
    this.focusPane(pane);
    pane.view.focus();
  }

  removePane(pane: Pane): void {
    const other = this.panes.find((p) => p !== pane);
    if (!other) return;
    this.clearPane(pane);
    this.panes = [other];
    this.focusPane(other);
    pane.view.destroy();
    pane.el.remove();
    this.events.emit("panes", undefined);
    this.touchSession();
    other.view.focus();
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
      if (!doc || doc !== this.focused.doc) return;
      place.docId = doc.id;
      const pos = Math.min(place.pos, this.view.state.doc.length);
      this.view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }), userEvent: "select" });
      this.view.focus();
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
      editorConfig: {},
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
    const owner = this.panes.find((p) => p.doc === doc && !p.mirror);
    if (owner) {
      owner.view.dispatch(spec);
      // Text and bookmarks reach a second view on their own; its configuration does not.
      const effects = ([spec.effects ?? []] as (StateEffect<unknown> | readonly StateEffect<unknown>[])[]).flat().filter((e) => !isBookmarkEffect(e));
      if (effects.length) this.twinOf(owner)?.view.dispatch({ effects });
    } else {
      const tr = doc.state.update(spec);
      doc.state = tr.state;
      if (tr.docChanged) this.trail.edited(doc.id, tr.changes, (pos) => tr.state.doc.lineAt(pos).number);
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
    for (const { doc, view } of this.panes) {
      if (!doc) view.dispatch({ effects: settingsEffects(settings.value, { indentSize: 4, insertSpaces: true, large: true, readOnly: true }, dark) });
      view.requestMeasure();
    }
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
      !this.panes.some((p) => p !== this.focused && p.doc === current) &&
      !current.path &&
      !current.dirty &&
      current.kind === "file" &&
      current.state?.doc.length === 0 &&
      bookmarkLines(current.state).length === 0;
    if (pristine && doc.path) {
      this.docs.splice(index, 1, doc);
      if (this.focused.doc === current) this.focused.doc = null;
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
    // A document that is already visible is brought to the front where it is.
    const visible = this.focused.doc === doc ? this.focused : this.panes.find((p) => p.doc === doc);
    if (visible) {
      this.focusPane(visible);
      if (this.active !== doc) {
        this.active = doc;
        this.events.emit("active", doc);
      }
      if (focus) visible.view.focus();
      return;
    }
    const pane = this.focused;
    this.active = doc;
    this.events.emit("active", doc);
    const loaded = await this.ensureLoaded(doc);
    // It may have been closed meanwhile.
    if (!loaded && this.docs.includes(doc)) {
      toast(`${doc.name} was not restored: the file no longer exists.`, { type: "warning" });
      await this.close(doc, { force: true });
    }
    if (!this.docs.includes(doc)) return this.refillPane(pane, 0);
    if (this.focused === pane && this.active === doc) {
      this.present(pane, doc, focus);
    } else if (this.panes.includes(pane) && !pane.doc && !(pane === this.focused && this.active)) {
      // The focus moved meanwhile, but this pane still has nothing to show.
      if (this.panes.some((p) => p.doc === doc)) await this.refillPane(pane, 0);
      else this.present(pane, doc, focus);
    }
  }

  /** Shows a loaded document in a pane and makes it the active one if that pane has the focus. */
  private present(pane: Pane, doc: Doc, focus: boolean): void {
    this.show(pane, doc);
    if (pane === this.focused) {
      if (pane.mirror) this.takeOver(pane);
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
    const restore = doc.restore ?? { cursor: 0, hasBackup: false };
    const { eol, metaDirty } = doc;
    const backup = restore.hasBackup ? await backend.loadState(backupKey(doc.id)).catch(() => null) : null;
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
    if (doc !== this.focused.doc) return;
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
    const docs = this.docs.filter((d) => d === this.active || !this.panes.some((p) => p !== this.focused && p.doc === d));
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

  async save(doc: Doc, options: SaveOptions = {}): Promise<boolean> {
    if (doc.saving) return false;
    doc.saving = true;
    try {
      const saved = await this.saveNow(doc, options);
      // For what was typed meanwhile: an automatic save that came due during this one was skipped.
      if (saved && doc.dirty) this.scheduleAutoSave(doc);
      return saved;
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
      const moved = !samePath(doc.path, path);
      // The rules of another folder only become the document's own once it has been written there.
      const editorConfig = moved ? await this.readEditorConfig(path) : doc.editorConfig;
      const { eol, encoding: name, bom } = doc.path ? doc : this.newFileFormat(doc, editorConfig);
      const { doc: before } = doc.state!;
      const eolBefore = doc.eol;
      // Like the rules, the tidied text is only taken over once it has been written.
      const tidy = options.auto || doc.large ? null : doc.state!.changes(this.tidyingChanges(doc.state!, editorConfig));
      const written = tidy ? tidy.apply(before) : before;
      const text = written.sliceString(0, undefined, eol === "crlf" ? "\r\n" : "\n");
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
      doc.metaDirty = doc.eol !== eolBefore && doc.eol !== eol;
      if (!doc.metaDirty) doc.eol = eol;
      // With edits made in the meantime, tidying waits for the next save.
      if (tidy && !tidy.empty && doc.state!.doc.eq(before)) this.applyTransaction(doc, { changes: tidy });
      doc.dirty = doc.metaDirty || !doc.state!.doc.eq(written);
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
    this.replaceText(doc, file.text.includes("\r") ? file.text.replace(/\r\n?/g, "\n") : file.text);
    doc.saved = doc.state!.doc;
    doc.metaDirty = false;
    doc.dirty = false;
    void backend.deleteState(backupKey(doc.id)).catch(() => {});
    this.events.emit("doc", doc);
    this.events.emit("tabs", undefined);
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
    const showing = this.panes.filter((p) => p.doc === doc);
    for (const pane of showing) {
      pane.doc = null;
      pane.mirror = false;
      closeCompletion(pane.view);
      // Read-only, as nothing would keep what is typed before the next document is there.
      pane.view.setState(this.emptyState);
    }
    this.events.emit("tabs", undefined);
    const wasActive = this.active === doc;
    for (const pane of showing) await this.refillPane(pane, index);
    if (wasActive && this.active === doc) {
      // It was closed before it was ever shown.
      this.active = this.focused.doc;
      if (this.active) this.events.emit("active", this.active);
      else await this.refillPane(this.focused, index);
    }
    this.touchSession();
    return true;
  }

  /** Finds something to show in a pane whose document was closed, or ends the split. */
  private async refillPane(pane: Pane, index: number): Promise<void> {
    // Something else may have been opened here, or be on its way.
    const taken = () =>
      !this.panes.includes(pane) || !!pane.doc || (pane === this.focused && !!this.active && this.docs.includes(this.active));
    if (taken()) return;
    const hidden = (d: Doc | undefined): d is Doc => !!d && !this.panes.some((p) => p.doc === d);
    const next = [this.docs[index], this.docs[index - 1], ...this.docs].find(hidden);
    if (pane === this.focused && next) return this.activate(next);
    const loaded = next && (await this.ensureLoaded(next));
    if (taken()) return;
    if (loaded && this.docs.includes(next) && hidden(next)) {
      this.present(pane, next, false);
    } else if (this.panes.length > 1) {
      this.removePane(pane);
    } else if (!pane.doc) {
      this.active = null;
      pane.view.setState(this.emptyState);
      this.events.emit("active", null);
      this.events.emit("panes", undefined);
    }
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
    void this.refreshEditorConfig();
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
    const split =
      this.panes.length > 1
        ? { direction: this.splitDirection, focused: this.panes.indexOf(this.focused), docs: this.panes.map((p) => p.doc?.id ?? null) }
        : null;
    await backend.saveState(
      SESSION_KEY,
      JSON.stringify({ version: 1, folder: this.folder, active: this.active?.id ?? null, split, tabs, recentFiles: this.recentFiles, recentFolders: this.recentFolders, ui: this.uiState }),
    );
  }

  private async restoreSplit(data: unknown): Promise<void> {
    if (!data || typeof data !== "object") return;
    const { direction, focused, docs } = data as { direction?: unknown; focused?: unknown; docs?: unknown };
    if (!Array.isArray(docs) || (focused !== 0 && focused !== 1)) return;
    const other = this.docs.find((d) => d.id === docs[1 - focused]);
    if (!this.focused.doc || !other || !(await this.ensureLoaded(other)) || this.panes.length > 1) return;
    this.splitDirection = direction === "column" ? "column" : "row";
    this.show(this.addPane(focused === 1), other);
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
    await this.restoreSplit(data.split);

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
