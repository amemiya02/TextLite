// What copy, cut and paste do from menus and macros: the same as CodeMirror's own
// handling of the keys, which only runs for real clipboard events.

import { EditorSelection, type EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** The lines of the last copy made without a selection. Pasted again, they become lines of their own. */
let wholeLines: string | null = null;

export function copied(state: EditorState): { text: string; ranges: { from: number; to: number }[] } {
  const selected = state.selection.ranges.filter((r) => !r.empty);
  if (selected.length) {
    wholeLines = null;
    return { text: selected.map((r) => state.sliceDoc(r.from, r.to)).join("\n"), ranges: selected };
  }
  const numbers = new Set(state.selection.ranges.map((r) => state.doc.lineAt(r.head).number));
  const lines = [...numbers].map((n) => state.doc.line(n));
  wholeLines = lines.map((line) => line.text).join("\n");
  return { text: `${wholeLines}\n`, ranges: lines.map((line) => ({ from: line.from, to: Math.min(line.to + 1, state.doc.length) })) };
}

export function pasted(state: EditorState, clip: string): TransactionSpec {
  const { ranges } = state.selection;
  const source = wholeLines != null && clip === `${wholeLines}\n` ? wholeLines : clip;
  const whole = source === wholeLines && ranges.every((r) => r.empty);
  const text = state.toText(source);
  // As many lines as cursors: one for each.
  const spread = text.lines === ranges.length;
  let next = 1;
  if (whole) {
    let last = -1;
    return state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      if (line.from === last) return { range };
      last = line.from;
      const insert = `${spread ? text.line(next++).text : source}\n`;
      return { changes: { from: line.from, insert }, range: EditorSelection.cursor(range.from + insert.length) };
    });
  }
  if (!spread) return state.replaceSelection(text);
  return state.changeByRange(({ from, to }) => {
    const insert = text.line(next++).text;
    return { changes: { from, to, insert }, range: EditorSelection.cursor(from + insert.length) };
  });
}

/** Notices copies made with the keys, so that a later paste from a menu or a macro treats them alike. */
export const clipboardObserver = EditorView.domEventObservers({
  copy: (_event, view) => void copied(view.state),
  cut: (_event, view) => void copied(view.state),
});
