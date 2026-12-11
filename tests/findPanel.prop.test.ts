import { SearchQuery } from "@codemirror/search";
import { EditorState, Text } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { allMatchesForTest, countMatchesForTest, setScopeForTest, searchScope } from "../src/editor/findPanel";

describe("findPanel property tests (historical bug c5c44fe + counterexample #4 + fast scanner)", () => {
  it("Counterexample #4: multiple scopes on the same line NEVER double-count or leak outside scope", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("foo", "bar", "baz", " ", "  ", "\n", "foobar"), { minLength: 5, maxLength: 40 }),
        fc.constantFrom("foo", "bar", "baz", "ba"),
        (tokens, needle) => {
          const text = tokens.join("");
          let state = EditorState.create({ doc: Text.of(text.split("\n")), extensions: [searchScope] });
          const len = state.doc.length;
          if (len < 6) return;

          // Create 2 or 3 non-overlapping scopes (often on the SAME line!)
          const r1End = Math.min(len, Math.max(1, Math.floor(len / 3)));
          const r2Start = Math.min(len, r1End + 1);
          const r2End = Math.min(len, Math.max(r2Start, Math.floor((2 * len) / 3)));
          const r3Start = Math.min(len, r2End + 1);
          const ranges = [
            { from: 0, to: r1End },
            { from: r2Start, to: r2End },
            { from: r3Start, to: len },
          ].filter((r) => r.to > r.from);

          state = state.update({ effects: setScopeForTest(ranges) }).state;
          const query = new SearchQuery({ search: needle, caseSensitive: true });
          const matches = allMatchesForTest(state, query);

          // Invariant 1: strictly increasing & zero duplicates
          for (let i = 1; i < matches.length; i++) {
            expect(matches[i].from).toBeGreaterThanOrEqual(matches[i - 1].to);
          }
          // Invariant 2: every match lies strictly inside one of the scope ranges
          for (const m of matches) {
            expect(ranges.some((r) => r.from <= m.from && m.to <= r.to)).toBe(true);
            expect(state.sliceDoc(m.from, m.to)).toBe(needle);
          }
          // Invariant 3: exact match count against naive per-range indexOf oracle
          let expected = 0;
          for (const r of ranges) {
            const sub = state.sliceDoc(r.from, r.to);
            let idx = 0;
            while ((idx = sub.indexOf(needle, idx)) >= 0) {
              expected++;
              idx += needle.length;
            }
          }
          expect(matches.length).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("fast match scanner & cached counter match CodeMirror SearchCursor across literal/case/wholeWord/regex", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("Alpha", "alpha", "ALPHA", "beta_1", "gamma", " ", "_", "\n", "123"), { minLength: 4, maxLength: 60 }),
        fc.constantFrom("alpha", "Alpha", "beta", "\\w+_\\d"),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (tokens, rawSearch, caseSensitive, wholeWord, regexp) => {
          const search = !regexp && rawSearch.includes("\\") ? "alpha" : rawSearch;
          const doc = Text.of(tokens.join("").split("\n"));
          const state = EditorState.create({ doc, extensions: [searchScope] });
          const query = new SearchQuery({ search, caseSensitive, wholeWord, regexp });

          // Reference from CM6 SearchCursor
          const ref: { from: number; to: number }[] = [];
          const cur = query.getCursor(state);
          for (let r = cur.next(); !r.done; r = cur.next()) {
            if (r.value.to > r.value.from) ref.push({ from: r.value.from, to: r.value.to });
          }

          const fast = allMatchesForTest(state, query);
          expect(fast).toEqual(ref);

          // Check current-match index lookup at a random match
          if (ref.length > 0) {
            const pick = ref[Math.floor(ref.length / 2)];
            const counted = countMatchesForTest(state, query, pick.from, pick.to);
            expect(counted.total).toBe(ref.length);
            expect(counted.current).toBe(Math.floor(ref.length / 2) + 1);
          }
        },
      ),
      { numRuns: 250 },
    );
  });
});
