import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleGlobalKeydown, runCommand } from "../src/core/commands";
import { backend, type SearchEvent } from "../src/core/backend";
import { settings } from "../src/core/settings";
import { menuOpen } from "../src/ui/menu";
import { virtualList } from "../src/ui/virtualList";
import { tabHints } from "../src/views/tabs";
import { workspace } from "../src/workspace/workspace";
import { startApp } from "./app";

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const $$ = <T extends HTMLElement = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
const press = (target: EventTarget, key: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
const button = (text: string) => $$<HTMLButtonElement>("dialog button").find((b) => b.textContent === text)!;

beforeAll(async () => {
  await startApp();
  await workspace.setFolder("/demo");
});

beforeEach(async () => {
  for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
});
afterEach(async () => {
  press(document.activeElement ?? document.body, "Escape");
  vi.restoreAllMocks();
});

describe("explorer", () => {
  const row = (name: string) => $$(".tree-row").find((r) => r.querySelector(".tree-name")!.textContent === name);
  const tree = () => $(".tree");

  const create = async (name: string) => {
    void runCommandButton("New File");
    await wait();
    const input = $<HTMLInputElement>("dialog input");
    input.value = name;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    button("Create").click();
    await wait(20);
  };
  const runCommandButton = (label: string) => $<HTMLButtonElement>(`.explorer button[aria-label="${label}"]`).click();
  const remove = async (name: string) => {
    row(name)!.click();
    press(tree(), "Delete");
    await wait();
    button("Move to Trash").click();
    await wait(20);
  };

  it("creates a file in new folders, and shows and opens it", async () => {
    row("README.md")!.click();
    await wait(20);
    await create("made/deep/new.txt");
    expect(workspace.active?.path).toBe("/demo/made/deep/new.txt");
    expect([row("made"), row("deep"), row("new.txt")].every(Boolean)).toBe(true);
    expect(row("new.txt")!.getAttribute("aria-selected")).toBe("true");
  });

  it("closes the unchanged tabs of what it deletes, and keeps unsaved text", async () => {
    await backend.createFile("/demo/made/clean.txt").catch(() => {});
    await backend.createFile("/demo/made/dirty.txt").catch(() => {});
    const clean = (await workspace.openPath("/demo/made/clean.txt"))!;
    const dirty = (await workspace.openPath("/demo/made/dirty.txt"))!;
    workspace.applyTransaction(dirty, { changes: { from: 0, insert: "unsaved" } });
    await remove("made");
    expect(workspace.docs).not.toContain(clean);
    expect(workspace.docs).toContain(dirty);
    expect(dirty.state!.doc.toString()).toBe("unsaved");
    expect(dirty.dirty).toBe(true);
  });

  it("finds a file by typing its first letters", () => {
    tree().focus();
    press(tree(), "r");
    press(tree(), "e");
    expect($(".tree-row.cursor .tree-name").textContent).toBe("README.md");
  });
});

describe("tabs", () => {
  it("with the same name show the folders that tell them apart", () => {
    const at = (path: string | null) => ({ path, name: path ? path.split(/[\\/]/).pop()! : "Untitled" });
    expect(tabHints([at("/p/a/index.ts"), at("/p/b/index.ts"), at("/p/main.ts")])).toEqual(["a", "b", ""]);
    expect(tabHints([at("/p/x/src/index.ts"), at("/p/y/src/index.ts")])).toEqual(["x/src", "y/src"]);
    expect(tabHints([at("C:\\p\\index.ts"), at("C:\\p\\sub\\index.ts")])).toEqual(["p", "sub"]);
    expect(tabHints([at(null), at("/Untitled")])).toEqual(["", ""]);
  });

  it("can be walked, opened and closed with the keyboard", async () => {
    const first = workspace.newFile("");
    const second = workspace.newFile("");
    await wait();
    const tabs = () => $$(".tabs-strip [role=tab]");
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0]);
    tabs()[1].focus();
    press(tabs()[1], "ArrowRight");
    expect(document.activeElement).toBe(tabs()[0]);
    press(tabs()[0], "Enter");
    await wait();
    expect(workspace.active).toBe(first);
    press(tabs()[1], "Delete");
    await wait();
    expect(workspace.docs).not.toContain(second);
  });
});

