// CodeMirror configuration. Colours come from CSS variables (see themes.css),
// so switching themes never rebuilds editor state.

import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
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
import {
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  type StateEffect,
} from "@codemirror/state";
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
import { closeFind, createFindPanel, searchScope } from "./findPanel";

/** Per-document facts that influence editor configuration. */
export interface DocConfig {
  indentSize: number;
  insertSpaces: boolean;
  /** Large documents skip the expensive niceties. */
  large: boolean;
  readOnly: boolean;
}

export interface EditorHooks {
  onUpdate(update: ViewUpdate): void;
  onContextMenu(event: MouseEvent, view: EditorView): void;
}

export const cmp = {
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
  "&": {
    height: "100%",
    color: "var(--ed-fg)",
    backgroundColor: "var(--ed-bg)",
    fontSize: "var(--ed-font-size)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--ed-font)",
    lineHeight: "var(--ed-line-height)",
    fontVariantLigatures: "var(--ed-ligatures)",
    overflow: "auto",
  },
  ".cm-content": { caretColor: "var(--ed-caret)", padding: "6px 0" },
  ".cm-line": { padding: "0 16px 0 4px" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ed-caret)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--ed-selection)" },
  ".cm-gutters": {
    backgroundColor: "var(--ed-bg)",
    color: "var(--ed-gutter)",
    border: "none",
    userSelect: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 18px", minWidth: "3ch" },
  ".cm-foldGutter .cm-gutterElement": { width: "16px", padding: "0", cursor: "pointer" },
  ".cm-activeLine": { backgroundColor: "var(--ed-line)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ed-gutter-active)" },
  ".cm-selectionMatch": { backgroundColor: "var(--ed-match)" },
  ".cm-searchMatch": {
    backgroundColor: "var(--ed-find)",
    outline: "1px solid var(--ed-find-border)",
    borderRadius: "2px",
  },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--ed-find-current)" },
  ".cm-searchScope": { backgroundColor: "color-mix(in srgb, var(--accent) 9%, transparent)" },
  // A bookmark shows as a coloured tab at the left edge of the line-number gutter.
  ".cm-lineNumbers .cm-gutterElement.cm-bookmarkGutter": {
    color: "var(--accent)",
    fontWeight: "600",
    backgroundImage: "linear-gradient(var(--accent), var(--accent))",
    backgroundRepeat: "no-repeat",
    backgroundPosition: "5px center",
    backgroundSize: "5px 62%",
    borderRadius: "0",
  },
  // Without line numbers there is no gutter, so the line itself carries the mark.
  "&:not(:has(.cm-lineNumbers)) .cm-bookmarkLine": { boxShadow: "inset 3px 0 0 var(--accent)" },
  "&.cm-focused .cm-matchingBracket, .cm-matchingBracket": {
    backgroundColor: "var(--ed-bracket)",
    outline: "1px solid var(--ed-bracket-border)",
  },
  "&.cm-focused .cm-nonmatchingBracket, .cm-nonmatchingBracket": {
    backgroundColor: "transparent",
    color: "var(--syn-invalid)",
  },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--active)",
    border: "none",
    color: "var(--fg-muted)",
    padding: "0 6px",
    margin: "0 2px",
    borderRadius: "4px",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--bg-panel)",
    color: "var(--fg)",
    border: "1px solid var(--border-strong)",
    borderRadius: "6px",
    boxShadow: "var(--shadow)",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--ed-font)", maxHeight: "15em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "3px 10px 3px 8px", lineHeight: "1.5" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent-soft)",
    color: "var(--fg)",
  },
  ".cm-completionMatchedText": { textDecoration: "none", color: "var(--accent)", fontWeight: "600" },
  ".cm-completionDetail": { color: "var(--fg-muted)", fontStyle: "normal" },
  ".cm-panels": { backgroundColor: "transparent", color: "var(--fg)", border: "none" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-highlightSpace": {
    backgroundImage: "radial-gradient(circle at 50% 55%, var(--ed-whitespace) 18%, transparent 20%)",
  },
  ".cm-specialChar": { color: "var(--syn-invalid)" },
});

