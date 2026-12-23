// @vitest-environment node
import { describe, expect, it } from "vitest";
import { matchGlob, parseEditorConfig, resolveEditorConfig } from "../src/core/editorconfig";

function fs(files: Record<string, string>) {
  const requested: string[] = [];
  const read = async (p: string) => {
    requested.push(p);
    return Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null;
  };
  return { read, requested };
}

const resolve = (body: string, name = "a.ts") =>
  resolveEditorConfig(`/p/${name}`, fs({ "/p/.editorconfig": body }).read);

function check(glob: string, yes: string[], no: string[]) {
  for (const p of yes) expect(matchGlob(glob, p), `${glob} should match ${p}`).toBe(true);
  for (const p of no) expect(matchGlob(glob, p), `${glob} should not match ${p}`).toBe(false);
}

describe("parser", () => {
  it("reads preamble, sections, comments, BOM and CRLF", () => {
    const file = parseEditorConfig(
      "\uFEFF; c\r\n# c\r\n ROOT = TRUE \r\nignored = 1\r\n[*]\r\n Indent_Style = Tab ;x\r\njunk\r\n=v\r\n[broken\r\nk=\r\n",
    );
    expect(file.root).toBe(true);
    // What follows a broken header belongs to no section.
    expect(file.sections).toEqual([{ glob: "*", pairs: [["indent_style", "Tab ;x"]] }]);
  });

  it("honours root only in the preamble", () => {
    expect(parseEditorConfig("[*]\nroot = true").root).toBe(false);
  });

  it("drops oversized sections without leaking their pairs", () => {
    const file = parseEditorConfig(`[a]\nx=1\n[${"b".repeat(1025)}]\ny=2\n[${"c".repeat(1024)}]\nz=3`);
    expect(file.sections.map((s) => s.pairs)).toEqual([[["x", "1"]], [["z", "3"]]]);
  });

  it("accepts a comment after a section header", () => {
    const file = parseEditorConfig("[*]\nindent_size=2\n[Makefile] # needs tabs\nindent_style=tab\n[a#b]\nx=1\n[c] junk\ny=1");
    expect(file.sections.map((s) => s.glob)).toEqual(["*", "Makefile", "a#b"]);
    expect(file.sections[0].pairs).toEqual([["indent_size", "2"]]);
    expect(file.sections[2].pairs).toEqual([["x", "1"]]);
  });

  it("bounds the number of sections and the total length of their names", () => {
    expect(parseEditorConfig("[*]\n".repeat(60_000)).sections.length).toBe(1000);
    expect(parseEditorConfig(`[${"[".repeat(1000)}]\n`.repeat(250)).sections.length).toBeLessThan(40);
    // One that is too long does not use up the room of the others.
    expect(parseEditorConfig(`[${"x".repeat(36_000)}]\na=1\n[*.ts]\nindent_size=2`).sections).toEqual([{ glob: "*.ts", pairs: [["indent_size", "2"]] }]);
  });
});

