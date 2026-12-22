// Line bookmarks: kept per document, follow edits in O(B + C), and survive reloads + undo.

import {
  EditorSelection,
  RangeSet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutterLineClass } from "@codemirror/view";

const setBookmarks = StateEffect.define<number[]>();

function normalise(state: EditorState, positions: Iterable<number>): number[] {
  const starts = new Set<number>();
  for (const pos of positions) starts.add(state.doc.lineAt(Math.min(Math.max(0, pos), state.doc.length)).from);
  return [...starts].sort((a, b) => a - b);
}

const sameList = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Single-pass O(B + C) bookmark mapper across sorted bookmarks and changed ranges.
 * Untouched bookmarks shift by O(1) delta; interior bookmarks in a replaced block
 * keep their relative line offset so reloads and their undo preserve bookmarks.
 */
function mapBookmarks(tr: Transaction, value: readonly number[]): number[] {
  const before = tr.startState.doc;
  const after = tr.state.doc;
  const out: number[] = [];
  let bi = 0;
  let delta = 0;
  let prevToA = -1;
  let lastAdded = -1;

  const push = (lineFrom: number) => {
    if (lineFrom !== lastAdded) {
      out.push(lineFrom);
      lastAdded = lineFrom;
    }
  };
  const snap = (pos: number) => push(after.lineAt(Math.min(Math.max(0, pos), after.length)).from);

  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    while (bi < value.length && value[bi] < fromA) {
      const pos = value[bi++];
      if (pos === prevToA) snap(pos + delta);
      else push(pos + delta);
    }
    while (bi < value.length && (value[bi] < toA || (fromA === toA && value[bi] === fromA))) {
      const pos = value[bi++];
      if (fromA < pos && pos < toA) {
        const offset = before.lineAt(pos).number - before.lineAt(fromA).number;
        const last = after.lineAt(toB).number;
        push(after.line(Math.min(after.lineAt(fromB).number + offset, last)).from);
      } else {
        // Pure insertion at pos (fromA === toA) pushes with assoc +1 -> toB;
        // replacement starting at pos (fromA < toA) stays at fromB.
        snap(fromA === toA ? toB : fromB);
      }
    }
    delta = toB - toA;
    prevToA = toA;
  });

  while (bi < value.length) {
    const pos = value[bi++];
    if (pos === prevToA) snap(pos + delta);
    else push(pos + delta);
  }
  return out;
}

const bookmarkField = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    let next: readonly number[] = value;
    if (tr.docChanged && value.length) next = mapBookmarks(tr, value);
    for (const effect of tr.effects) {
      if (effect.is(setBookmarks)) {
        const lines = tr.state.doc.lines;
        next = normalise(
          tr.state,
          effect.value.filter((n) => Number.isInteger(n) && n >= 1 && n <= lines).map((n) => tr.state.doc.line(n).from),
        );
      }
    }
    return sameList(next, value) ? value : next;
  },
});

const gutterMark = new (class extends GutterMarker {
  elementClass = "cm-bookmarkGutter";
})();
const lineMark = Decoration.line({ class: "cm-bookmarkLine" });

export const bookmarks: Extension = [
  bookmarkField,
  gutterLineClass.compute([bookmarkField], (s) => RangeSet.of(s.field(bookmarkField).map((p) => gutterMark.range(p)))),
  EditorView.decorations.compute([bookmarkField], (s) => Decoration.set(s.field(bookmarkField).map((p) => lineMark.range(p)))),
];

export const bookmarkLines = (state: EditorState): number[] =>
  state.field(bookmarkField, false)?.map((pos) => state.doc.lineAt(pos).number) ?? [];

export const bookmarksChanged = (a: EditorState, b: EditorState): boolean =>
  a.field(bookmarkField, false) !== b.field(bookmarkField, false);

export const isBookmarkEffect = (effect: StateEffect<unknown>): boolean => effect.is(setBookmarks);

export const withBookmarks = (lines: number[]): StateEffect<number[]> => setBookmarks.of(lines);

export function toggleBookmark(view: EditorView): boolean {
  const { state } = view;
  const current = new Set(bookmarkLines(state));
  const lines = new Set(state.selection.ranges.map((r) => state.doc.lineAt(r.head).number));
  const remove = [...lines].every((n) => current.has(n));
  for (const n of lines) {
    if (remove) current.delete(n);
    else current.add(n);
  }
  view.dispatch({ effects: setBookmarks.of([...current]) });
  return true;
}

export function clearBookmarks(view: EditorView): boolean {
  if (bookmarkLines(view.state).length) view.dispatch({ effects: setBookmarks.of([]) });
  return true;
}

export function gotoBookmark(view: EditorView, direction: 1 | -1): boolean {
  const { state } = view;
  const marks = state.field(bookmarkField);
  if (marks.length === 0) return false;
  const here = state.doc.lineAt(state.selection.main.head).from;
  let target: number;
  if (direction === 1) {
    target = marks.find((pos) => pos > here) ?? marks[0];
  } else {
    target = marks[marks.length - 1];
    for (let i = marks.length - 1; i >= 0; i--) {
      if (marks[i] < here) {
        target = marks[i];
        break;
      }
    }
  }
  view.dispatch({
    selection: EditorSelection.cursor(target),
    effects: EditorView.scrollIntoView(target, { y: "center" }),
    userEvent: "select",
  });
  return true;
}
