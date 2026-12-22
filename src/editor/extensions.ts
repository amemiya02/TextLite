// CodeMirror configuration. Colours come from CSS variables (themes.css),
// so switching themes never rebuilds editor state.

import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyField, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, search } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Prec, type Extension, type StateEffect } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  highlightWhitespace,
  keymap,
  lineNumbers,
  rectangularSelection,
  scrollPastEnd,
  type Command,
  type ViewUpdate,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { indentationMarkers } from "@replit/codemirror-indentation-markers";
import { showMinimap } from "@replit/codemirror-minimap";
import type { Settings } from "../core/settings";
import { icon } from "../core/util";
import { bookmarks } from "./bookmarks";
import { clipboardObserver } from "./clipboard";
import { closeFind, createFindPanel, searchScope } from "./findPanel";
import { isRecording, macroRecorder } from "./macros";

export interface DocConfig {
  indentSize: number;
  insertSpaces: boolean;
  large: boolean;
  readOnly: boolean;
}

export interface EditorHooks {
  onUpdate(update: ViewUpdate): void;
  onContextMenu(event: MouseEvent, view: EditorView): void;
  /** Undo and redo go through the workspace: in a split, one pane may keep the history of both. */
  undo(view: EditorView): void;
  redo(view: EditorView): void;
}

export const cmp = {
  history: new Compartment(),
  language: new Compartment(),
  indent: new Compartment(),
  wrap: new Compartment(),
  gutters: new Compartment(),
  minimap: new Compartment(),
  guides: new Compartment(),
  whitespace: new Compartment(),
  activeLine: new Compartment(),
  scrollPast: new Compartment(),
  brackets: new Compartment(),
  complete: new Compartment(),
  readOnly: new Compartment(),
  dark: new Compartment(),
};

const editorTheme = EditorView.theme({
  "&": { height: "100%", color: "var(--ed-fg)", backgroundColor: "var(--ed-bg)", fontSize: "var(--ed-font-size)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--ed-font)", lineHeight: "var(--ed-line-height)", fontVariantLigatures: "var(--ed-ligatures)", overflow: "auto" },
  ".cm-content": { caretColor: "var(--ed-caret)", padding: "8px 0" },
  ".cm-line": { padding: "0 20px 0 6px" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ed-caret)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--ed-selection)" },
  ".cm-gutters": { backgroundColor: "var(--ed-bg)", color: "var(--ed-gutter)", border: "none", userSelect: "none", paddingRight: "4px" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 20px", minWidth: "3.2ch", fontVariantNumeric: "tabular-nums" },
  ".cm-foldGutter .cm-gutterElement": { width: "16px", padding: "0", cursor: "pointer" },
  ".cm-activeLine": { backgroundColor: "var(--ed-line)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ed-gutter-active)" },
  ".cm-selectionMatch": { backgroundColor: "var(--ed-match)", borderRadius: "2px" },
  ".cm-searchMatch": { backgroundColor: "var(--ed-find)", outline: "1px solid var(--ed-find-border)", borderRadius: "3px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--ed-find-current)" },
  ".cm-searchScope": { backgroundColor: "color-mix(in srgb, var(--accent) 10%, transparent)" },
  ".cm-lineNumbers .cm-gutterElement.cm-bookmarkGutter": {
    color: "var(--accent)",
    fontWeight: "600",
    backgroundImage: "linear-gradient(var(--accent), var(--accent))",
    backgroundRepeat: "no-repeat",
    backgroundPosition: "5px center",
    backgroundSize: "4px 60%",
  },
  "&:not(:has(.cm-lineNumbers)) .cm-bookmarkLine": { boxShadow: "inset 3px 0 0 var(--accent)" },
  "&.cm-focused .cm-matchingBracket, .cm-matchingBracket": { backgroundColor: "var(--ed-bracket)", outline: "1px solid var(--ed-bracket-border)", borderRadius: "2px" },
  "&.cm-focused .cm-nonmatchingBracket, .cm-nonmatchingBracket": { backgroundColor: "transparent", color: "var(--syn-invalid)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--active)", border: "none", color: "var(--fg-muted)", padding: "0 6px", margin: "0 3px", borderRadius: "4px" },
  ".cm-tooltip": { backgroundColor: "var(--bg-panel)", color: "var(--fg)", border: "1px solid var(--border-strong)", borderRadius: "8px", boxShadow: "var(--shadow)", overflow: "hidden" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--ed-font)", maxHeight: "15em", padding: "4px" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "4px 10px", lineHeight: "1.45", borderRadius: "5px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent-soft)", color: "var(--fg)" },
  ".cm-completionMatchedText": { textDecoration: "none", color: "var(--accent)", fontWeight: "600" },
  ".cm-completionDetail": { color: "var(--fg-muted)", fontStyle: "normal" },
  ".cm-panels": { backgroundColor: "transparent", color: "var(--fg)", border: "none" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-highlightSpace": { backgroundImage: "radial-gradient(circle at 50% 55%, var(--ed-whitespace) 18%, transparent 20%)" },
  ".cm-specialChar": { color: "var(--syn-invalid)" },
});

