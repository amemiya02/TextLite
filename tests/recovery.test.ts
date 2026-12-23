import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backend } from "../src/core/backend";
import { settings } from "../src/core/settings";
import type { Doc } from "../src/workspace/doc";
import { workspace } from "../src/workspace/workspace";
import { startApp } from "./app";

const text = (doc: Doc) => doc.state!.doc.toString();
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const type = (insert: string) => workspace.view.dispatch({ changes: { from: workspace.view.state.doc.length, insert }, userEvent: "input.type" });
const press = (label: string) => {
  const button = [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find((b) => b.textContent === label);
  if (!button) throw new Error(`No button “${label}” in: ${[...document.querySelectorAll("dialog")].map((d) => d.textContent).join(" | ")}`);
  button.click();
};
const dialogs = () => document.querySelectorAll("dialog").length;

beforeAll(startApp);

beforeEach(async () => {
  vi.restoreAllMocks();
  for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
  await wait(450);
  localStorage.clear();
});

describe("unsaved work survives", () => {
  const recovered = () => workspace.docs.find((d) => d.dirty);

  it("a session file that cannot be read", async () => {
    await backend.saveState("backup-lost-1", "precious words");
    await backend.saveState("session.json", "{ broken");
    await workspace.restoreSession();
    await workspace.activate(recovered()!);
    expect(text(recovered()!)).toBe("precious words");
  });

  it("a session file that does not mention it", async () => {
    await backend.saveState("backup-lost-2", "more precious words");
    await backend.saveState("session.json", JSON.stringify({ version: 1, tabs: [], recentFiles: [], recentFolders: [] }));
    await workspace.restoreSession();
    await wait();
    expect(await backend.loadState("backup-lost-2")).toBe("more precious words");
    await workspace.activate(recovered()!);
    expect(text(recovered()!)).toBe("more precious words");
  });

  it("typing without a pause", async () => {
    vi.useFakeTimers();
    try {
      const doc = workspace.newFile("");
      await vi.advanceTimersByTimeAsync(0);
      const saved = vi.spyOn(backend, "saveState");
      for (let i = 0; i < 60; i++) {
        type("word ");
        await vi.advanceTimersByTimeAsync(500);
      }
      expect(saved.mock.calls.some(([key]) => key === `backup-${doc.id}`)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a slow write that would land after a newer one", async () => {
    const doc = workspace.newFile("");
    await wait();
    const real = backend.saveState.bind(backend);
    let delay = 1600;
    vi.spyOn(backend, "saveState").mockImplementation(async (key, value) => {
      if (key.startsWith("backup-")) {
        const mine = delay;
        delay = 0;
        await wait(mine);
      }
      return real(key, value);
    });
    type("old");
    await wait(1100);
    type(" and new");
    await wait(2000);
    expect(await backend.loadState(`backup-${doc.id}`)).toBe("old and new");
  });
});

describe("after a restart", () => {
  const session = (tab: object) =>
    backend.saveState("session.json", JSON.stringify({ version: 1, active: "k1", tabs: [{ id: "k1", name: "n.txt", dirty: true, ...tab }] }));

  it("asks before saving over what another program wrote while TextLite was closed", async () => {
    const { mtime } = await backend.writeFile("/demo/n.txt", "old", "UTF-8", false);
    await backend.saveState("backup-k1", "old and mine");
    await session({ path: "/demo/n.txt", mtime });
    await wait(5);
    await backend.writeFile("/demo/n.txt", "theirs", "UTF-8", false);
    await workspace.restoreSession();
    const saving = workspace.save(workspace.active!);
    await wait(5);
    press("Cancel");
    expect(await saving).toBe(false);
    expect((await backend.readFile("/demo/n.txt")).text).toBe("theirs");
  });

  it("remembers in the session which version of a file was edited", async () => {
    await backend.writeFile("/demo/seen.txt", "a", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/seen.txt"))!;
    type("b");
    await workspace.prepareClose();
    expect(JSON.parse((await backend.loadState("session.json"))!).tabs[0].mtime).toBe(doc.mtime);
  });

  it("asks before saving over a file that another program created meanwhile", async () => {
    await workspace.openPaths(["/demo/not-yet.txt"]);
    type("mine");
    await backend.writeFile("/demo/not-yet.txt", "theirs", "UTF-8", false);
    const saving = workspace.save(workspace.active!);
    await wait(5);
    press("Cancel");
    expect(await saving).toBe(false);
    expect((await backend.readFile("/demo/not-yet.txt")).text).toBe("theirs");
  });

  it("does not replace a session file that could not be read", async () => {
    await session({ path: "/demo/n.txt", dirty: false });
    const mine = await backend.loadState("session.json");
    const reading = vi.spyOn(backend, "loadState").mockRejectedValue(new Error("in use"));
    await workspace.restoreSession();
    reading.mockRestore();
    await workspace.prepareClose();
    expect(await backend.loadState("session.json")).toBe(mine);
    await workspace.restoreSession();
  });

  it("finds the unsaved text even if the backups cannot be listed", async () => {
    await backend.saveState("backup-k1", "never saved anywhere");
    await session({ path: null, name: "Untitled-1" });
    vi.spyOn(backend, "listState").mockRejectedValue(new Error("in use"));
    await workspace.restoreSession();
    expect(text(workspace.active!)).toBe("never saved anywhere");
  });

  it("waits for a backup that is held by another program for a moment", async () => {
    await backend.saveState("backup-k1", "mine");
    await session({ path: null, name: "Untitled-1" });
    const real = backend.loadState.bind(backend);
    let refusals = 2;
    vi.spyOn(backend, "loadState").mockImplementation((key) => (key.startsWith("backup-") && refusals-- > 0 ? Promise.reject(new Error("in use")) : real(key)));
    await workspace.restoreSession();
    expect(text(workspace.active!)).toBe("mine");
  });

  it("asks before saving over a file that did not exist when it was opened", async () => {
    await backend.saveState("backup-k1", "mine");
    await session({ path: "/demo/n.txt", mtime: -1 });
    await backend.writeFile("/demo/n.txt", "theirs", "UTF-8", false);
    await workspace.restoreSession();
    const saving = workspace.save(workspace.active!);
    await wait(5);
    press("Cancel");
    expect(await saving).toBe(false);
  });

  it("keeps a backup that cannot be read, for the next start", async () => {
    await backend.writeFile("/demo/n.txt", "on disk", "UTF-8", false);
    await backend.saveState("backup-k1", "precious");
    await session({ path: "/demo/n.txt" });
    const real = backend.loadState.bind(backend);
    const reading = vi.spyOn(backend, "loadState").mockImplementation((key) => (key.startsWith("backup-") ? Promise.reject(new Error("in use")) : real(key)));
    await workspace.restoreSession();
    reading.mockRestore();
    expect(document.querySelector(".toasts")!.textContent).toMatch(/could not be read/);
    type("!");
    await workspace.save(workspace.active!);
    await workspace.close(workspace.active!);
    expect(await backend.loadState("backup-k1")).toBe("precious");
  });
});

describe("settings", () => {
  it("does not replace a settings file that could not be read", async () => {
    const mine = '{ "fontSize": 17 }';
    await backend.saveState("settings.json", mine);
    const reading = vi.spyOn(backend, "loadState").mockRejectedValue(new Error("in use"));
    await settings.load();
    reading.mockRestore();
    settings.toggle("wordWrap");
    settings.flush();
    await wait();
    expect(await backend.loadState("settings.json")).toBe(mine);
    await settings.load();
  });

  it("keeps a settings file it cannot read instead of overwriting it", async () => {
    const mine = '{ "fontSize": 17, "keybindings": { "file.save": "Ctrl+Alt+S" }, }';
    await backend.saveState("settings.json", mine);
    await settings.load();
    settings.set({ wordWrap: !settings.get("wordWrap") });
    settings.flush();
    await wait();
    const kept = await Promise.all((await backend.listState("settings")).map((key) => backend.loadState(key)));
    expect(kept).toContain(mine);
  });
});

describe("saving", () => {
  const slowWrites = () => {
    const real = backend.writeFile.bind(backend);
    return vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await wait(40), real(...args)));
  };

  it("does not ignore Save while an automatic save is running", async () => {
    await backend.writeFile("/demo/busy.txt", "a", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/busy.txt"))!;
    slowWrites();
    type("b");
    const automatic = workspace.save(doc, { auto: true });
    await wait(5);
    type("c");
    expect(await workspace.save(doc)).toBe(true);
    await automatic;
    expect([doc.dirty, (await backend.readFile("/demo/busy.txt")).text]).toEqual([false, "abc"]);
  });

  it("closes a tab whose Save was chosen while an automatic save was running", async () => {
    await backend.writeFile("/demo/busy2.txt", "a", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/busy2.txt"))!;
    slowWrites();
    type("b");
    const automatic = workspace.save(doc, { auto: true });
    const closing = workspace.close(doc);
    await wait(5);
    if (dialogs()) press("Save");
    expect(await closing).toBe(true);
    await automatic;
    expect((await backend.readFile("/demo/busy2.txt")).text).toBe("ab");
  });

  it("asks where to save new files in Save All", async () => {
    const pick = vi.spyOn(backend, "pickSavePath").mockResolvedValue("/demo/fresh.txt");
    workspace.newFile("");
    await wait();
    type("text");
    await workspace.saveAll();
    expect(pick).toHaveBeenCalledTimes(1);
    expect((await backend.readFile("/demo/fresh.txt")).text).toBe("text");
  });
});

describe("Save All", () => {
  const open = async (name: string) => {
    await backend.writeFile(`/demo/${name}`, name, "UTF-8", false);
    const doc = (await workspace.openPath(`/demo/${name}`))!;
    type("!");
    return doc;
  };

  it("saves the other files when the name of a new one is not given", async () => {
    vi.spyOn(backend, "pickSavePath").mockResolvedValue(null);
    workspace.newFile("");
    await wait();
    type("text");
    const doc = await open("other.txt");
    expect(await workspace.saveAll()).toBe(false);
    expect(doc.dirty).toBe(false);
  });

  it("goes on after a file that cannot be written", async () => {
    const [bad, good] = [await open("bad.txt"), await open("good.txt")];
    const real = backend.writeFile.bind(backend);
    vi.spyOn(backend, "writeFile").mockImplementation((path, ...rest) => (path.endsWith("bad.txt") ? Promise.reject(new Error("read-only")) : real(path, ...rest)));
    expect(await workspace.saveAll()).toBe(false);
    expect([bad.dirty, good.dirty]).toEqual([true, false]);
  });

  it("does not write a tab that was closed because another was saved over its file", async () => {
    vi.spyOn(backend, "pickSavePath").mockResolvedValue("/demo/target.txt");
    workspace.newFile("");
    await wait();
    type("new text");
    await open("target.txt");
    expect(await Promise.race([workspace.saveAll(), wait(200).then(() => "asked")])).toBe(true);
    expect((await backend.readFile("/demo/target.txt")).text).toBe("new text");
  });
});

describe("closing the window", () => {
  const two = async () => {
    const docs = [];
    for (const name of ["first", "second"]) {
      await backend.writeFile(`/demo/${name}.txt`, name, "UTF-8", false);
      docs.push((await workspace.openPath(`/demo/${name}.txt`))!);
    }
    return docs;
  };
  const slowly = () => {
    const real = backend.writeFile.bind(backend);
    vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await wait(50), real(...args)));
  };

  it("without hot exit asks again about text typed while the rest was being saved", async () => {
    settings.set({ hotExit: false });
    const [first, second] = await two();
    await workspace.activate(first);
    type("!");
    slowly();
    const closing = workspace.prepareClose();
    await wait(5);
    press("Save");
    await wait(5);
    await workspace.activate(second);
    type(" and more");
    await wait(120);
    expect(dialogs()).toBe(1);
    press("Cancel");
    expect(await closing).toBe(false);
    expect([first.dirty, second.dirty, text(second)]).toEqual([false, true, "second and more"]);
    // And gives up only what it was told to.
    const again = workspace.prepareClose();
    await wait(5);
    press("Don't Save");
    expect(await again).toBe(true);
    expect((await backend.readFile("/demo/second.txt")).text).toBe("second");
    settings.set({ hotExit: true });
  });

  it("waits for a save that is under way instead of storing its text as unsaved", async () => {
    const [first] = await two();
    await workspace.activate(first);
    type("!");
    slowly();
    void workspace.save(first);
    await wait(5);
    expect(await workspace.prepareClose()).toBe(true);
    expect(await backend.loadState(`backup-${first.id}`)).toBeNull();
    expect((await backend.readFile("/demo/first.txt")).text).toBe("first!");
  });
});

describe("discarded text", () => {
  it("does not come back when a save was still running", async () => {
    await backend.writeFile("/demo/gone.txt", "a", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/gone.txt"))!;
    const real = backend.writeFile.bind(backend);
    const writing = vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await wait(40), real(...args)));
    type("b");
    const saving = workspace.save(doc);
    await wait(5);
    type("c");
    await workspace.close(doc, { force: true });
    await saving;
    await wait(1200);
    expect(await backend.loadState(`backup-${doc.id}`)).toBeNull();
    expect(writing).toHaveBeenCalledTimes(1);
  });
});

describe("files changed by another program", () => {
  it("tells apart two files with the same name", async () => {
    for (const dir of ["one", "two"]) {
      await backend.writeFile(`/demo/${dir}/same.txt`, dir, "UTF-8", false);
      await workspace.openPath(`/demo/${dir}/same.txt`);
      type("!");
    }
    await wait(5);
    for (const dir of ["one", "two"]) await backend.writeFile(`/demo/${dir}/same.txt`, "changed", "UTF-8", false);
    await workspace.checkDisk();
    const shown = [...document.querySelectorAll(".toast:not(.leaving) .toast-body")].map((t) => t.textContent!).filter((t) => t.includes("changed on disk"));
    expect(shown).toHaveLength(2);
    expect(shown[0]).toContain("one");
  });

  it("keeps the only copy of a file when its folder is deleted", async () => {
    await backend.writeFile("/demo/dir/only.txt", "only copy", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/dir/only.txt"))!;
    doc.missing = true;
    await workspace.trash("/demo/dir");
    expect(workspace.docs).toContain(doc);
  });
});

describe("closing several tabs", () => {
  it("asks again about text typed while the others were being saved", async () => {
    for (const name of ["slow", "clean"]) {
      await backend.writeFile(`/demo/${name}.txt`, name, "UTF-8", false);
      await workspace.openPath(`/demo/${name}.txt`);
      if (name === "slow") type("!");
    }
    const real = backend.writeFile.bind(backend);
    vi.spyOn(backend, "writeFile").mockImplementation(async (...args) => (await wait(60), real(...args)));
    const clean = workspace.docs.find((d) => d.name === "clean.txt")!;
    const closing = workspace.closeMany([...workspace.docs]);
    await wait(5);
    press("Save");
    await wait(5);
    await workspace.activate(clean);
    type(" and new");
    await wait(150);
    expect(dialogs()).toBe(1);
    press("Cancel");
    expect(await closing).toBe(false);
    expect(text(clean)).toBe("clean and new");
  });

  it("asks once for all of them", async () => {
    for (const name of ["m1", "m2", "m3"]) {
      await backend.writeFile(`/demo/${name}.txt`, name, "UTF-8", false);
      await workspace.openPath(`/demo/${name}.txt`);
      type("!");
    }
    const closing = workspace.closeMany([...workspace.docs]);
    await wait(5);
    press("Save All");
    expect(await closing).toBe(true);
    expect(workspace.docs).toHaveLength(0);
    expect((await backend.readFile("/demo/m3.txt")).text).toBe("m3!");
  });

  it("reopens a tab where it was left", async () => {
    await backend.writeFile("/demo/back.txt", "one\ntwo\nthree\n", "UTF-8", false);
    const doc = (await workspace.openPath("/demo/back.txt"))!;
    workspace.view.dispatch({ selection: { anchor: 8 }, userEvent: "select" });
    await workspace.close(doc);
    await workspace.reopenClosed();
    expect(workspace.view.state.selection.main.head).toBe(8);
  });
});

describe("project files", () => {
  it("indexes a folder opened while another one was being indexed", async () => {
    vi.spyOn(backend, "listFiles").mockImplementation(async (root) => {
      await wait(30);
      return { files: [`${root.slice(1)}.txt`], truncated: false };
    });
    await workspace.setFolder("/demo/src");
    await workspace.setFolder("/demo/web");
    const indexed = new Promise((r) => workspace.events.on("index", () => r(true)));
    expect(await Promise.race([indexed, wait(300)])).toBe(true);
    await workspace.setFolder(null);
  });
});
