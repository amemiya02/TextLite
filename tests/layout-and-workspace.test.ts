import { beforeAll, describe, expect, it, vi } from "vitest";
import { backend, initBackend } from "../src/core/backend";
import { settings } from "../src/core/settings";
import { workspace } from "../src/workspace/workspace";
import { bookmarkLines, withBookmarks } from "../src/editor/bookmarks";
import { createLayout } from "../src/views/layout";

beforeAll(async () => {
  await initBackend();
  const host = document.createElement("div");
  host.id = "app";
  document.body.append(host);
  createLayout(host, []);
});

describe("layout & workspace regression tests (b032f76 + assumptions #15 & #16)", () => {
  it("Historical bug b032f76: collapsing sidebar sets inert on hidden panes and escapes focus", () => {
    settings.set({ showSidebar: true });
    const explorerPane = document.querySelector<HTMLElement>(".pane.explorer")!;
    const searchPane = document.querySelector<HTMLElement>(".pane.search")!;
    const tree = explorerPane.querySelector<HTMLElement>(".tree")!;
    tree.focus();
    expect(explorerPane.inert).toBe(false);
    expect(searchPane.inert).toBe(false);

    settings.set({ showSidebar: false });
    expect(explorerPane.inert).toBe(true);
    expect(searchPane.inert).toBe(true);
    expect(explorerPane.contains(document.activeElement)).toBe(false);
    settings.set({ showSidebar: true });
  });

  it("Assumption #16: pristine untitled tab WITH a bookmark is NOT overwritten when opening a file", async () => {
    for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
    const untitled = workspace.newFile("");
    workspace.applyTransaction(untitled, { effects: withBookmarks([1]) });
    expect(bookmarkLines(untitled.state!)).toEqual([1]);

    await workspace.openPath("/demo/README.md");
    expect(workspace.docs).toContain(untitled);
    expect(workspace.docs.length).toBe(2);
  });

  it("Assumption #15: typing during async save keeps doc dirty and does NOT delete backup", async () => {
    for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
    const doc = (await workspace.openPath("/demo/notes.txt"))!;
    // Open another tab so happy-dom's synchronous selectionchange doesn't re-enter EditorView.update
    await workspace.openPath("/demo/README.md");
    workspace.applyTransaction(doc, { changes: { from: 0, insert: "edit1 " } });
    expect(doc.dirty).toBe(true);

    const deleteSpy = vi.spyOn(backend, "deleteState");
    const origWrite = backend.writeFile.bind(backend);
    let releaseWrite!: () => void;
    const writeSpy = vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => {
      await new Promise<void>((r) => {
        releaseWrite = r;
      });
      return origWrite(...args);
    });

    const savePromise = workspace.save(doc);
    // Wait a tick for save to hit writeFile, then simulate user typing mid-save!
    await new Promise((r) => setTimeout(r, 10));
    workspace.applyTransaction(doc, { changes: { from: 0, insert: "mid-save " } });
    releaseWrite();
    const ok = await savePromise;

    expect(ok).toBe(true);
    expect(doc.dirty).toBe(true);
    expect(deleteSpy).not.toHaveBeenCalledWith(`backup-${doc.id}`);
    writeSpy.mockRestore();
    deleteSpy.mockRestore();
  });
});