describe("tabs and the keyboard", () => {
  it("keeps the focus in the strip when a tab is closed from there", async () => {
    for (const name of ["one", "two", "three"]) {
      await backend.writeFile(`/demo/${name}.txt`, name, "UTF-8", false);
      await workspace.openPath(`/demo/${name}.txt`);
    }
    const tabs = $$(".tab");
    tabs[0].focus();
    press(tabs[0], "Delete");
    await wait();
    expect(document.activeElement).toBe($$(".tab")[0]);
    expect(document.activeElement!.textContent).toContain("two");
  });

  it("tells tabs apart in the list of all of them, which its button also closes", async () => {
    for (const dir of ["x", "y"]) {
      await backend.writeFile(`/demo/${dir}/index.ts`, dir, "UTF-8", false);
      await workspace.openPath(`/demo/${dir}/index.ts`);
    }
    $(".tabs-all").click();
    expect($$(".menu-item .menu-label").map((l) => l.textContent)).toEqual(["index.ts (x)", "index.ts (y)"]);
    $(".tabs-all").click();
    expect(menuOpen()).toBe(false);
  });
});

describe("fields", () => {
  it("leave the keys of an open input method alone", () => {
    const listener = (e: KeyboardEvent) => handleGlobalKeydown(e, false);
    window.addEventListener("keydown", listener, true);
    void runCommand("view.palette");
    const input = $<HTMLInputElement>(".quickpick-input");
    press(input, "Enter", { isComposing: true });
    press(input, "Escape", { isComposing: true });
    expect($(".quickpick")).toBeTruthy();
    press(input, "Escape");
    expect($(".quickpick")).toBeNull();
    window.removeEventListener("keydown", listener, true);
  });

  it("find text of several lines, and still do after an option was changed", async () => {
    workspace.newFile("foo\nbar\nfoobar\n");
    await wait();
    workspace.view.dispatch({ selection: { anchor: 0, head: 7 } });
    await runCommand("find.replace");
    const [find, replace] = $$<HTMLTextAreaElement>(".find-panel .find-input");
    expect([find.value, find.spellcheck]).toEqual(["foo\nbar", false]);
    replace.value = "x";
    replace.dispatchEvent(new Event("input", { bubbles: true }));
    press(replace, "Enter", { ctrlKey: true });
    expect(workspace.view.state.doc.toString()).toBe("x\nfoobar\n");
    press(find, "Escape");
  });

  it("say where a divider is", () => {
    const divider = $(".sidebar-resizer");
    settings.set({ sidebarWidth: 300 });
    expect(["min", "now", "max"].map((k) => Number(divider.getAttribute(`aria-value${k}`)))).toEqual([expect.any(Number), 300, expect.any(Number)]);
  });
});

describe("long lists", () => {
  it("show their rows after they got shorter", () => {
    const box = document.createElement("div");
    document.body.append(box);
    const list = virtualList(box, 20, (i) => Object.assign(document.createElement("p"), { textContent: String(i) }));
    const shown = () => [...box.querySelectorAll("p")].map((p) => p.textContent);
    list.update(5000);
    box.scrollTop = 80_000;
    box.dispatchEvent(new Event("scroll"));
    expect(shown()[0]).not.toBe("0");
    list.update(12);
    expect(shown()).toEqual(Array.from({ length: 12 }, (_, i) => String(i)));
  });
});