export const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword], color: "var(--syn-keyword)" },
  { tag: [t.name, t.deleted, t.character, t.macroName], color: "var(--syn-variable)" },
  { tag: [t.propertyName], color: "var(--syn-property)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName)), t.labelName], color: "var(--syn-function)" },
  { tag: [t.color, t.constant(t.name), t.standard(t.name), t.atom, t.bool, t.null, t.monospace, t.contentSeparator], color: "var(--syn-constant)" },
  { tag: [t.typeName, t.className, t.namespace, t.changed, t.annotation, t.self], color: "var(--syn-type)" },
  { tag: [t.number, t.unit], color: "var(--syn-number)" },
  { tag: [t.operator, t.derefOperator], color: "var(--syn-operator)" },
  { tag: [t.punctuation, t.separator, t.bracket], color: "var(--syn-punctuation)" },
  { tag: [t.string, t.inserted, t.special(t.string), t.attributeValue], color: "var(--syn-string)" },
  { tag: [t.regexp, t.escape, t.url], color: "var(--syn-regexp)" },
  { tag: [t.meta, t.processingInstruction, t.documentMeta], color: "var(--syn-meta)" },
  { tag: [t.comment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.quote, color: "var(--syn-comment)" },
  { tag: t.tagName, color: "var(--syn-tag)" },
  { tag: t.attributeName, color: "var(--syn-attribute)" },
  { tag: t.heading, color: "var(--syn-heading)", fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, color: "var(--syn-link)", textDecoration: "underline" },
  { tag: t.invalid, color: "var(--syn-invalid)" },
]);

const smartTab: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  if (state.selection.ranges.some((r) => !r.empty)) return indentMore(view);
  const unit = state.facet(indentUnit);
  view.dispatch(
    state.changeByRange((range) => {
      let insert = "\t";
      if (unit !== "\t") {
        const line = state.doc.lineAt(range.from);
        let column = 0;
        for (const ch of line.text.slice(0, range.from - line.from)) {
          column += ch === "\t" ? state.tabSize - (column % state.tabSize) : 1;
        }
        insert = " ".repeat(unit.length - (column % unit.length));
      }
      return { changes: { from: range.from, insert }, range: EditorSelection.cursor(range.from + insert.length) };
    }),
    { scrollIntoView: true, userEvent: "input" },
  );
  return true;
};

const minimap = showMinimap.compute([], () => ({
  create: () => ({ dom: document.createElement("div") }),
  displayText: "blocks",
  showOverlay: "mouse-over",
}));

const foldMarkers = foldGutter({
  markerDOM(open) {
    const el = icon("chevron", 12);
    el.classList.add("fold-marker");
    if (open) el.classList.add("open");
    return el;
  },
});

const completion = autocompletion({ icons: false, maxRenderedOptions: 60 });

let base: Extension[] | null = null;

export function initEditor(hooks: EditorHooks): void {
  const undo: Command = (view) => (hooks.undo(view), true);
  const redo: Command = (view) => (hooks.redo(view), true);
  base = [
    cmp.history.of(history()),
    macroRecorder,
    clipboardObserver,
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    rectangularSelection(),
    crosshairCursor(),
    highlightSpecialChars(),
    highlightSelectionMatches({ minSelectionLength: 2 }),
    syntaxHighlighting(highlightStyle),
    search({ top: true, createPanel: createFindPanel }),
    searchScope,
    bookmarks,
    editorTheme,
    keymap.of([
      { key: "Tab", run: (view) => acceptCompletion(view) || smartTab(view), shift: indentLess },
      { key: "Escape", run: closeFind },
      { key: "Mod-z", run: undo, preventDefault: true },
      { key: "Mod-y", mac: "Mod-Shift-z", run: redo, preventDefault: true },
      { linux: "Ctrl-Shift-z", run: redo, preventDefault: true },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
    ]),
    EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
    EditorView.updateListener.of((u) => hooks.onUpdate(u)),
    // Undo from a system menu rather than from the keyboard.
    Prec.high(
      EditorView.domEventHandlers({
        beforeinput(event, view) {
          if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return false;
          event.preventDefault();
          return event.inputType === "historyUndo" ? undo(view) : redo(view);
        },
      }),
    ),
    EditorView.domEventHandlers({
      contextmenu(event, view) {
        hooks.onContextMenu(event, view);
        return true;
      },
    }),
  ];
}