const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "var(--syn-keyword)" },
  { tag: [t.controlKeyword, t.moduleKeyword, t.definitionKeyword], color: "var(--syn-keyword)" },
  { tag: [t.name, t.deleted, t.character, t.macroName], color: "var(--syn-variable)" },
  { tag: [t.propertyName], color: "var(--syn-property)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: "var(--syn-function)" },
  { tag: [t.definition(t.function(t.variableName))], color: "var(--syn-function)" },
  { tag: [t.color, t.constant(t.name), t.standard(t.name), t.atom, t.bool, t.null], color: "var(--syn-constant)" },
  { tag: [t.typeName, t.className, t.namespace, t.changed, t.annotation, t.self], color: "var(--syn-type)" },
  { tag: [t.number, t.unit], color: "var(--syn-number)" },
  { tag: [t.operator, t.derefOperator], color: "var(--syn-operator)" },
  { tag: [t.punctuation, t.separator, t.bracket], color: "var(--syn-punctuation)" },
  { tag: [t.string, t.inserted, t.special(t.string)], color: "var(--syn-string)" },
  { tag: [t.regexp, t.escape, t.url], color: "var(--syn-regexp)" },
  { tag: [t.meta, t.processingInstruction, t.documentMeta], color: "var(--syn-meta)" },
  { tag: [t.comment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.tagName, color: "var(--syn-tag)" },
  { tag: t.attributeName, color: "var(--syn-attribute)" },
  { tag: t.attributeValue, color: "var(--syn-string)" },
  { tag: t.heading, color: "var(--syn-heading)", fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, color: "var(--syn-link)", textDecoration: "underline" },
  { tag: [t.monospace, t.contentSeparator], color: "var(--syn-constant)" },
  { tag: t.quote, color: "var(--syn-comment)" },
  { tag: t.invalid, color: "var(--syn-invalid)" },
]);

/** Tab: indent a selection, otherwise insert up to the next tab stop. */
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
      return {
        changes: { from: range.from, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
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

let base: Extension[] | null = null;

/** Extensions shared by every document; built once. */
export function initEditor(hooks: EditorHooks): void {
  base = [
    history(),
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
      // Escape closes the find bar from the text area too; otherwise it falls
      // through to the default (collapse multiple cursors).
      { key: "Escape", run: closeFind },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
    ]),
    EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
    EditorView.updateListener.of((update) => hooks.onUpdate(update)),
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
            colors: {
              light: "var(--ed-guide)",
              dark: "var(--ed-guide)",
              activeLight: "var(--ed-guide-active)",
              activeDark: "var(--ed-guide-active)",
            },
          })
        : [],
    ],
    [cmp.whitespace, s.renderWhitespace ? highlightWhitespace() : []],
    [cmp.activeLine, s.highlightActiveLine ? highlightActiveLine() : []],
    [cmp.scrollPast, s.scrollPastEnd ? scrollPastEnd() : []],
    [cmp.brackets, s.autoCloseBrackets ? closeBrackets() : []],
    [cmp.complete, s.autocomplete && rich ? autocompletion({ icons: false, maxRenderedOptions: 60 }) : []],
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

/** Effects that bring an existing state in line with the current settings. */
export function settingsEffects(s: Settings, d: DocConfig, dark: boolean): StateEffect<unknown>[] {
  return configured(s, d, dark).map(([c, ext]) => c.reconfigure(ext));
}

/** Guesses indentation style from file content; null when there is nothing to go on. */
export function detectIndent(text: string): { size: number; spaces: boolean } | null {
  const sample = text.length > 64 * 1024 ? text.slice(0, 64 * 1024) : text;
  const re = /^([ \t]+)\S/gm;
  let tabs = 0;
  let spaces = 0;
  let previous = 0;
  const deltas = new Map<number, number>();
  let m: RegExpExecArray | null;
  let seen = 0;
  while ((m = re.exec(sample)) && seen++ < 2000) {
    const indent = m[1];
    if (indent[0] === "\t") {
      tabs++;
      previous = 0;
      continue;
    }
    if (indent.includes("\t")) continue;
    spaces++;
    const delta = Math.abs(indent.length - previous);
    if (delta >= 2 && delta <= 8) deltas.set(delta, (deltas.get(delta) ?? 0) + 1);
    previous = indent.length;
  }
  if (tabs + spaces < 3) return null;
  if (tabs > spaces) return { size: 4, spaces: false };
  let best = 0;
  let bestCount = 0;
  for (const [delta, count] of deltas) {
    if (count > bestCount || (count === bestCount && delta < best)) {
      best = delta;
      bestCount = count;
    }
  }
  return best ? { size: best, spaces: true } : null;
}
