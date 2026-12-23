import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backend } from "../src/core/backend";
import { runCommand } from "../src/core/commands";
import type { Doc } from "../src/workspace/doc";
import { workspace } from "../src/workspace/workspace";
import { startApp } from "./app";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = () => document.querySelector(".md-body")!.textContent;
const picture = () => document.querySelector(".md-body img")?.getAttribute("src") ?? null;
const write = (name: string, content: string) => backend.writeFile(`/demo/md/${name}`, content, "UTF-8", false);
const open = async (name: string): Promise<Doc> => (await workspace.openPath(`/demo/md/${name}`))!;
const type = (insert: string) => workspace.view.dispatch({ changes: { from: 0, insert }, userEvent: "input.type" });
const shows = (content: string) => vi.waitFor(() => expect(page()).toContain(content), { timeout: 3000 });

const read = (delays: Record<string, number>) =>
  vi.spyOn(backend, "readImage").mockImplementation(async (path) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!(name in delays)) return null;
    await wait(delays[name]);
    return new Blob(["x"], { type: "image/png" });
  });

beforeAll(async () => {
  await startApp();
  await write("a.md", "Doc A");
  await write("b.md", "Doc B ![](slow.png)");
  await write("c.md", "Doc C ![](new.png)");
  // The renderer is loaded on first use, which takes a while in tests.
  await import("../src/editor/markdown");
});

beforeEach(async () => {
  vi.restoreAllMocks();
  for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
  await open("a.md");
  if (!workspace.uiState.markdownPreview) await runCommand("view.markdownPreview");
  await shows("Doc A");
});

describe("Markdown preview", () => {
  it("does not wait for a picture that never arrives", async () => {
    read({ "slow.png": 1e9 });
    await open("b.md");
    await shows("Doc B");
  });

  it("shows the active document after switching there and back during a render", async () => {
    read({ "slow.png": 100 });
    const a = workspace.active!;
    await open("b.md");
    await workspace.activate(a);
    await wait(400);
    expect(page()).toContain("Doc A");
  });

  it("includes what was typed during the first render", async () => {
    read({ "slow.png": 100 });
    await open("b.md");
    type("typed ");
    await shows("typed Doc B");
  });

  it("keeps up with typing while a picture hangs", async () => {
    read({ "slow.png": 1e9 });
    await open("b.md");
    await shows("Doc B");
    // Each key arrives before a page that waits for the picture would be done.
    let updates = 0;
    const observer = new MutationObserver(() => updates++);
    observer.observe(document.querySelector(".md-body")!, { childList: true });
    for (let i = 0; i < 6; i++) {
      type("k");
      await wait(130);
    }
    observer.disconnect();
    expect(updates).toBeGreaterThanOrEqual(3);
  });

  it("finds a picture that was missing before", async () => {
    read({});
    await open("c.md");
    await shows("Doc C");
    expect(picture()).toBeNull();
    read({ "new.png": 0 });
    type("x");
    await vi.waitFor(() => expect(picture()).toMatch(/^blob:/), { timeout: 3000 });
  });

  it("lets go of its pictures when it is closed or its document is", async () => {
    read({ "slow.png": 0 });
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const b = await open("b.md");
    await vi.waitFor(() => expect(picture()).toMatch(/^blob:/), { timeout: 3000 });
    await workspace.close(b, { force: true });
    await shows("Doc A");
    await wait(0);
    expect(revoke).toHaveBeenCalledTimes(1);
    await open("b.md");
    await vi.waitFor(() => expect(picture()).toMatch(/^blob:/), { timeout: 3000 });
    await runCommand("view.markdownPreview");
    await wait(0);
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(page()).toBe("");
  });

  it("is hidden for other files and comes back with the document", async () => {
    const el = document.querySelector<HTMLElement>(".md-preview")!;
    const a = workspace.active!;
    await workspace.openPath("/demo/notes.txt");
    expect(el.hidden).toBe(true);
    await workspace.activate(a);
    expect([el.hidden, page()]).toEqual([false, "Doc A"]);
    type("more ");
    await shows("more Doc A");
  });
});