function configured(s: Settings, d: DocConfig, dark: boolean): [Compartment, Extension][] {
  const rich = !d.large;
  return [
    [cmp.indent, [EditorState.tabSize.of(d.indentSize), indentUnit.of(d.insertSpaces ? " ".repeat(d.indentSize) : "\t")]],
    [cmp.wrap, s.wordWrap ? EditorView.lineWrapping : []],
    [cmp.gutters, s.lineNumbers ? [lineNumbers(), foldMarkers, highlightActiveLineGutter()] : []],
    [cmp.minimap, s.minimap && rich ? minimap : []],
    [
      cmp.guides,
      s.indentGuides && rich
        ? indentationMarkers({
            highlightActiveBlock: true,
            hideFirstIndent: true,
            thickness: 1,
            colors: { light: "var(--ed-guide)", dark: "var(--ed-guide)", activeLight: "var(--ed-guide-active)", activeDark: "var(--ed-guide-active)" },
          })
        : [],
    ],
    [cmp.whitespace, s.renderWhitespace ? highlightWhitespace() : []],
    [cmp.activeLine, s.highlightActiveLine ? highlightActiveLine() : []],
    [cmp.scrollPast, s.scrollPastEnd ? scrollPastEnd() : []],
    [cmp.brackets, s.autoCloseBrackets ? closeBrackets() : []],
    // A completion list depends on timing, which a macro cannot reproduce.
    [cmp.complete, s.autocomplete && rich && !isRecording() ? completion : []],
    [cmp.readOnly, d.readOnly ? EditorState.readOnly.of(true) : []],
    [cmp.dark, EditorView.darkTheme.of(dark)],
  ];
}

export function createState(text: string, s: Settings, d: DocConfig, dark: boolean): EditorState {
  if (!base) throw new Error("initEditor() must run first");
  return EditorState.create({
    doc: text,
    extensions: [base, cmp.language.of([]), configured(s, d, dark).map(([c, ext]) => c.of(ext))],
  });
}

/**
 * The same document for a second pane. It has no history of its own: its edits
 * are recorded by the pane that owns the document.
 */
export const mirrorState = (state: EditorState): EditorState => state.update({ effects: cmp.history.reconfigure([]) }).state;

/** An undo history that carries on from the one another pane had. */
export const historyFrom = (past: unknown): Extension => (past ? [history(), historyField.init(() => past)] : history());

/** Drops everything a hidden view replaying a macro has no use for. */
export const macroState = (state: EditorState): EditorState =>
  state.update({
    selection: EditorSelection.create(state.selection.ranges.map((r) => EditorSelection.range(r.anchor, r.head)), state.selection.mainIndex),
    effects: [cmp.minimap, cmp.guides, cmp.whitespace, cmp.complete].map((c) => c.reconfigure([])),
  }).state;

export const settingsEffects = (s: Settings, d: DocConfig, dark: boolean): StateEffect<unknown>[] =>
  configured(s, d, dark).map(([c, ext]) => c.reconfigure(ext));

/** Zero-regex charCode indentation detector over first 64 KB. */
export function detectIndent(text: string): { size: number; spaces: boolean } | null {
  const limit = Math.min(text.length, 65536);
  let tabs = 0;
  let spaces = 0;
  let prev = 0;
  let seen = 0;
  const counts = new Int32Array(9);
  let pos = 0;
  while (pos < limit && seen < 2000) {
    let i = pos;
    let hasTab = false;
    let hasSpace = false;
    while (i < limit) {
      const c = text.charCodeAt(i);
      if (c === 32) hasSpace = true;
      else if (c === 9) hasTab = true;
      else break;
      i++;
    }
    const c = i < limit ? text.charCodeAt(i) : 10;
    if (i > pos && c !== 10 && c !== 13) {
      seen++;
      if (hasTab && !hasSpace) {
        tabs++;
        prev = 0;
      } else if (hasSpace && !hasTab) {
        spaces++;
        const len = i - pos;
        const delta = Math.abs(len - prev);
        if (delta >= 2 && delta <= 8) counts[delta]++;
        prev = len;
      }
    }
    const nl = text.indexOf("\n", i);
    if (nl < 0) break;
    pos = nl + 1;
  }
  if (tabs + spaces < 3) return null;
  if (tabs > spaces) return { size: 4, spaces: false };
  let best = 0;
  let bestCount = 0;
  for (let delta = 2; delta <= 8; delta++) {
    if (counts[delta] > bestCount) {
      best = delta;
      bestCount = counts[delta];
    }
  }
  return best ? { size: best, spaces: true } : null;
}
