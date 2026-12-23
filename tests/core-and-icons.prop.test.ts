import fs from "node:fs";
import path from "node:path";
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createWebBackend } from "../src/core/backend.web";
import { defaults, sanitize } from "../src/core/settings";
import { buildFileIndex, fuzzyPathScore, fuzzyScore, searchFileIndex } from "../src/core/fuzzy";
import { isInside, normPath, relativeTo, replacePathPrefix } from "../src/core/paths";
import { highlighted } from "../src/ui/dom";
import { convertIndentation, toLowerCase, toTitleCase, toUpperCase, trimTrailingWhitespaceChanges } from "../src/editor/textCommands";
import { fileIcon, iconForName, loadFileIcons } from "../src/ui/fileIcons";
import { ICONS, LIGHT_ICONS } from "../src/ui/fileIcons.data";

describe("core utils, settings, icons, textCommands & web backend property tests", () => {
  it("Counterexample #2: relativeTo & replacePathPrefix handle trailing/extra slashes and Unicode case-folding", () => {
    expect(relativeTo("C:\\repo\\src\\main.ts", "C:\\repo\\\\")).toBe("src/main.ts");
    expect(relativeTo("C:\\repo\\src\\main.ts", "C:\\repo\\")).toBe("src/main.ts");
    expect(relativeTo("C:\\repo\\src\\main.ts", "C:\\repo")).toBe("src/main.ts");
    expect(replacePathPrefix("C:\\repo\\sub\\a.ts", "C:\\repo\\\\", "D:\\new")).toBe("D:\\new\\sub\\a.ts");

    // Property: for any clean relative segments joined onto a root with arbitrary trailing slashes
    const segArb = fc.stringMatching(/^[a-zA-Z0-9._-]{1,12}$/).filter((s) => s !== "." && s !== "..");
    fc.assert(
      fc.property(
        fc.array(segArb, { minLength: 1, maxLength: 3 }),
        fc.array(segArb, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 0, max: 3 }),
        (rootSegs, relSegs, extraSlashes) => {
          const root = "/" + rootSegs.join("/");
          const rootWithSlashes = root + "/".repeat(extraSlashes);
          const full = root + "/" + relSegs.join("/");
          expect(isInside(full, rootWithSlashes)).toBe(true);
          expect(relativeTo(full, rootWithSlashes)).toBe(relSegs.join("/"));
          const renamed = replacePathPrefix(full, rootWithSlashes, "/moved");
          expect(renamed).toBe("/moved/" + relSegs.join("/"));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("Counterexample #3 & Optimal DP fuzzy alignment: valid indices (including Turkish İ) and beats greedy", () => {
    const pos: number[] = [];
    const s = fuzzyScore("ts", "İndex.ts", "İndex.ts".toLowerCase(), pos);
    expect(s).toBeGreaterThan(-Infinity);
    expect(pos.map((i) => "İndex.ts"[i]).join("")).toBe("ts");

    // Optimal DP finds the consecutive word-boundary run "main" instead of greedy m..a..i..n
    const mainPos: number[] = [];
    fuzzyScore("main", "my_app/index/main.ts", "my_app/index/main.ts", mainPos);
    expect(mainPos).toEqual([13, 14, 15, 16]);

    const greedyRef = (query: string, text: string, lower: string): number => {
      let score = 0;
      let ti = 0;
      let prev = -2;
      for (const ch of query) {
        if (ch === " ") continue;
        const found = lower.indexOf(ch, ti);
        if (found < 0) return -Infinity;
        score += 1;
        if (found === prev + 1) score += 10;
        if (found === 0) score += 10;
        else if ("/\\_.-: \t".includes(text[found - 1])) score += 8;
        else if (text.length === lower.length && text[found] !== lower[found] && text[found - 1] === lower[found - 1]) score += 6;
        if (found > prev + 1 && prev >= 0) score -= Math.min((found - prev - 1) * 0.2, 3);
        prev = found;
        ti = found + 1;
      }
      return score - text.length * 0.02;
    };

    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 25 }),
        fc.string({ minLength: 1, maxLength: 6 }),
        (text, rawQuery) => {
          const q = rawQuery.toLowerCase();
          const low = text.toLowerCase();
          const positions: number[] = [];
          const score = fuzzyScore(q, text, low, positions);
          const gScore = greedyRef(q, text, low);
          if (gScore === -Infinity) {
            expect(score).toBe(-Infinity);
          } else {
            expect(score).toBeGreaterThanOrEqual(gScore - 1e-9);
            for (let i = 0; i < positions.length; i++) {
              expect(positions[i]).toBeGreaterThanOrEqual(0);
              expect(positions[i]).toBeLessThan(text.length);
              if (i > 0) expect(positions[i]).toBeGreaterThanOrEqual(positions[i - 1]);
            }
            const frag = highlighted(text, positions);
            expect(frag.textContent).toBe(text);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("searchFileIndex (bitmask + Top-K + prefix narrowing) returns EXACT same top results as brute-force sort", () => {
    const segArb = fc.stringMatching(/^[a-zA-Z0-9_-]{2,8}$/);
    const pathArb = fc.array(segArb, { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/") + ".ts");
    fc.assert(
      fc.property(
        fc.array(pathArb, { minLength: 5, maxLength: 80 }),
        fc.stringMatching(/^[a-z/]{1,5}$/),
        (files, query) => {
          const index = buildFileIndex("/root", files, false);
          const fast = searchFileIndex(index, query, 15);
          // Brute force reference
          const ref: { i: number; score: number }[] = [];
          for (let i = 0; i < files.length; i++) {
            const score = fuzzyPathScore(query, index.files[i], index.lower[i]);
            if (score > -Infinity) ref.push({ i, score });
          }
          ref.sort((a, b) => b.score - a.score || a.i - b.i);
          expect(fast).toEqual(ref.slice(0, 15).map((r) => r.i));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("Counterexample #8: settings.sanitize never leaks shared defaults.keybindings ref or prototype keys", () => {
    const a = sanitize({});
    const b = sanitize({});
    expect(a.keybindings).not.toBe(defaults.keybindings);
    expect(a.keybindings).not.toBe(b.keybindings);
    a.keybindings["x"] = "Ctrl+K";
    expect(defaults.keybindings).toEqual({});

    const protoPayload = JSON.parse('{"keybindings":{"__proto__":"Ctrl+A","constructor":"Ctrl+B","file.save":"Ctrl+S"}}');
    const clean = sanitize(protoPayload);
    expect(Object.prototype.hasOwnProperty.call(clean.keybindings, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(clean.keybindings, "constructor")).toBe(false);
    expect(clean.keybindings["file.save"]).toBe("Ctrl+S");

    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const s = sanitize(raw);
        expect(s.fontSize).toBeGreaterThanOrEqual(8);
        expect(s.fontSize).toBeLessThanOrEqual(40);
        expect(s.lineHeight).toBeGreaterThanOrEqual(1);
        expect(s.lineHeight).toBeLessThanOrEqual(3);
        expect(s.tabSize).toBeGreaterThanOrEqual(1);
        expect(s.tabSize).toBeLessThanOrEqual(16);
        expect(s.sidebarWidth).toBeGreaterThanOrEqual(150);
        expect(s.sidebarWidth).toBeLessThanOrEqual(700);
        expect(["off", "afterDelay", "onFocusChange"]).toContain(s.autoSave);
        expect(["auto", "lf", "crlf"]).toContain(s.defaultEol);
      }),
      { numRuns: 200 },
    );
  });

  it("Historical bug cc96d75: lazy file icons upgrade spans, pick longest multi-dot extension, and all SVGs are safe", async () => {
    const pendingSpan = fileIcon("Cargo.toml");
    await loadFileIcons();
    expect(pendingSpan.className).toBe("file-icon fi-rust");

    expect(iconForName("types.d.ts")).toBe("typescript-def");
    expect(iconForName("TYPES.D.TS")).toBe("typescript-def");
    expect(iconForName("Cargo.toml")).toBe("rust");
    expect(iconForName("CARGO.TOML")).toBe("rust");

    const UNSAFE = /<script|<foreignObject|<image|<use|<style|<a\b|\son[a-z]+\s*=|href\s*=|@import|javascript:|<!ENTITY/i;
    for (const [name, svg] of [...Object.entries(ICONS), ...Object.entries(LIGHT_ICONS)]) {
      expect(UNSAFE.test(svg), `unsafe SVG in ${name}`).toBe(false);
    }

    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (name) => {
        expect(iconForName(name)).toBe(iconForName(name.toUpperCase()));
      }),
      { numRuns: 200 },
    );
  });

  it("Historical bug 73c218d: src-tauri/build.rs watches icons directory and configured icons exist", () => {
    const root = path.resolve(__dirname, "..");
    const buildRs = fs.readFileSync(path.join(root, "src-tauri/build.rs"), "utf8");
    expect(buildRs).toContain("cargo:rerun-if-changed=icons");
    const conf = JSON.parse(fs.readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
    for (const rel of conf.bundle.icon as string[]) {
      const full = path.join(root, "src-tauri", rel);
      expect(fs.existsSync(full), `missing icon ${rel}`).toBe(true);
      expect(fs.statSync(full).size).toBeGreaterThan(0);
    }
  });

  it("Counterexample #9 & fast textCommands: trimTrailingWhitespace, convertIndentation, case transforms keep valid selections", () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[ \t]*[a-zA-Z0-9]*[ \t]*$/), { minLength: 1, maxLength: 30 }),
        (lines) => {
          const state = EditorState.create({ doc: Text.of(lines) });
          const changes = trimTrailingWhitespaceChanges(state);
          const next = state.update({ changes }).state.doc;
          for (let n = 1; n <= next.lines; n++) {
            expect(next.line(n).text).toBe(lines[n - 1].replace(/[ \t]+$/, ""));
          }
          // Idempotent
          expect(trimTrailingWhitespaceChanges(state.update({ changes }).state)).toEqual([]);
        },
      ),
      { numRuns: 150 },
    );

    // Length-changing Unicode case transform with empty cursor at end of word
    for (const [doc, fn, expected] of [
      ["İ", toLowerCase, "i\u0307"],
      ["ß", toUpperCase, "SS"],
      ["hello world", toTitleCase, "hello World"],
    ] as const) {
      let state = EditorState.create({ doc, selection: { anchor: doc.length } });
      fn({ state, dispatch(tr: TransactionSpec) { state = state.update(tr).state; } } as never);
      expect(state.doc.toString()).toBe(expected);
      expect(state.selection.main.head).toBeLessThanOrEqual(state.doc.length);
      if (doc === "İ") expect(state.selection.main.head).toBe(expected.length);
    }

    // convertIndentation round-trip (tabs -> spaces -> tabs)
    let st = EditorState.create({ doc: "\t\tfoo\n\t  bar\nbaz" });
    convertIndentation({ state: st, dispatch(tr: TransactionSpec) { st = st.update(tr).state; } } as never, true, 4);
    expect(st.doc.toString()).toBe("        foo\n      bar\nbaz");
    convertIndentation({ state: st, dispatch(tr: TransactionSpec) { st = st.update(tr).state; } } as never, false, 4);
    expect(st.doc.toString()).toBe("\t\tfoo\n\t  bar\nbaz");
  });

  it("backend.web: replaceInFiles skips empty matches & renamePath moves nested dirs without clobbering", async () => {
    const b = createWebBackend();
    await b.createFile("/demo/test_empty.txt");
    await b.writeFile("/demo/test_empty.txt", "abc", "UTF-8", false);
    const res = await b.replaceInFiles(
      "/demo",
      { query: "(?:xyz_never_present)*", regex: true, caseSensitive: true, wholeWord: false, include: [], exclude: [] },
      "X",
    );
    expect(res.replacements).toBe(0);
    expect((await b.readFile("/demo/test_empty.txt")).text).toBe("abc");

    await b.createDir("/demo/folderA");
    await b.createDir("/demo/folderA/nestedEmpty");
    await b.renamePath("/demo/folderA", "/demo/folderB");
    expect((await b.pathInfo("/demo/folderB/nestedEmpty")).isDir).toBe(true);
    expect((await b.pathInfo("/demo/folderA/nestedEmpty")).exists).toBe(false);
  });

  it("normPath is idempotent", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (p) => {
        expect(normPath(normPath(p))).toBe(normPath(p));
      }),
      { numRuns: 200 },
    );
  });
});