describe("menu bar", () => {
  const items = () => $$(".menubar-item");
  const alt = () => {
    press(window, "Alt");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", bubbles: true, cancelable: true }));
  };

  it("is reached with Alt, walked with the arrows and left with Escape", async () => {
    workspace.newFile("");
    await wait();
    workspace.view.focus();
    const before = document.activeElement;
    alt();
    expect(document.activeElement).toBe(items()[0]);
    press(items()[0], "ArrowRight");
    press(items()[1], "ArrowDown");
    expect(items()[1].getAttribute("aria-expanded")).toBe("true");
    expect($(".menu-popup .menu-item.selected")).toBeTruthy();
    press(window, "ArrowRight");
    expect(items()[2].getAttribute("aria-expanded")).toBe("true");
    press(window, "Escape");
    await wait();
    expect(menuOpen()).toBe(false);
    expect(document.activeElement).toBe(before);
  });

  it("gives the keyboard back to the editor however it was entered", async () => {
    workspace.newFile("");
    await wait();
    const inEditor = () => workspace.view.dom.contains(document.activeElement);
    const inBar = () => $(".menubar").contains(document.activeElement);
    // F10 again leaves, as Alt does.
    press(document.activeElement!, "F10");
    expect(inBar()).toBe(true);
    press(document.activeElement!, "F10");
    expect(inEditor()).toBe(true);
    // As right after the start, when nothing has the focus yet.
    (document.activeElement as HTMLElement).blur();
    press(document.body, "F10");
    expect(inBar()).toBe(true);
    press(document.activeElement!, "Escape");
    expect(inEditor()).toBe(true);
  });

  it("says which item is selected, and what can be switched on", () => {
    press(document.body, "F10");
    const view = $$(".menubar-item").find((b) => b.textContent === "View")!;
    view.focus();
    press(view, "ArrowDown");
    const popup = document.activeElement!;
    expect(popup.getAttribute("role")).toBe("menu");
    expect(document.getElementById(popup.getAttribute("aria-activedescendant")!)!.classList.contains("selected")).toBe(true);
    expect([...popup.querySelectorAll('[role="menuitemcheckbox"]')].map((i) => i.getAttribute("aria-checked"))).toContain("false");
    press(popup, "Escape");
    expect(menuOpen()).toBe(false);
  });

  it("stays closed when Alt was part of a shortcut or a click", () => {
    press(window, "Alt");
    press(window, "z", { altKey: true });
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    expect(items()).not.toContain(document.activeElement);
    press(window, "Alt");
    window.dispatchEvent(new MouseEvent("mousedown"));
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    expect(items()).not.toContain(document.activeElement);
  });

  it("offers no command twice and none that does not exist", async () => {
    const { menuDefinitions } = await import("../src/app/commands");
    const { getCommand } = await import("../src/core/commands");
    const ids = menuDefinitions.flatMap((m) => m.entries).filter((e) => e !== "-").map((e) => (typeof e === "string" ? e : (e as { command: string }).command));
    expect(ids.filter((id) => !getCommand(id))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("search in files", () => {
  const input = () => $<HTMLInputElement>('.search input[placeholder="Search"]');
  const search = async (query: string) => {
    await runCommand("find.inFiles");
    input().value = query;
    press(input(), "Enter");
    await wait(60);
  };

  it("results can be walked and opened with the keyboard", async () => {
    await search("the");
    press(input(), "ArrowDown");
    const results = $(".search-results");
    expect(document.activeElement).toBe(results);
    expect($(".search-match.selected")).toBeTruthy();
    press(results, "ArrowLeft");
    expect($(".search-file.selected")).toBeTruthy();
    press(results, "ArrowLeft");
    expect($(".search-file.selected").getAttribute("aria-expanded")).toBe("false");
    press(results, "ArrowRight");
    press(results, "ArrowDown");
    press(results, "Enter");
    await wait(30);
    const { state } = workspace.view;
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to).toLowerCase()).toBe("the");
  });

  it("keeps the old results until the new ones are there", async () => {
    await search("the");
    const before = $$(".search-match").length;
    expect(before).toBeGreaterThan(0);
    let finish!: () => void;
    vi.spyOn(backend, "searchInFiles").mockImplementation(async (_folder, _options, onEvent) => {
      await new Promise<void>((r) => (finish = r));
      onEvent({ type: "done", files: 0, matches: 0, truncated: false, cancelled: false, elapsedMs: 1 });
    });
    input().value = "nothing like this";
    press(input(), "Enter");
    await wait(20);
    expect($$(".search-match").length).toBe(before);
    finish();
    await wait(20);
    expect($$(".search-match").length).toBe(0);
    expect($(".search-status").textContent).toContain("No results");
  });

  it("keeps the old results when a search is overtaken by the next", async () => {
    const input = $<HTMLInputElement>('input[aria-label="Search"]');
    let report: (e: SearchEvent) => void = () => {};
    vi.spyOn(backend, "searchInFiles").mockImplementation(async (_root, _options, onEvent) => void (report = onEvent));
    const search = (query: string) => {
      input.value = query;
      press(input, "Enter");
    };
    const hit = (rel: string): SearchEvent => ({ type: "file", path: `/demo/${rel}`, rel, matches: [{ line: 1, col: 0, len: 1, text: "a", start: 0, end: 1 }] });
    const names = () => $$(".search-file-name").map((n) => n.textContent);
    search("first");
    report(hit("first.txt"));
    await wait(40);
    expect(names()).toEqual(["first.txt"]);
    search("second");
    report(hit("second.txt"));
    search("third");
    await wait(40);
    expect(names()).toEqual(["first.txt"]);
  });

  it("ignores file filters while they are hidden", async () => {
    const run = vi.spyOn(backend, "searchInFiles");
    const toggle = $<HTMLButtonElement>('.search button[aria-label="Choose Which Files to Search"]');
    toggle.click();
    $<HTMLInputElement>('.search input[placeholder^="Only in"]').value = "*.nothing";
    await search("the");
    expect(run.mock.lastCall![1].include).toEqual(["*.nothing"]);
    toggle.click();
    await wait(20);
    expect(run.mock.lastCall![1].include).toEqual([]);
  });
});

describe("settings dialog", () => {
  const open = async () => {
    void runCommand("prefs.settings");
    await wait();
  };
  const field = (key: string) => $<HTMLInputElement>(`#setting-${key}`);

  it("applies changes at once and can undo each of them", async () => {
    await open();
    field("wordWrap").click();
    expect(settings.get("wordWrap")).toBe(true);
    const reset = field("wordWrap").closest(".setting")!.querySelector<HTMLButtonElement>(".setting-reset")!;
    expect(reset.classList.contains("shown")).toBe(true);
    reset.click();
    expect(settings.get("wordWrap")).toBe(false);
    expect(field("wordWrap").checked).toBe(false);
    $<HTMLButtonElement>('dialog button[aria-label="Close"]').click();
  });

  it("shows only what matches the search, and says when nothing does", async () => {
    await open();
    const filter = $<HTMLInputElement>("dialog input[type=search]");
    const type = (text: string) => {
      filter.value = text;
      filter.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const visible = () => $$("dialog .setting").filter((el) => !el.hidden && !el.closest("section")!.hidden).length;
    const all = visible();
    type("font size");
    expect(visible()).toBeGreaterThan(0);
    expect(visible()).toBeLessThan(all);
    type("zzz");
    expect([visible(), $(".settings-none").hidden]).toEqual([0, false]);
    $<HTMLButtonElement>('dialog button[aria-label="Close"]').click();
  });

  it("does not rebuild every editor for a setting that has nothing to do with them", () => {
    const rebuild = vi.spyOn(workspace, "reconfigureAll");
    settings.set({ sidebarWidth: 300 });
    settings.set({ sidebarWidth: 260 });
    expect(rebuild).not.toHaveBeenCalled();
  });
});
