import { history, undo } from "@codemirror/commands";
import { EditorState, Text, type ChangeSpec, type Transaction } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bookmarkLines, bookmarks, withBookmarks } from "../src/editor/bookmarks";

/** Independent reference oracle matching the exact bookmark mapping contract. */
function referenceMapBookmarks(tr: Transaction, prevPositions: readonly number[]): number[] {
  const before = tr.startState.doc;
  const after = tr.state.doc;
  const starts = new Set<number>();
  for (const pos of prevPositions) {
    let inside = -1;
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      if (fromA < pos && pos < toA) {
        const offset = before.lineAt(pos).number - before.lineAt(fromA).number;
        const last = after.lineAt(toB).number;
        inside = after.line(Math.min(after.lineAt(fromB).number + offset, last)).from;
      }
    });
    const mapped = inside >= 0 ? inside : tr.changes.mapPos(pos, 1);
    starts.add(after.lineAt(Math.min(Math.max(0, mapped), after.length)).from);
  }
  return [...starts].sort((a, b) => a - b).map((p) => after.lineAt(p).number);
}

const docArb = fc.array(fc.string({ maxLength: 30 }).map((s) => s.replace(/[\r\n]/g, "x")), { minLength: 1, maxLength: 40 });

describe("bookmarks property tests (historical bug c5c44fe + O(B+C) oracle equivalence)", () => {
  it("O(B+C) bookmark mapping matches reference oracle on arbitrary single & multi-range edits", () => {
    fc.assert(
      fc.property(
        docArb,
        fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 0, maxLength: 15 }),
        fc.array(
          fc.tuple(
            fc.nat({ max: 500 }),
            fc.nat({ max: 50 }),
            fc.string({ maxLength: 25 }),
          ),
          { minLength: 1, maxLength: 8 },
        ),
        (lines, markLines, rawEdits) => {
          let state = EditorState.create({ doc: Text.of(lines), extensions: [bookmarks] });
          state = state.update({ effects: withBookmarks(markLines) }).state;
          const prevPos = bookmarkLines(state).map((n) => state.doc.line(n).from);

          // Build valid non-overlapping sorted edits
          const len = state.doc.length;
          const edits: { from: number; to: number; insert: string }[] = [];
          const sorted = rawEdits
            .map(([a, span, ins]) => {
              const from = len === 0 ? 0 : a % (len + 1);
              const to = Math.min(len, from + (span % 20));
              return { from, to, insert: ins.replace(/\r/g, "") };
            })
            .sort((x, y) => x.from - y.from || x.to - y.to);
          let cursor = -1;
          for (const e of sorted) {
            if (e.from > cursor || (e.from === cursor && e.from === e.to && edits[edits.length - 1]?.from !== e.from)) {
              edits.push(e);
              cursor = e.to;
            }
          }
          if (edits.length === 0) return;

          const tr = state.update({ changes: edits as ChangeSpec });
          const actual = bookmarkLines(tr.state);
          const expected = referenceMapBookmarks(tr, prevPos);

          expect(actual).toEqual(expected);
          // Strictly sorted, unique, in-bounds
          for (let i = 0; i < actual.length; i++) {
            expect(actual[i]).toBeGreaterThanOrEqual(1);
            expect(actual[i]).toBeLessThanOrEqual(tr.state.doc.lines);
            if (i > 0) expect(actual[i]).toBeGreaterThan(actual[i - 1]);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("Historical bug c5c44fe: bookmarks survive whole-document replacement AND its undo", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 20 }).map((s) => s.replace(/[\r\n]/g, "a")), { minLength: 3, maxLength: 25 }),
        fc.array(fc.integer({ min: 1, max: 25 }), { minLength: 1, maxLength: 8 }),
        (lines, rawMarks) => {
          let state = EditorState.create({ doc: Text.of(lines), extensions: [history(), bookmarks] });
          const validMarks = [...new Set(rawMarks.filter((n) => n >= 1 && n <= lines.length))].sort((a, b) => a - b);
          if (validMarks.length === 0) return;
          state = state.update({ effects: withBookmarks(validMarks) }).state;
          expect(bookmarkLines(state)).toEqual(validMarks);

          // Whole-document reload with same line count (modified content)
          const reloaded = lines.map((l, i) => `R${i}:${l}`).join("\n");
          state = state.update({ changes: { from: 0, to: state.doc.length, insert: reloaded } }).state;
          expect(bookmarkLines(state)).toEqual(validMarks);

          // Undo the whole-document reload
          let nextState = state;
          undo({
            state,
            dispatch(tr) {
              nextState = tr.state;
            },
          });
          expect(bookmarkLines(nextState)).toEqual(validMarks);
        },
      ),
      { numRuns: 150 },
    );
  });
});
