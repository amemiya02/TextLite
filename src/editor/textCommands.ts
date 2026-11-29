// Text transformations that CodeMirror does not ship: sorting, case changes,
// whitespace cleanup, joining lines, indentation conversion.

import { EditorSelection, type ChangeSpec, type EditorState, type Line } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** Line range covered by the selection, or the whole document if nothing is selected. */
function targetLines(state: EditorState): { from: number; to: number } {
  const sel = state.selection.main;
  if (sel.empty) {
    // Leave the empty line after a trailing newline out, so it is not sorted to the top.
    const last = state.doc.lines;
    return { from: 1, to: last > 1 && state.doc.line(last).length === 0 ? last - 1 : last };
  }
  const from = state.doc.lineAt(sel.from).number;
  let to = state.doc.lineAt(sel.to).number;
  // A selection ending at the start of a line does not include that line.
  if (to > from && state.doc.line(to).from === sel.to) to--;
  return { from, to };
}

function replaceLines(view: EditorView, transform: (lines: string[]) => string[]): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const { from, to } = targetLines(state);
  const start = state.doc.line(from).from;
  const end = state.doc.line(to).to;
  const lines = state.sliceDoc(start, end).split("\n");
  const next = transform(lines).join("\n");
  if (next === lines.join("\n")) return true;
  view.dispatch({
    changes: { from: start, to: end, insert: next },
    selection: state.selection.main.empty ? undefined : EditorSelection.range(start, start + next.length),
    userEvent: "input",
  });
  return true;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export const sortLinesAscending = (view: EditorView) =>
  replaceLines(view, (lines) => [...lines].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
export const sortLinesDescending = (view: EditorView) =>
  replaceLines(view, (lines) => [...lines].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)));
export const sortLinesNatural = (view: EditorView) =>
  replaceLines(view, (lines) => [...lines].sort(collator.compare));
export const removeDuplicateLines = (view: EditorView) => replaceLines(view, (lines) => [...new Set(lines)]);
export const reverseLines = (view: EditorView) => replaceLines(view, (lines) => [...lines].reverse());
export const removeEmptyLines = (view: EditorView) =>
  replaceLines(view, (lines) => lines.filter((l) => l.trim() !== ""));

/** Applies `fn` to each selection, or to the word under each cursor. */
function transformSelections(view: EditorView, fn: (text: string) => string): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  view.dispatch(
    state.changeByRange((range) => {
      const target = range.empty ? (state.wordAt(range.head) ?? range) : range;
      if (target.empty) return { range };
      const insert = fn(state.sliceDoc(target.from, target.to));
      return {
        changes: { from: target.from, to: target.to, insert },
        range: range.empty ? range : EditorSelection.range(target.from, target.from + insert.length),
      };
    }),
    { userEvent: "input" },
  );
  return true;
}

export const toUpperCase = (view: EditorView) => transformSelections(view, (s) => s.toUpperCase());
export const toLowerCase = (view: EditorView) => transformSelections(view, (s) => s.toLowerCase());
export const toTitleCase = (view: EditorView) =>
  transformSelections(view, (s) => s.toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()));

export function trimTrailingWhitespaceChanges(state: EditorState): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const trimmed = line.text.replace(/[ \t]+$/, "");
    if (trimmed.length !== line.length) changes.push({ from: line.from + trimmed.length, to: line.to });
  }
  return changes;
}

export function trimTrailingWhitespace(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const changes = trimTrailingWhitespaceChanges(view.state);
  if (changes.length) view.dispatch({ changes, userEvent: "input" });
  return true;
}

/** Joins each selected line with the next, collapsing the indentation between them. */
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
      const line: Line = state.doc.line(n);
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

/** Rewrites leading whitespace as tabs or as `size` spaces per level. */
export function convertIndentation(view: EditorView, toSpaces: boolean, size: number): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const changes: ChangeSpec[] = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const lead = /^[ \t]+/.exec(line.text)?.[0];
    if (!lead) continue;
    let columns = 0;
    for (const ch of lead) columns += ch === "\t" ? size - (columns % size) : 1;
    const insert = toSpaces
      ? " ".repeat(columns)
      : "\t".repeat(Math.floor(columns / size)) + " ".repeat(columns % size);
    if (insert !== lead) changes.push({ from: line.from, to: line.from + lead.length, insert });
  }
  if (changes.length) view.dispatch({ changes, userEvent: "input" });
  return true;
}