describe("glob", () => {
  it("*, ** and ?", () => {
    check("*", ["a", "d/a", ".hidden"], []);
    check("*.ts", ["a.ts", "d/e/a.ts"], ["a.tsx", "a.TS"]);
    check("a*z", ["az", "abz"], ["a/z"]);
    check("d/*", ["d/a"], ["d/e/a", "x/d/a", "d"]);
    check("d/**", ["d/a", "d/e/a"], ["x/d/a"]);
    check("a**z", ["az", "a/b/z"], ["a/b"]);
    check("?.c", ["a.c", "\u{1F600}.c"], ["ab.c", ".c"]);
    check("a?b", ["axb"], ["a/b"]);
  });

  it("/**/ and leading **/ match zero or more directories", () => {
    check("a/**/z.c", ["a/z.c", "a/b/z.c", "a/b/c/z.c"], ["az.c", "a/bz.c", "x/a/z.c"]);
    check("a/**/**/z", ["a/z", "a/b/z"], ["az"]);
    check("**/foo", ["foo", "a/b/foo"], ["afoo"]);
  });

  it("anchors globs containing a slash", () => {
    check("/a.c", ["a.c"], ["d/a.c"]);
    check("s/*.c", ["s/a.c"], ["x/s/a.c", "a.c"]);
    check("/s/*.c", ["s/a.c"], ["x/s/a.c"]);
    check("s/", [], ["s", "s/a"]);
  });

  it("classes", () => {
    check("[ab].c", ["a.c", "b.c"], ["c.c", "ab.c"]);
    check("[!ab].c", ["c.c"], ["a.c", "b.c"]);
    check("[ab*{1..2}]", ["a", "*", "{", ".", "2"], ["c", "3"]);
    // The specification only lists characters; every implementation also reads this as a range.
    check("[a-c]", ["a", "b", "c"], ["-", "d"]);
    check("[!a-c]", ["d", "-"], ["a", "b"]);
    check("[-a]", ["-", "a"], ["b"]);
    check("[a-]", ["-", "a"], ["b"]);
    check("[\\]a]", ["]", "a"], ["\\"]);
    check("x[!a]y", ["xby"], ["x/y"]);
    check("ab[/]c", ["ab[/]c"], ["ab/c"]);
    check("[abc", ["[abc"], ["a"]);
    check("[]", ["[]"], ["a"]);
  });

  it("alternation", () => {
    check("*.{js,ts}", ["a.js", "d/a.ts"], ["a.cs", "a.{js,ts}"]);
    check("{a,b{c,d{e,f}}}", ["a", "bc", "bde", "bdf"], ["b", "bd", "ae"]);
    check("a{b,c,}.py", ["a.py", "ab.py", "ac.py"], ["ad.py"]);
    check("{a\\,b,cd}", ["a,b", "cd"], ["a", "b"]);
    check("{d,e}/*.c", ["d/a.c", "e/a.c"], ["x/d/a.c", "a.c"]);
    check("{single}.b", ["{single}.b"], ["single.b"]);
    check("{}", ["{}"], [""]);
    check("{*}", ["{a}"], ["a"]);
  });

  it("treats unmatched braces as text", () => {
    check("{.f", ["{.f"], [".f"]);
    check("{},b}.h", ["{},b}.h"], ["b.h"]);
    check("{{,b,c{d}.i", ["{{,b,c{d}.i"], ["b"]);
    check("a}{b,c}", ["a}b", "a}c"], ["ab"]);
    check("{x{a,b}", ["{xa", "{xb"], ["xa"]);
  });

  it("numeric ranges", () => {
    check("{1..12}", ["1", "7", "12", "d/5"], ["0", "13", "05", "1.5", "a"]);
    check("{-3..3}", ["-3", "0", "-1", "3"], ["-4", "4", "--1"]);
    check("{-5..-4}", ["-5", "-4"], ["-3", "5"]);
    check("v{0..20}0", ["v00", "v200"], ["v210"]);
    check("{3..1}", ["{3..1}"], ["2"]);
    check("{-4..-5}", ["{-4..-5}"], ["-4"]);
    check("{a..c}", ["{a..c}"], ["b"]);
  });

  it("backslash escapes", () => {
    check("\\*.c", ["*.c"], ["a.c"]);
    check("\\{a,b}", ["{a,b}"], ["a"]);
    check("a\\?", ["a?"], ["ab"]);
    check("a\\", ["a\\"], ["a"]);
  });

  it("stays fast on hostile input", () => {
    const name = "a".repeat(2000) + "b";
    const started = performance.now();
    for (const glob of ["{*a,*a}".repeat(140), "*a".repeat(500), "**a".repeat(300), "{".repeat(1000)]) {
      expect(matchGlob(glob, name)).toBe(false);
    }
    // Backtracking would take longer than the age of the universe; the margin is for busy machines.
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("bounds brace nesting and glob length", () => {
    const deep = "{a,".repeat(300) + "b" + "}".repeat(300);
    expect(() => matchGlob(deep, "b")).not.toThrow();
    expect(matchGlob("a".repeat(1025), "a".repeat(1025))).toBe(false);
  });
});

describe("resolution", () => {
  it("applies farther first, closer and later sections override", async () => {
    const { read } = fs({
      "/a/.editorconfig": "[*]\nindent_style=tab\nindent_size=8\nend_of_line=lf",
      "/a/b/.editorconfig": "[*]\nindent_size=2\n[*.ts]\nindent_size=3\n[*.md]\nindent_size=5",
    });
    expect(await resolveEditorConfig("/a/b/x.ts", read)).toEqual({ insertSpaces: false, indentSize: 3, eol: "lf" });
  });

  it("matches anchored globs against the config's folder", async () => {
    const { read } = fs({ "/a/.editorconfig": "[b/*.ts]\nindent_size=2" });
    expect(await resolveEditorConfig("/a/b/x.ts", read)).toEqual({ indentSize: 2 });
    expect(await resolveEditorConfig("/a/c/b/x.ts", read)).toEqual({});
  });

  it("stops at root = true after reading all candidates", async () => {
    const { read, requested } = fs({
      "/a/.editorconfig": "[*]\nend_of_line=crlf",
      "/a/b/.editorconfig": "root=true\n[*]\nindent_size=2",
    });
    expect(await resolveEditorConfig("/a/b/c/x", read)).toEqual({ indentSize: 2 });
    expect(requested).toEqual(["/a/b/c/.editorconfig", "/a/b/.editorconfig", "/a/.editorconfig", "/.editorconfig"]);
  });

  it("starts reads concurrently", async () => {
    let active = 0;
    let peak = 0;
    await resolveEditorConfig("/a/b/c/x", async () => {
      peak = Math.max(peak, ++active);
      await null;
      active--;
      return null;
    });
    expect(peak).toBe(4);
  });

  it("removes unset properties, and a later value can set them again", async () => {
    expect(await resolve("[*]\nindent_size=2\nend_of_line=lf\n[*.ts]\nindent_size=UNSET")).toEqual({ eol: "lf" });
    expect(await resolve("[*]\nindent_size=unset\n[*]\nindent_size=6")).toEqual({ indentSize: 6 });
  });

  it.each([
    ["D:\\a\\b.ts", ["D:\\a\\.editorconfig", "D:\\.editorconfig"]],
    ["D:\\b.ts", ["D:\\.editorconfig"]],
    ["D:/a/b.ts", ["D:/a/.editorconfig", "D:/.editorconfig"]],
    ["\\\\server\\share\\x\\b.ts", ["\\\\server\\share\\x\\.editorconfig", "\\\\server\\share\\.editorconfig"]],
    ["\\\\server\\share\\b.ts", ["\\\\server\\share\\.editorconfig"]],
    ["\\\\?\\UNC\\server\\share\\b.ts", ["\\\\?\\UNC\\server\\share\\.editorconfig"]],
    ["\\\\?\\D:\\b.ts", ["\\\\?\\D:\\.editorconfig"]],
    ["/a/b.ts", ["/a/.editorconfig", "/.editorconfig"]],
    ["/b.ts", ["/.editorconfig"]],
    ["b.ts", []],
  ])("requests only ancestors of %s", async (path, expected) => {
    const { read, requested } = fs({});
    expect(await resolveEditorConfig(path, read)).toEqual({});
    expect(requested).toEqual(expected);
  });

  it.each([
    ["D:\\p\\src\\a.ts", "D:\\.editorconfig"],
    ["D:\\p\\src\\a.ts", "D:\\p\\.editorconfig"],
    ["\\\\srv\\share\\p\\src\\a.ts", "\\\\srv\\share\\.editorconfig"],
    ["/p/src/a.ts", "/.editorconfig"],
  ])("relativises %s against %s", async (path, config) => {
    const anchored = config.startsWith("/") || config === "D:\\.editorconfig" ? "p/src/*.ts" : "**/src/*.ts";
    const { read } = fs({ [config]: `[${anchored}]\nindent_size=2` });
    expect(await resolveEditorConfig(path, read)).toEqual({ indentSize: 2 });
  });

  it.each([
    ["indent_style=space\nindent_size=2", { insertSpaces: true, indentSize: 2 }],
    ["indent_size=tab\ntab_width=8", { indentSize: 8 }],
    ["indent_size=tab", {}],
    ["indent_style=tab\ntab_width=8", { insertSpaces: false, indentSize: 8 }],
    ["indent_style=tab", { insertSpaces: false }],
    ["indent_style=tab\nindent_size=4", { insertSpaces: false, indentSize: 4 }],
    ["indent_style=tab\nindent_size=4\ntab_width=8", { insertSpaces: false, indentSize: 8 }],
    ["indent_style=space\nindent_size=4\ntab_width=8", { insertSpaces: true, indentSize: 4 }],
    ["indent_style=space\ntab_width=8", { insertSpaces: true }],
    ["indent_style=tab\nindent_size=nope\ntab_width=3", { insertSpaces: false, indentSize: 3 }],
    ["indent_size=16", { indentSize: 16 }],
    ["indent_size=17", {}],
    ["indent_size=0", {}],
    ["indent_size=-2", {}],
    ["indent_size=2.5", {}],
  ])("indentation %j", async (body, expected) => {
    expect(await resolve(`[*]\n${body}`)).toEqual(expected);
  });

  it.each([
    ["utf-8", "UTF-8", false],
    ["UTF-8-BOM", "UTF-8", true],
    ["latin1", "windows-1252", false],
    ["utf-16le", "UTF-16LE", true],
    ["utf-16be", "UTF-16BE", true],
  ])("charset %s", async (value, name, bom) => {
    expect(await resolve(`[*]\ncharset=${value}`)).toEqual({ charset: { name, bom } });
  });

  it("maps the remaining properties case-insensitively", async () => {
    expect(await resolve("[*]\nEND_OF_LINE=CRLF\nTrim_Trailing_Whitespace=True\ninsert_final_newline=false")).toEqual({
      eol: "crlf",
      trimTrailingWhitespace: true,
      insertFinalNewline: false,
    });
  });

  it("ignores invalid values and junk", async () => {
    const body = "[*]\nend_of_line=vt\ncharset=constructor\nindent_style=both\ntrim_trailing_whitespace=yes\n__proto__=1\n\0\n[[[\n=";
    expect(await resolve(body)).toEqual({});
  });

  it("never rejects when read fails", async () => {
    await expect(resolveEditorConfig("/a/b", () => Promise.reject(new Error("no")))).resolves.toEqual({});
    await expect(
      resolveEditorConfig("/a/b", () => {
        throw new Error("sync");
      }),
    ).resolves.toEqual({});
  });

  it("treats an unreadable closer file as absent", async () => {
    const result = await resolveEditorConfig("/a/b/x", async (p) => {
      if (p === "/a/b/.editorconfig") throw new Error("denied");
      return p === "/a/.editorconfig" ? "[*]\nindent_size=2" : null;
    });
    expect(result).toEqual({ indentSize: 2 });
  });
});
