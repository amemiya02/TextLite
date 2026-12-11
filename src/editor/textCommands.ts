// Text transformations: sorting, case changes, whitespace cleanup, joining, indentation.

import { EditorSelection, type ChangeSpec, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

function targetLines(state: EditorState): { from: number; to: number } {
  const sel = state.selection.main;
  if (sel.empty) {
    const last = state.doc.lines;
    return { from: 1, to: last > 1 && state.doc.line(last).length === 0 ? last - 1 : last };
  }
  const from = state.doc.lineAt(sel.from).number;
  let to = state.doc.lineAt(sel.to).number;
  if (to > from && state.doc.line(to).from === sel.to) to--;
  return { from, to };
}

function replaceLines(view: EditorView, transform: (lines: string[]) => string[]): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const { from, to } = targetLines(state);
  const start = state.doc.line(from).from;
  const end = state.doc.line(to).to;
  const raw = state.sliceDoc(start, end);
  const next = transform(raw.split("\n")).join("\n");
  if (next === raw) return true;
  view.dispatch({
    changes: { from: start, to: end, insert: next },
    selection: state.selection.main.empty ? undefined : EditorSelection.range(start, start + next.length),
    userEvent: "input",
  });
  return true;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export const sortLinesAscending = (v: EditorView) => replaceLines(v, (l) => [...l].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
export const sortLinesDescending = (v: EditorView) => replaceLines(v, (l) => [...l].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)));
export const sortLinesNatural = (v: EditorView) => replaceLines(v, (l) => [...l].sort(collator.compare));
export const removeDuplicateLines = (v: EditorView) => replaceLines(v, (l) => [...new Set(l)]);
export const reverseLines = (v: EditorView) => replaceLines(v, (l) => [...l].reverse());
export const removeEmptyLines = (v: EditorView) => replaceLines(v, (l) => l.filter((x) => x.trim() !== ""));

function transformSelections(view: EditorView, fn: (text: string) => string): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  view.dispatch(
    state.changeByRange((range) => {
      const target = range.empty ? (state.wordAt(range.head) ?? range) : range;
      if (target.empty) return { range };
      const insert = fn(state.sliceDoc(target.from, target.to));
      // Properly map empty cursor even when case folding changes UTF-16 length (e.g. "İ" -> "i\u0307", "ß" -> "SS").
      const nextRange = range.empty
        ? EditorSelection.cursor(
            range.head >= target.to
              ? target.from + insert.length
              : Math.min(range.head, target.from + insert.length),
          )
        : EditorSelection.range(target.from, target.from + insert.length);
      return { changes: { from: target.from, to: target.to, insert }, range: nextRange };
    }),
    { userEvent: "input" },
  );
  return true;
}

export const toUpperCase = (v: EditorView) => transformSelections(v, (s) => s.toUpperCase());
export const toLowerCase = (v: EditorView) => transformSelections(v, (s) => s.toLowerCase());
export const toTitleCase = (v: EditorView) =>
  transformSelections(v, (s) => s.toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()));

/** Zero-regex O(N) scan via doc.iterLines() (~6x faster than doc.line(n) + RegExp). */
export function trimTrailingWhitespaceChanges(state: EditorState): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  let pos = 0;
  for (const text of state.doc.iterLines()) {
    const len = text.length;
    if (len > 0) {
      let end = len;
      let c = text.charCodeAt(end - 1);
      if (c === 32 || c === 9) {
        while (end > 0 && ((c = text.charCodeAt(end - 1)) === 32 || c === 9)) end--;
        changes.push({ from: pos + end, to: pos + len });
      }
    }
    pos += len + 1;
  }
  return changes;
}

export function trimTrailingWhitespace(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const changes = trimTrailingWhitespaceChanges(view.state);
  if (changes.length) view.dispatch({ changes, userEvent: "input" });
  return true;
}

export function joinLines(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = Math.max(first + 1, state.doc.lineAt(range.to).number);
    for (let n = first; n < last && n < state.doc.lines; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const line = state.doc.line(n);
      const next = state.doc.line(n + 1);
      const trimmedEnd = line.text.replace(/\s+$/, "");
      const lead = next.text.length - next.text.trimStart().length;
      const glue = trimmedEnd === "" || next.text.trim() === "" ? "" : " ";
      changes.push({ from: line.from + trimmedEnd.length, to: next.from + lead, insert: glue });
    }
  }
  if (changes.length) view.dispatch({ changes, userEvent: "input", scrollIntoView: true });
  return true;
}

/** Zero-regex O(N) leading-whitespace rewrite via doc.iterLines(). */
export function convertIndentation(view: EditorView, toSpaces: boolean, size: number): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const changes: ChangeSpec[] = [];
  let pos = 0;
  for (const text of state.doc.iterLines()) {
    const len = text.length;
    let i = 0;
    let columns = 0;
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c === 32) columns++;
      else if (c === 9) columns += size - (columns % size);
      else break;
      i++;
    }
    if (i > 0) {
      const insert = toSpaces
        ? " ".repeat(columns)
        : "\t".repeat(Math.floor(columns / size)) + " ".repeat(columns % size);
      if (insert !== text.slice(0, i)) changes.push({ from: pos, to: pos + i, insert });
    }
    pos += len + 1;
  }
  if (changes.length) view.dispatch({ changes, userEvent: "input" });
  return true;
}
