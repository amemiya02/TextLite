import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveReference } from "../src/core/paths";
import { changedRegion } from "../src/workspace/doc";
import { formatJson } from "../src/editor/json";

const lines = fc.array(fc.string({ unit: "grapheme", maxLength: 6 }), { maxLength: 12 }).map((l) => l.join("\n"));

describe("reloading a changed file", () => {
  it("property: the changed region turns the old text into the new one and is never larger than needed", () => {
    fc.assert(
      fc.property(lines, lines, lines, lines, (head, a, b, tail) => {
        const before = head + a + tail;
        const after = head + b + tail;
        const change = changedRegion(before, after);
        if (!change) {
          expect(after).toBe(before);
          return;
        }
        expect(before.slice(0, change.from) + change.insert + before.slice(change.to)).toBe(after);
        expect(change.to - change.from).toBeLessThanOrEqual(a.length + 2);
        for (const pos of [change.from, change.to]) {
          const splitsPair = /[\ud800-\udbff]$/.test(before.slice(0, pos)) && /^[\udc00-\udfff]/.test(before.slice(pos));
          expect(splitsPair).toBe(false);
        }
      }),
    );
  });

  it("a log that grew is only appended to", () => {
    expect(changedRegion("a\nb\n", "a\nb\nc\n")).toEqual({ from: 4, to: 4, insert: "c\n" });
    expect(changedRegion("same", "same")).toBeNull();
  });
});

describe("JSON layout", () => {
  it("property: keeps the values, and formatting is stable and reversible", () => {
    fc.assert(
      fc.property(fc.json({ maxDepth: 4 }), (source) => {
        const pretty = formatJson(source, "  ");
        expect(JSON.parse(pretty)).toEqual(JSON.parse(source));
        expect(formatJson(pretty, "  ")).toBe(pretty);
        expect(formatJson(pretty, null)).toBe(formatJson(source, null));
      }),
    );
  });

  it("matches JSON.stringify for ordinary values", () => {
    const value = { a: [], b: {}, c: [1, "two, {three}", null, { d: true, e: 'quote " and \\ slash' }], f: -1.5e10 };
    expect(formatJson(JSON.stringify(value), "\t")).toBe(JSON.stringify(value, null, "\t"));
    expect(formatJson(JSON.stringify(value, null, 7), null)).toBe(JSON.stringify(value));
  });

  it("leaves long numbers, duplicate keys and escapes as written, and refuses anything else", () => {
    expect(formatJson('{ "b": 12345678901234567890, "1": 1.0, "b": "\\u00e9" }', null)).toBe('{"b":12345678901234567890,"1":1.0,"b":"\\u00e9"}');
    for (const bad of ["", "{", "// c\n1", "[1,]", "{a:1}", "1 2"]) expect(() => formatJson(bad, "  ")).toThrow();
  });
});

describe("references in Markdown files", () => {
  it("resolves local paths next to the document or from the folder", () => {
    const from = "D:\\docs\\guide\\a.md";
    expect(resolveReference("img/x.png", from, null)).toBe("D:\\docs\\guide\\img\\x.png");
    expect(resolveReference("../my%20file.md?raw=1#top", from, null)).toBe("D:\\docs\\my file.md");
    expect(resolveReference("/logo.svg", from, "D:\\docs")).toBe("D:\\docs\\logo.svg");
    expect(resolveReference("/logo.svg", from, null)).toBeNull();
    expect(resolveReference("C:/x/y.md", from, null)).toBe("C:\\x\\y.md".replace(/\\/g, "/"));
    expect(resolveReference("../../../../../x.md", from, null)).toBe("D:\\x.md");
    expect(resolveReference("b.md", "/demo/a.md", "/demo")).toBe("/demo/b.md");
    expect(resolveReference("b.md", null, "/demo")).toBeNull();
  });

  it("never reaches a network share or another scheme", () => {
    for (const ref of ["//evil/s/x.png", "\\\\evil\\s\\x.png", "%5C%5Cevil/x.png", "/%2Fevil/x.png", "file://evil/x.png", "javascript:1", "\\\\.\\pipe\\x"]) {
      expect(resolveReference(ref, "D:\\docs\\a.md", "D:\\docs"), ref).toBeNull();
    }
  });
});
