import { Text } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { findSymbols, MAX_SYMBOLS, symbolAt } from "../src/editor/symbols";

describe("symbols property tests (historical bug c5c44fe + counterexamples #5 & #6)", () => {
  it("Counterexample #5: Markdown starting with horizontal rule --- preserves all headings; real front matter is skipped", () => {
    // Horizontal rule on line 1 (no closing ---)
    const hrDoc = Text.of(["---", "# First", "## Second", "### Third"]);
    expect(findSymbols(hrDoc, "Markdown").map((s) => s.name)).toEqual(["First", "Second", "Third"]);

    // Real YAML front matter with closing ---
    const fmDoc = Text.of(["---", "# yaml comment", "title: Hello", "---", "# Real Title"]);
    expect(findSymbols(fmDoc, "Markdown").map((s) => s.name)).toEqual(["Real Title"]);

    // Property: arbitrary number of headings after an unclosed leading "---" are all found
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,20}$/).map((s) => s.trim()).filter(Boolean), { minLength: 1, maxLength: 15 }),
        (titles) => {
          const doc = Text.of(["---", "", ...titles.map((t) => `# ${t}`)]);
          expect(findSymbols(doc, "Markdown").map((s) => s.name)).toEqual(titles);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("Counterexample #6: Markdown nested code fences of differing backtick counts never leak headings", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4, max: 7 }),
        fc.integer({ min: 3, max: 6 }),
        (outerLen, innerRaw) => {
          const innerLen = Math.min(innerRaw, outerLen - 1);
          const outer = "`".repeat(outerLen);
          const inner = "`".repeat(innerLen);
          const doc = Text.of([
            `${outer}markdown`,
            inner,
            "# Leaked Heading",
            inner,
            outer,
            "# Real Heading",
          ]);
          expect(findSymbols(doc, "Markdown").map((s) => s.name)).toEqual(["Real Heading"]);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("symbolAt binary search matches linear scan on all sorted symbol lists", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 10000 }), { minLength: 0, maxLength: 100 }),
        fc.integer({ min: 0, max: 10005 }),
        (rawLines, target) => {
          const sorted = [...rawLines].sort((a, b) => a - b).map((line) => ({ line }));
          let linear = -1;
          for (let i = 0; i < sorted.length; i++) {
            if (sorted[i].line <= target) linear = i;
            else break;
          }
          expect(symbolAt(sorted, target)).toBe(linear);
        },
      ),
      { numRuns: 400 },
    );
  });

  it("findSymbols always returns valid in-bounds positions and deterministic cached results", () => {
    const langs = ["TypeScript", "Rust", "Python", "C++", "Go", "Markdown", "SQL", "CSS", "Plain Text"];
    fc.assert(
      fc.property(
        fc.constantFrom(...langs),
        fc.array(
          fc.constantFrom(
            "export function alpha(x: number) {",
            "export class Beta {",
            "  async run() {",
            "pub fn gamma() -> i32 {",
            "def delta():",
            "class Epsilon:",
            "func zeta() {}",
            "CREATE TABLE users (id INT);",
            "# Heading One",
            "const x = 1 + 2;",
            "  if (x > 0) {",
          ),
          { minLength: 1, maxLength: 60 },
        ),
        (lang, lines) => {
          const doc = Text.of(lines);
          const syms = findSymbols(doc, lang);
          const syms2 = findSymbols(doc, lang); // cache hit
          expect(syms2).toEqual(syms);
          expect(syms.length).toBeLessThanOrEqual(MAX_SYMBOLS);
          for (const s of syms) {
            expect(s.line).toBeGreaterThanOrEqual(1);
            expect(s.line).toBeLessThanOrEqual(doc.lines);
            const lineText = doc.line(s.line).text;
            expect(s.col).toBeGreaterThanOrEqual(0);
            expect(s.col + s.length).toBeLessThanOrEqual(lineText.length);
            expect(s.name.length).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
