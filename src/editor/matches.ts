// All matches of a search, for counting and listing them. Find Next goes through
// CodeMirror's own cursor, which is exact but slow: it also matches é written as two
// characters, or full-width letters. Here plain text is scanned natively, and the
// cursor is only asked about the lines that need it. Both have to agree.

import { SearchQuery } from "@codemirror/search";
import { CharCategory, StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

export interface Matches {
  froms: Int32Array;
  tos: Int32Array;
  /** There are more, but nobody counts that far. */
  capped: boolean;
}

export const COUNT_LIMIT = 9999;

// ---- search in selection ----------------------------------------------------

export const setScope = StateEffect.define<readonly { from: number; to: number }[] | null>();
const scopeMark = Decoration.mark({ class: "cm-searchScope" });

export const searchScope = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setScope)) {
        const ranges = (effect.value ?? []).filter((r) => r.to > r.from);
        value = ranges.length ? Decoration.set(ranges.map((r) => scopeMark.range(r.from, r.to)), true) : Decoration.none;
      }
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const hasScope = (state: EditorState): boolean => (state.field(searchScope, false)?.size ?? 0) > 0;

function inScope(_match: string, state: EditorState, from: number, to: number): boolean {
  let inside = false;
  state.field(searchScope, false)?.between(from, to, (start, end) => {
    if (start <= from && end >= to) inside = true;
  });
  return inside;
}

/** The only place queries are made. Text is searched for as it stands: `C:\new` does not contain a line break. */
export const makeQuery = (q: Pick<SearchQuery, "search" | "replace" | "caseSensitive" | "wholeWord" | "regexp">, scoped: boolean): SearchQuery =>
  new SearchQuery({
    search: q.search,
    replace: q.replace,
    caseSensitive: q.caseSensitive,
    wholeWord: q.wholeWord,
    regexp: q.regexp,
    literal: !q.regexp,
    test: scoped ? inScope : undefined,
  });

// ---- scanning ---------------------------------------------------------------

const NOT_ASCII = /[^\x00-\x7f]/;
/** What makes CodeMirror match across lines. */
const SPANS_LINES = /\\[sWDnr]|\n|\r|\[\^/;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\" };

class Scan {
  readonly froms: number[] = [];
  readonly tos: number[] = [];
  capped = false;
  private readonly isWord: (from: number, to: number) => boolean;

  constructor(
    private readonly state: EditorState,
    private readonly query: SearchQuery,
    private readonly limit: number,
  ) {
    const { doc } = state;
    const category = state.charCategorizer(state.selection.main.head);
    const word = (from: number, to: number) => category(doc.sliceString(Math.max(0, from), Math.min(doc.length, to))) === CharCategory.Word;
    const edge = (pos: number) => !word(pos - 1, pos) || !word(pos, pos + 1);
    this.isWord = query.wholeWord ? (from, to) => edge(from) && edge(to) : () => true;
  }

  /** Notes a match. Returns false if it does not count. */
  private add(from: number, to: number): boolean {
    if (!this.isWord(from, to)) return false;
    if (this.froms.length >= this.limit) this.capped = true;
    else {
      this.froms.push(from);
      this.tos.push(to);
    }
    return true;
  }

  private withCursor(from: number, to: number): void {
    const cursor = this.query.getCursor(this.state, from, to);
    for (let r = cursor.next(); !r.done && !this.capped; r = cursor.next()) {
      if (r.value.to > r.value.from) this.add(r.value.from, r.value.to);
    }
  }

  literal(from: number, to: number): void {
    const { search, literal, caseSensitive } = this.query;
    const needle = literal ? search : search.replace(/\\([nrt\\])/g, (_, c: string) => ESCAPES[c]);
    const fold = (s: string) => (caseSensitive ? s : s.toLowerCase());
    const normal = (s: string) => fold(s.normalize("NFKD")).replace(/ς/g, "σ");
    const plain = !NOT_ASCII.test(needle);
    const key = fold(needle);
    const normalKey = normal(needle);

    const scan = (text: string, base: number): void => {
      if (plain && !NOT_ASCII.test(text)) {
        const hay = fold(text);
        for (let i = hay.indexOf(key); i >= 0 && !this.capped; ) {
          i = hay.indexOf(key, i + (this.add(base + i, base + i + key.length) ? key.length : 1));
        }
      } else if (text.includes("\n") && !needle.includes("\n")) {
        for (let start = 0; start <= text.length && !this.capped; ) {
          const end = text.indexOf("\n", start);
          const stop = end < 0 ? text.length : end;
          scan(text.slice(start, stop), base + start);
          start = stop + 1;
        }
      } else if (normal(text).includes(normalKey)) {
        this.withCursor(base, base + text.length);
      }
    };
    scan(this.state.sliceDoc(from, to), from);
  }

  regexp(from: number, to: number): void {
    const { doc } = this.state;
    const { search, caseSensitive } = this.query;
    // From the start of the line, so that ^ means the same as outside a selection.
    const start = doc.lineAt(from).from;
    const text = doc.sliceString(start, doc.lineAt(to).to);
    const pattern = new RegExp(search, caseSensitive ? "gmu" : "gimu");
    const spans = SPANS_LINES.test(search);
    const known = this.froms.length;
    for (let m = pattern.exec(text); m && !this.capped; m = pattern.exec(text)) {
      if (!m[0]) pattern.lastIndex++;
      else if (!spans && m[0].includes("\n")) {
        this.froms.length = this.tos.length = known;
        this.capped = false;
        return this.withCursor(from, to);
      } else {
        const at = start + m.index;
        if (at + m[0].length > to) break;
        if (at >= from) this.add(at, at + m[0].length);
      }
    }
  }
}

/** Every match in the document, or in the selected scope if there is one, in order. */
export function findMatches(state: EditorState, query: SearchQuery, limit = COUNT_LIMIT): Matches {
  const scan = new Scan(state, query, limit);
  if (query.search && query.valid) {
    const ranges: [number, number][] = [];
    state.field(searchScope, false)?.between(0, state.doc.length, (from, to) => void ranges.push([from, to]));
    for (const [from, to] of ranges.length ? ranges : [[0, state.doc.length]]) {
      if (query.regexp) scan.regexp(from, to);
      else scan.literal(from, to);
      if (scan.capped) break;
    }
  }
  return { froms: Int32Array.from(scan.froms), tos: Int32Array.from(scan.tos), capped: scan.capped };
}

/** Which match, counted from 1, is exactly this range. 0 if none is. */
export function matchNumber({ froms, tos }: Matches, from: number, to: number): number {
  let low = 0;
  let high = froms.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (froms[mid] < from) low = mid + 1;
    else if (froms[mid] > from) high = mid - 1;
    else return tos[mid] === to ? mid + 1 : 0;
  }
  return 0;
}
