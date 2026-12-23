import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { backend, initBackend } from "../src/core/backend";
import { defaults, sanitize, schema, settings, type SettingKey } from "../src/core/settings";
import { deleteState, saveState, stateSettled } from "../src/core/state";
import { readSession, writeSession } from "../src/workspace/session";

beforeAll(initBackend);
afterEach(() => vi.restoreAllMocks());

describe("state files", () => {
  it("end with the newest value, however long each write takes", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.record({ key: fc.constantFrom("a", "b"), value: fc.option(fc.string()), ms: fc.integer({ min: 0, max: 3 }) }), { maxLength: 12 }), async (steps) => {
        const disk = new Map<string, string>();
        const ms = [...steps.map((s) => s.ms)];
        const slow = () => new Promise((r) => setTimeout(r, ms.pop()));
        vi.spyOn(backend, "saveState").mockImplementation(async (key, value) => void (await slow(), disk.set(key, value)));
        vi.spyOn(backend, "deleteState").mockImplementation(async (key) => void (await slow(), disk.delete(key)));
        const expected = new Map<string, string>();
        for (const { key, value } of steps) {
          if (value == null) expected.delete(key), void deleteState(key);
          else expected.set(key, value), void saveState(key, value);
        }
        await stateSettled();
        expect([...disk].sort()).toEqual([...expected].sort());
      }),
      { numRuns: 40 },
    );
  });

  it("report a failed write to the one who asked, and go on", async () => {
    vi.spyOn(backend, "saveState").mockRejectedValueOnce(new Error("disk full"));
    await expect(saveState("x", "1")).rejects.toThrow("disk full");
    await saveState("x", "2");
    expect(await backend.loadState("x")).toBe("2");
  });
});

describe("session file", () => {
  it("never throws, whatever is in it, and survives being written again", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json(), fc.anything().map((v) => JSON.stringify({ tabs: [v, { id: "1", name: "a", ...(v as object) }], split: v, ui: v }))), (raw) => {
        const { session } = readSession(raw);
        expect(readSession(writeSession(session))).toEqual({ session, damaged: false });
      }),
    );
  });

  it("from version 0.4.0 is read completely", () => {
    const tab = { id: "k1", path: "C:\\a.txt", name: "a.txt", dirty: true, cursor: 7, encoding: "GBK", bom: false, encodingForced: true, eol: "crlf", metaDirty: true, language: "Python", bookmarks: [1, 5] };
    const saved = { version: 1, folder: "C:\\p", active: "k1", split: { direction: "column", focused: 1, docs: ["k1", null] }, tabs: [tab], recentFiles: ["C:\\a.txt"], recentFolders: ["C:\\p"], ui: { splitSize: 40 } };
    // It did not note which version of a file was edited.
    const session = { folder: saved.folder, active: saved.active, split: saved.split, tabs: [{ ...tab, mtime: 0 }], recentFiles: saved.recentFiles, recentFolders: saved.recentFolders, ui: saved.ui };
    expect(readSession(JSON.stringify(saved))).toEqual({ damaged: false, session });
  });
});

describe("settings", () => {
  it("have a default that their own rules accept, and a place in the dialog or a reason not to", () => {
    expect(sanitize(defaults)).toEqual(defaults);
    const hidden = (Object.keys(schema) as SettingKey[]).filter((key) => !schema[key].label);
    expect(hidden).toEqual(["showSidebar", "sidebarWidth", "keybindings"]);
  });

  it("clamp numbers that commands and dialogs hand over", () => {
    settings.set({ fontSize: 1000 });
    expect(settings.get("fontSize")).toBe(schema.fontSize.max);
    settings.set({ fontSize: NaN });
    expect(Number.isFinite(settings.get("fontSize"))).toBe(true);
    settings.reset();
  });

  it("keep the keyboard shortcuts when everything else is reset", () => {
    settings.set({ keybindings: { "file.save": "Ctrl+Alt+S" }, tabSize: 8 });
    settings.reset();
    expect([settings.get("tabSize"), settings.get("keybindings")]).toEqual([defaults.tabSize, { "file.save": "Ctrl+Alt+S" }]);
    settings.set({ keybindings: {} });
  });
});

describe("file names", () => {
  /** The rules as they are on one system, whichever the tests run on. */
  async function rulesOn(platform: string) {
    vi.stubGlobal("navigator", { platform });
    vi.resetModules();
    const { fileNameProblem } = await import("../src/core/paths");
    return fileNameProblem;
  }
  afterEach(() => vi.unstubAllGlobals());

  const NEVER = ["", ".", "..", "a/b"];
  const NOT_ON_WINDOWS = ["nul", "CON.txt", "com1", "a.", "a ", "what?", 'a"b', "a\tb", "a\\b"];
  const ALWAYS = ["a.txt", ".gitignore", "console.log", "a b", "名前.md", "null"];

  it("that Windows would change or refuse are explained there", async () => {
    const problem = await rulesOn("Win32");
    for (const bad of [...NEVER, ...NOT_ON_WINDOWS]) expect(problem(bad), bad).toBeTruthy();
    for (const good of ALWAYS) expect(problem(good), good).toBeNull();
  });

  it.each(["Linux x86_64", "MacIntel"])("are only refused on %s if they cannot exist", async (platform) => {
    const problem = await rulesOn(platform);
    for (const bad of NEVER) expect(problem(bad), bad).toBeTruthy();
    for (const good of [...ALWAYS, ...NOT_ON_WINDOWS]) expect(problem(good), good).toBeNull();
  });

  it("may name folders where they are allowed", async () => {
    for (const platform of ["Win32", "Linux x86_64"]) {
      const problem = await rulesOn(platform);
      expect(problem("src/ui/new.ts", true)).toBeNull();
      for (const bad of ["a//b", "../b", "a/"]) expect(problem(bad, true), bad).toBeTruthy();
      expect(!!problem("a/nul/b", true)).toBe(platform === "Win32");
    }
  });
});
