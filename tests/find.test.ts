import { SearchQuery } from "@codemirror/search";
import { EditorState, Text } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { findMatches, makeQuery, matchNumber, searchScope, setScope } from "../src/editor/matches";

const counted = (state: EditorState, query: SearchQuery) => {
  const { froms, tos } = findMatches(state, query);
  return Array.from(froms, (from, i) => ({ from, to: tos[i] }));
};
const stateOf = (doc: string) => EditorState.create({ doc, extensions: [searchScope] });
/** What F3 steps through. */
const stepped = (state: EditorState, query: SearchQuery) => {
  const out: { from: number; to: number }[] = [];
  const cursor = query.getCursor(state);
  for (let r = cursor.next(); !r.done; r = cursor.next()) if (r.value.to > r.value.from) out.push({ from: r.value.from, to: r.value.to });
  return out;
};

describe("the match count agrees with what Find Next finds", () => {
  it("for whole words next to letters outside ASCII", () => {
    const state = stateOf("caf café");
    const query = new SearchQuery({ search: "caf", caseSensitive: true, wholeWord: true });
    expect(counted(state, query)).toEqual(stepped(state, query));
  });
  it("for whole words that begin or end with punctuation", () => {
    const state = stateOf("call (foo) now, $x = 1");
    for (const search of ["(foo)", "$x"]) {
      const query = new SearchQuery({ search, wholeWord: true });
      expect(counted(state, query)).toEqual(stepped(state, query));
      expect(stepped(state, query)).toHaveLength(1);
    }
  });
  it("for text that contains a backslash", () => {
    const state = stateOf("cd C:\\new\\table");
    const query = new SearchQuery({ search: "C:\\new" });
    expect(counted(state, query)).toEqual(stepped(state, query));
  });
  it("property: for any mix of words, case and punctuation", () => {
    const word = fc.constantFrom("é", "e", "e\u0301", "a", "A", "ａ", "Σ", "ς", "σ", "ﬁ", "f", "i", "_", "1", "(", ")", "$", ".", "…", " ", "\u00a0", "-", "ñu", "中", "\n");
    fc.assert(
      fc.property(fc.array(word, { maxLength: 40 }), fc.array(word, { minLength: 1, maxLength: 3 }), fc.boolean(), fc.boolean(), (doc, search, caseSensitive, wholeWord) => {
        const state = stateOf(doc.join(""));
        const query = new SearchQuery({ search: search.join(""), caseSensitive, wholeWord });
        expect(counted(state, query)).toEqual(stepped(state, query));
      }),
      { numRuns: 1500 },
    );
  });
});

describe("searching in the selection", () => {
  it("takes ^ for the start of a line, not of the selection", () => {
    const state = stateOf("foo foo\nfoo").update({ effects: setScope.of([{ from: 4, to: 11 }]) }).state;
    const query = makeQuery({ search: "^foo", replace: "", caseSensitive: true, wholeWord: false, regexp: true }, true);
    expect(counted(state, query)).toEqual([{ from: 8, to: 11 }]);
    expect(counted(state, query)).toEqual(stepped(state, query));
  });
  it("searches for a path as it is written", () => {
    const state = stateOf("cd C:\\new\\table");
    const query = makeQuery({ search: "C:\\new", replace: "", caseSensitive: false, wholeWord: false, regexp: false }, false);
    expect(stepped(state, query)).toEqual([{ from: 3, to: 9 }]);
  });
  it("property: several scopes on the same line NEVER double-count or leak outside scope", () => {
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

          state = state.update({ effects: setScope.of(ranges) }).state;
          const query = new SearchQuery({ search: needle, caseSensitive: true });
          const matches = counted(state, query);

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

  it("property: agrees with Find Next for patterns too, and knows which match is selected", () => {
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

          const fast = counted(state, query);
          expect(fast).toEqual(ref);

          // Check current-match index lookup at a random match
          if (ref.length > 0) {
            const pick = ref[Math.floor(ref.length / 2)];
            expect(matchNumber(findMatches(state, query), pick.from, pick.to)).toBe(Math.floor(ref.length / 2) + 1);
          }
        },
      ),
      { numRuns: 250 },
    );
  });
});
