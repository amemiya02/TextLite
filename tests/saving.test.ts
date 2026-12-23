import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backend } from "../src/core/backend";
import { settings } from "../src/core/settings";
import type { Doc } from "../src/workspace/doc";
import { workspace } from "../src/workspace/workspace";
import { startApp } from "./app";

const text = (doc: Doc) => doc.state!.doc.toString();
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const onDisk = async (path: string) => (await backend.readFile(path)).text;
const typeAtEnd = (insert: string) => workspace.view.dispatch({ changes: { from: workspace.view.state.doc.length, insert }, userEvent: "input.type" });

beforeAll(startApp);

beforeEach(async () => {
  vi.restoreAllMocks();
  for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
});

describe("EditorConfig in the workspace", () => {
  it("indents, trims and ends files as told, on explicit saves only", async () => {
    await backend.writeFile("/demo/ec/.editorconfig", "root=true\n[*]\nindent_style=tab\ntab_width=3\ntrim_trailing_whitespace=true\ninsert_final_newline=true\nend_of_line=lf", "UTF-8", false);
    await backend.writeFile("/demo/ec/a.txt", "a", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/ec/a.txt"))!;
    expect([doc.insertSpaces, doc.indentSize]).toEqual([false, 3]);
    typeAtEnd("  ");
    await workspace.save(doc, { auto: true });
    expect(await onDisk(doc.path!)).toBe("a  ");
    typeAtEnd(" ");
    await workspace.save(doc);
    expect(await onDisk(doc.path!)).toBe("a\n");
  });

  it("gives an empty new file its line endings and encoding, and leaves other files alone", async () => {
    await backend.writeFile("/demo/nf/.editorconfig", "root=true\n[*]\nend_of_line=crlf\ncharset=utf-8-bom", "UTF-8", false);
    await backend.createFile("/demo/nf/new.txt");
    await backend.writeFile("/demo/nf/old.txt", "a\nb\n", "UTF-8", false);
    const fresh = (await workspace.openPath("/demo/nf/new.txt"))!;
    expect([fresh.eol, fresh.encoding, fresh.bom, fresh.dirty]).toEqual(["crlf", "UTF-8", true, false]);
    const old = (await workspace.openPath("/demo/nf/old.txt"))!;
    expect([old.eol, old.encoding, old.bom, old.dirty]).toEqual(["lf", "UTF-8", false, false]);
  });

  it("does not adopt the rules of a folder that could not be written to", async () => {
    await backend.writeFile("/demo/own/a.txt", "keep   ", "UTF-8", false);
    await backend.writeFile("/demo/other/.editorconfig", "root=true\n[*]\ntrim_trailing_whitespace=true\nindent_size=7", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/own/a.txt"))!;
    const { indentSize } = doc;
    vi.spyOn(backend, "pickSavePath").mockResolvedValue("/demo/other/a.txt");
    const write = vi.spyOn(backend, "writeFile").mockRejectedValue(new Error("Access denied"));
    expect(await workspace.save(doc, { saveAs: true })).toBe(false);
    expect([doc.path, doc.indentSize, doc.editorConfig.trimTrailingWhitespace]).toEqual(["/demo/own/a.txt", indentSize, undefined]);
    write.mockRestore();
    // Nor is the text tidied by them.
    expect([text(doc), doc.dirty]).toEqual(["keep   ", false]);
    typeAtEnd("  ");
    await workspace.save(doc);
    expect(await onDisk("/demo/own/a.txt")).toBe("keep     ");
  });

  it("tidies what it writes, keeps edits made meanwhile, and takes one undo for it", async () => {
    await backend.writeFile("/demo/tidy/.editorconfig", "root=true\n[*]\ntrim_trailing_whitespace=true\ninsert_final_newline=true", "UTF-8", false);
    await backend.writeFile("/demo/tidy/a.txt", "a\n", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/tidy/a.txt"))!;
    typeAtEnd("b  \nc \t");
    await workspace.save(doc);
    expect([await onDisk(doc.path!), text(doc), doc.dirty]).toEqual(["a\nb\nc\n", "a\nb\nc\n", false]);
    workspace.undo();
    expect(doc.dirty).toBe(true);
    workspace.redo();
    expect(doc.dirty).toBe(false);

    const real = backend.writeFile.bind(backend);
    vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await tick(20), real(...args)));
    typeAtEnd("d ");
    const saving = workspace.save(doc);
    await tick(5);
    typeAtEnd("e ");
    await saving;
    expect([await onDisk(doc.path!), text(doc), doc.dirty]).toEqual(["a\nb\nc\nd\n", "a\nb\nc\nd e ", true]);
    await workspace.save(doc);
    expect([await onDisk(doc.path!), text(doc), doc.dirty]).toEqual(["a\nb\nc\nd e\n", "a\nb\nc\nd e\n", false]);
  });

  it("tidies although the other pane got the focus during the save", async () => {
    await backend.writeFile("/demo/tidy2/.editorconfig", "root=true\n[*]\ntrim_trailing_whitespace=true", "UTF-8", false);
    await backend.writeFile("/demo/tidy2/a.txt", "a", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/tidy2/a.txt"))!;
    await workspace.toggleSplit("row");
    const real = backend.writeFile.bind(backend);
    vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await tick(20), real(...args)));
    typeAtEnd("b  ");
    const saving = workspace.save(doc);
    workspace.focusOtherPane();
    await saving;
    expect([text(doc), doc.dirty]).toEqual(["ab", false]);
    workspace.removePane(workspace.panes[1]);
  });

  it("saves automatically what was typed during a save", async () => {
    await backend.writeFile("/demo/auto.txt", "a", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/auto.txt"))!;
    const { autoSave, autoSaveDelay } = settings.value;
    Object.assign(settings.value, { autoSave: "afterDelay", autoSaveDelay: 10 });
    try {
      const real = backend.writeFile.bind(backend);
      const write = vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await tick(60), real(...args)));
      typeAtEnd("b");
      const saving = workspace.save(doc);
      await tick(5);
      typeAtEnd("c");
      await saving;
      expect(doc.dirty).toBe(true);
      await vi.waitFor(() => expect(doc.dirty).toBe(false), { timeout: 2000 });
      expect(await onDisk(doc.path!)).toBe("abc");
      // A file that cannot be written is not tried over and over.
      write.mockReset().mockRejectedValue(new Error("Access denied"));
      typeAtEnd("d");
      await tick(150);
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      Object.assign(settings.value, { autoSave, autoSaveDelay });
    }
  });

  it("does not lose line endings picked during a save", async () => {
    await backend.writeFile("/demo/eol.txt", "a\r\nb\r\n", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/eol.txt"))!;
    const real = backend.writeFile.bind(backend);
    vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await tick(20), real(...args)));
    typeAtEnd("c");
    const saving = workspace.save(doc);
    await tick(5);
    workspace.setEol(doc, "lf");
    await saving;
    expect([await onDisk(doc.path!), doc.eol, doc.dirty]).toEqual(["a\r\nb\r\nc", "lf", true]);
    await workspace.save(doc);
    expect([await onDisk(doc.path!), doc.dirty]).toEqual(["a\nb\nc", false]);
  });

  it("lets a hand-picked encoding win over the folder's charset", async () => {
    await backend.writeFile("/demo/l1/.editorconfig", "root=true\n[*]\ncharset=latin1", "UTF-8", false);
    vi.spyOn(backend, "pickSavePath").mockImplementation(async () => "/demo/l1/new.txt");
    const real = backend.writeFile.bind(backend);
    const used: string[] = [];
    vi.spyOn(backend, "writeFile").mockImplementation(async (path, content, encoding, bom) => {
      used.push(encoding);
      if (encoding === "windows-1252" && content.includes("中")) throw new Error("cannot be represented");
      return real(path, content, encoding, bom);
    });
    const doc = workspace.newFile("中文");
    await tick();
    expect(await workspace.save(doc)).toBe(false);
    expect(doc.encoding).toBe("UTF-8");
    doc.encodingForced = true; // As the encoding picker does.
    expect(await workspace.save(doc)).toBe(true);
    expect(used).toEqual(["windows-1252", "UTF-8"]);
    expect(text(doc)).toBe("中文");
  });
});

describe("files changed on disk", () => {
  it("replaces only the changed part and follows a growing log", async () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line ${i}\n`).join("");
    await backend.writeFile("/demo/grow.log", lines, "UTF-8", false);
    const doc = (await workspace.openPath("/demo/grow.log"))!;
    workspace.view.dispatch({ selection: { anchor: 20 }, userEvent: "select" });
    await backend.writeFile("/demo/grow.log", `${lines}more\n`, "UTF-8", false);
    await workspace.reload(doc);
    expect([text(doc), workspace.view.state.selection.main.head, doc.dirty]).toEqual([`${lines}more\n`, 20, false]);
    workspace.view.dispatch({ selection: { anchor: doc.state!.doc.length }, userEvent: "select" });
    await backend.writeFile("/demo/grow.log", `${lines}more\nand more\n`, "UTF-8", false);
    await workspace.reload(doc);
    expect(workspace.view.state.selection.main.head).toBe(doc.state!.doc.length);
  });
});
