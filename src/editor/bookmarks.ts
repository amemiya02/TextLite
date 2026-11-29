// Line bookmarks: kept per document, follow the text as it is edited, and are
// saved with the session.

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

/** Replaces the bookmarks with these 1-based line numbers. */
const setBookmarks = StateEffect.define<number[]>();

/** Sorted, distinct line-start positions. */
function normalise(state: EditorState, positions: Iterable<number>): number[] {
  const starts = new Set<number>();
  for (const pos of positions) starts.add(state.doc.lineAt(Math.min(Math.max(0, pos), state.doc.length)).from);
  return [...starts].sort((a, b) => a - b);
}

const sameList = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Where a bookmark at `pos` ends up after a change. Text typed at the start of
 * its line pushes it along with the line. When the text around it is replaced
 * as a block (a reload, its undo, pasting over everything, sorting lines), it
 * keeps its line number within that block instead of being swept to the end.
 */
function mapBookmark(tr: Transaction, pos: number): number {
  let inside = -1;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (fromA < pos && pos < toA) {
      const before = tr.startState.doc;
      const after = tr.state.doc;
      const offset = before.lineAt(pos).number - before.lineAt(fromA).number;
      const last = after.lineAt(toB).number;
      inside = after.line(Math.min(after.lineAt(fromB).number + offset, last)).from;
    }
  });
  return inside >= 0 ? inside : tr.changes.mapPos(pos, 1);
}

/** The bookmarked lines, as line-start positions. Keeps its identity while nothing moves. */
const bookmarkField = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    let next: readonly number[] = value;
    if (tr.docChanged && value.length) {
      next = normalise(
        tr.state,
        value.map((pos) => mapBookmark(tr, pos)),
      );
    }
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
  gutterLineClass.compute([bookmarkField], (state) => RangeSet.of(state.field(bookmarkField).map((pos) => gutterMark.range(pos)))),
  EditorView.decorations.compute([bookmarkField], (state) =>
    Decoration.set(state.field(bookmarkField).map((pos) => lineMark.range(pos))),
  ),
];

/** 1-based numbers of the bookmarked lines, in order. */
export function bookmarkLines(state: EditorState): number[] {
  return state.field(bookmarkField, false)?.map((pos) => state.doc.lineAt(pos).number) ?? [];
}

/** True when the two states do not have the same bookmarked lines. */
export function bookmarksChanged(a: EditorState, b: EditorState): boolean {
  return a.field(bookmarkField, false) !== b.field(bookmarkField, false);
}

/** Transaction effect that sets the bookmarks to these 1-based lines. */
export function withBookmarks(lines: number[]): StateEffect<number[]> {
  return setBookmarks.of(lines);
}

/** Toggles a bookmark on every line that has a cursor. */
export function toggleBookmark(view: EditorView): boolean {
  const { state } = view;
  const current = new Set(bookmarkLines(state));
  const lines = new Set(state.selection.ranges.map((r) => state.doc.lineAt(r.head).number));
  // Several cursors: bookmark them all, unless every one is bookmarked already.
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

/** Moves the cursor to the next (or previous) bookmark, wrapping around. False when there are none. */
export function gotoBookmark(view: EditorView, direction: 1 | -1): boolean {
  const { state } = view;
  const marks = state.field(bookmarkField);
  if (marks.length === 0) return false;
  const here = state.doc.lineAt(state.selection.main.head).from;
  const target =
    direction === 1
      ? (marks.find((pos) => pos > here) ?? marks[0])
      : ([...marks].reverse().find((pos) => pos < here) ?? marks[marks.length - 1]);
  view.dispatch({
    selection: EditorSelection.cursor(target),
    effects: EditorView.scrollIntoView(target, { y: "center" }),
    userEvent: "select",
  });
  return true;
}
