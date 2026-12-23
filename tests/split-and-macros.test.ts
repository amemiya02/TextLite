import { completionStatus } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { menuDefinitions } from "../src/app/commands";
import { backend } from "../src/core/backend";
import { getCommand, runCommand } from "../src/core/commands";
import type { Doc } from "../src/workspace/doc";
import { workspace } from "../src/workspace/workspace";
import { bookmarkLines, toggleBookmark } from "../src/editor/bookmarks";
import { macroState } from "../src/editor/extensions";
import { playMacro, readSteps, recordCommand, startRecording, stopRecording, type MacroStep } from "../src/editor/macros";
import { startApp } from "./app";

const text = (doc: Doc) => doc.state!.doc.toString();
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const open = async (path: string) => (await workspace.openPath(path))!;
const put = (pos: number) => workspace.view.dispatch({ selection: { anchor: pos }, userEvent: "select" });

beforeAll(startApp);

beforeEach(async () => {
  for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
  expect(workspace.panes.length).toBe(1);
  expect(workspace.active).toBeNull();
});
afterEach(() => void vi.restoreAllMocks());

describe("split editor", () => {
  it("shows one document twice, with shared text, bookmarks and undo", async () => {
    const doc = await open("/demo/notes.txt");
    const before = text(doc);
    await workspace.toggleSplit("row");
    const [a, b] = workspace.panes;
    expect([a.doc, b.doc, a.mirror, b.mirror]).toEqual([doc, doc, true, false]);
    expect(workspace.focusedPane).toBe(b);

    b.view.dispatch({ changes: { from: 0, insert: "right " }, userEvent: "input.type" });
    a.view.dispatch({ changes: { from: 0, insert: "left " }, userEvent: "input.type" });
    toggleBookmark(b.view);
    expect(a.view.state.doc.toString()).toBe(`left right ${before}`);
    expect(b.view.state.doc.toString()).toBe(text(doc));
    expect(bookmarkLines(a.view.state)).toEqual([1]);
    expect(doc.dirty).toBe(true);

    workspace.undo(b.view);
    workspace.undo(b.view);
    expect(text(doc)).toBe(before);
    expect(b.view.state.doc.toString()).toBe(before);
    expect(doc.dirty).toBe(false);
  });

  it("keeps the undo history when the pane that owned the document closes", async () => {
    const doc = await open("/demo/notes.txt");
    const before = text(doc);
    await workspace.toggleSplit("row");
    const [a, b] = workspace.panes;
    b.view.dispatch({ changes: { from: 0, insert: "x" }, selection: { anchor: 1 }, userEvent: "input.type" });
    workspace.removePane(a);
    expect(workspace.panes).toEqual([b]);
    expect(b.mirror).toBe(false);
    expect(b.view.state.selection.main.head).toBe(1);
    expect(undo(b.view)).toBe(true);
    expect(text(doc)).toBe(before);
  });

  it("focuses a visible document where it is, and cycling leaves the other pane alone", async () => {
    const left = await open("/demo/notes.txt");
    const right = await open("/demo/README.md");
    const third = await open("/demo/src/greet.ts");
    await workspace.activate(left);
    await workspace.openBeside(right);
    const [a, b] = workspace.panes;
    expect([a.doc, b.doc]).toEqual([left, right]);
    await workspace.activate(left);
    expect(workspace.focusedPane).toBe(a);
    expect(b.doc).toBe(right);
    workspace.activateOffset(1);
    await tick();
    expect([a.doc, b.doc]).toEqual([third, right]);
    workspace.activateOffset(1);
    await tick();
    expect([a.doc, b.doc]).toEqual([left, right]);

    await workspace.close(third);
    workspace.activateOffset(1);
    expect(workspace.focusedPane).toBe(b);
    expect([a.doc, b.doc]).toEqual([left, right]);
  });

  it("closing documents refills panes, then ends the split", async () => {
    const one = await open("/demo/notes.txt");
    const two = await open("/demo/README.md");
    const three = await open("/demo/src/greet.ts");
    await workspace.activate(one);
    await workspace.openBeside(two);
    await workspace.close(two);
    expect(workspace.panes.map((p) => p.doc)).toEqual([one, three]);
    await workspace.close(one);
    expect(workspace.panes.map((p) => p.doc)).toEqual([three]);
    expect(workspace.active).toBe(three);
    await workspace.toggleSplit("column");
    await workspace.close(three);
    expect(workspace.panes.map((p) => p.doc)).toEqual([null]);
    expect(workspace.active).toBeNull();
  });

  it("keeps both panes in step when typing re-indents a line", async () => {
    await backend.writeFile("/demo/brace.js", "function f() {\n  if (a) {\n      }\n}\n", "UTF-8", false);
    const doc = await open("/demo/brace.js");
    await vi.waitFor(() => expect(doc.state!.languageDataAt("commentTokens", 0).length).toBeGreaterThan(0));
    const afterBrace = text(doc).indexOf("      }") + 7;
    put(afterBrace);
    await workspace.toggleSplit("row");
    const [a, b] = workspace.panes;
    for (const pane of [b, a]) {
      const other = pane === a ? b : a;
      workspace.focusPane(other);
      put(afterBrace);
      workspace.focusPane(pane);
      for (const char of "hello") {
        const { length } = pane.view.state.doc;
        pane.view.dispatch({ changes: { from: length, insert: char }, selection: { anchor: length + 1 }, userEvent: "input.type" });
        expect(a.view.state.doc.eq(b.view.state.doc)).toBe(true);
        expect(completionStatus(other.view.state)).toBeNull();
      }
    }
    expect(text(doc)).toMatch(/hellohello$/);
  });

  it("undoes and redoes where the edit was made, in either pane", async () => {
    const doc = workspace.newFile("0123456789\n".repeat(50));
    await tick();
    put(3);
    await workspace.toggleSplit("row");
    const head = () => workspace.view.state.selection.main.head;
    put(400);
    workspace.view.dispatch({ changes: { from: 400, insert: "abc" }, selection: { anchor: 403 }, userEvent: "input.type" });
    workspace.undo();
    expect(head()).toBe(400);
    workspace.redo();
    expect(head()).toBe(403);
    expect(workspace.panes[0].view.state.selection.main.head).toBe(3);
    // From the other pane, undo goes to the edit as well.
    workspace.focusOtherPane();
    put(20);
    workspace.undo();
    expect([head(), text(doc)]).toEqual([400, "0123456789\n".repeat(50)]);
    workspace.redo();
    expect(head()).toBe(403);
    workspace.undo();
    // Asked of the pane without the focus, too.
    workspace.redo(workspace.panes[1].view);
    expect(text(doc)).toContain("abc");
  });

  it("goes back to the right place after a large edit in the second pane", async () => {
    workspace.newFile("0123456789\n".repeat(100));
    await tick();
    await workspace.toggleSplit("row");
    put(200);
    workspace.view.dispatch({ changes: { from: 200, insert: "x".repeat(200) }, selection: { anchor: 400 }, userEvent: "input.paste" });
    put(1200);
    await workspace.travel(-1);
    expect(workspace.view.state.selection.main.head).toBe(400);
  });

  it("never leaves a pane without a document while the next tab loads", async () => {
    const setUp = async () => {
      for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
      const [a, b, c] = [await open("/demo/notes.txt"), await open("/demo/README.md"), await open("/demo/src/greet.ts")];
      await workspace.activate(a);
      await workspace.openBeside(b);
      // As after a restart: known, but not read yet.
      c.state = null;
      const real = backend.readFile.bind(backend);
      vi.spyOn(backend, "readFile").mockImplementation(async (...args) => (await tick(30), real(...args)));
      return { a, b, c, left: workspace.panes[0], right: workspace.panes[1] };
    };
    const settled = (pane: (typeof workspace.panes)[number], doc: Doc) => {
      expect(pane.doc).toBe(doc);
      expect(pane.view.state.doc.eq(doc.state!.doc)).toBe(true);
      expect(workspace.active).toBe(workspace.focusedPane.doc);
      expect(workspace.active).not.toBeNull();
    };

    // The focus moves away from the pane that is waiting.
    let s = await setUp();
    let closing = workspace.close(s.b, { force: true });
    expect(s.right.view.state.readOnly).toBe(true);
    workspace.focusPane(s.left);
    await closing;
    await tick(80);
    settled(s.right, s.c);
    expect(workspace.focusedPane).toBe(s.left);

    // It moves into the pane that is waiting.
    vi.restoreAllMocks();
    s = await setUp();
    workspace.focusPane(s.left);
    closing = workspace.close(s.b, { force: true });
    workspace.focusPane(s.right);
    await closing;
    await tick(80);
    settled(s.right, s.c);
    expect(workspace.focusedPane).toBe(s.right);
    expect(s.right.view.state.readOnly).toBe(false);

    // It leaves and comes back.
    vi.restoreAllMocks();
    s = await setUp();
    closing = workspace.close(s.b, { force: true });
    workspace.focusOtherPane();
    workspace.focusOtherPane();
    await closing;
    await tick(80);
    settled(s.right, s.c);
    expect(workspace.focusedPane).toBe(s.right);

    // The tab that is loading is closed as well: it must not come back.
    vi.restoreAllMocks();
    s = await setUp();
    closing = workspace.close(s.b, { force: true });
    workspace.focusPane(s.left);
    await workspace.close(s.c, { force: true });
    await closing;
    await tick(80);
    expect(workspace.docs).toEqual([s.a]);
    expect(workspace.panes.map((p) => p.doc)).toEqual([s.a]);
    expect(workspace.active).toBe(s.a);
  });

  it("gives the focused pane the undo history when both panes were waiting for the same tab", async () => {
    const [a, b, c] = [await open("/demo/notes.txt"), await open("/demo/README.md"), await open("/demo/src/greet.ts")];
    await workspace.activate(a);
    await workspace.openBeside(b);
    c.state = null;
    const real = backend.readFile.bind(backend);
    vi.spyOn(backend, "readFile").mockImplementation(async (...args) => (await tick(30), real(...args)));
    // The pane without the focus is served first.
    await Promise.all([workspace.close(a, { force: true }), workspace.close(b, { force: true })]);
    await tick(80);
    expect([workspace.panes.length, workspace.focusedPane.doc]).toEqual([2, c]);
    expect(workspace.focusedPane.mirror).toBe(false);
    expect(workspace.panes.every((p) => p.doc === c)).toBe(true);
  });

  it("switches from half-typed text to a file without completions", async () => {
    const small = workspace.newFile("alpha ");
    await tick();
    put(6);
    workspace.view.dispatch({ changes: { from: 6, insert: "al" }, selection: { anchor: 8 }, userEvent: "input.type" });
    expect(completionStatus(workspace.view.state)).toBe("pending");
    // A completion still running would raise an error in the next state, which has none.
    workspace.newFile(`${"x".repeat(99)}\n`.repeat(41_000));
    await tick(200);
    expect(completionStatus(workspace.view.state)).toBeNull();
    expect(text(small)).toBe("alpha al");
  });

  it("stores the split with the session", async () => {
    const left = await open("/demo/notes.txt");
    const right = await open("/demo/README.md");
    await workspace.activate(left);
    await workspace.openBeside(right);
    await workspace.toggleSplit("column");
    workspace.touchSession.flush();
    await tick();
    const saved = JSON.parse((await backend.loadState("session.json"))!);
    expect(saved.split).toEqual({ direction: "column", focused: 1, docs: [left.id, right.id] });
  });
});

describe("back and forward", () => {
  it("returns to distant places and closed files, and drops the way forward after a new jump", async () => {
    const log = await open("/demo/logs/server.log");
    const at = (n: number) => log.state!.doc.line(n).from;
    put(at(100));
    put(at(105)); // Too close to count as another place.
    put(at(5000));
    await open("/demo/notes.txt");
    await workspace.travel(-1);
    expect([workspace.active, workspace.view.state.selection.main.head]).toEqual([log, at(5000)]);
    await workspace.travel(-1);
    expect(workspace.view.state.selection.main.head).toBe(at(105));
    await workspace.travel(1);
    expect(workspace.view.state.selection.main.head).toBe(at(5000));

    await workspace.close(log, { force: true });
    await workspace.travel(1);
    await workspace.travel(-1);
    expect(workspace.active!.path).toBe("/demo/logs/server.log");
    expect(workspace.view.state.selection.main.head).toBe(at(5000));

    put(at(12000));
    expect(workspace.canTravel(1)).toBe(false);
  });

  it("keeps places on their text while it is edited", async () => {
    const log = await open("/demo/logs/server.log");
    const target = log.state!.doc.line(400);
    put(target.from);
    put(0);
    workspace.view.dispatch({ changes: { from: 0, insert: "new line\n".repeat(3) } });
    await workspace.travel(-1);
    const { state } = workspace.view;
    expect(state.doc.lineAt(state.selection.main.head).text).toBe(target.text);
  });
});

describe("macros", () => {
  const key = (name: string, code: number, mods: Partial<Record<"ctrl" | "alt" | "shift" | "meta", boolean>> = {}): MacroStep => ({
    key: name, code, ctrl: false, alt: false, shift: false, meta: false, ...mods,
  });
  const HOME = key("Home", 36);
  const END = key("End", 35);
  const DOWN = key("ArrowDown", 40);
  const progress = vi.fn((_onCancel: () => void) => ({ update: vi.fn(), close: vi.fn() }));
  const play = (steps: MacroStep[], times: number | "end") =>
    playMacro({ view: workspace.view, prepare: macroState, runCommand, withStage: (v, f) => workspace.withStage(v, f), progress }, steps, times);

  it("edits every line up to the end of the file, and one undo takes it back", async () => {
    const source = "a\nbb\n\nccc";
    const doc = workspace.newFile(source);
    await tick();
    const result = await play([HOME, { text: "- " }, END, { text: ";" }, DOWN], "end");
    expect(text(doc)).toBe("- a;\n- bb;\n- ;\n- ccc;");
    expect(result).toEqual({ runs: 4, stopped: "done" });
    workspace.undo();
    expect(text(doc)).toBe(source);
  });

  it("stops where a search finds nothing more, without going round twice", async () => {
    const doc = workspace.newFile("x = 1\nx = 2\ny\nx = 3\n");
    await tick();
    await runCommand("find.find");
    const { SearchQuery, setSearchQuery } = await import("@codemirror/search");
    workspace.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "x" })) });
    await play([{ command: "find.next" }, { text: "xx" }], "end");
    expect(text(doc)).toBe("xx = 1\nxx = 2\ny\nxx = 3\n");
  });

  it("plays a number of times, keeps bookmarks on their lines, and reaches the other pane", async () => {
    const doc = workspace.newFile("1\n2\n3\n4\n5");
    await tick();
    put(doc.state!.doc.line(5).from);
    toggleBookmark(workspace.view);
    put(0);
    await workspace.toggleSplit("row");
    // The undo history follows the focus.
    expect(workspace.panes.map((p) => p.mirror)).toEqual([true, false]);
    expect((await play([END, key("Enter", 13), { text: "+" }, DOWN], 3)).runs).toBe(3);
    expect(text(doc)).toBe("1\n+\n2\n+\n3\n+\n4\n5");
    expect(workspace.panes[0].view.state.doc.toString()).toBe(text(doc));
    expect(bookmarkLines(doc.state!)).toEqual([8]);
    workspace.undo();
    expect(text(doc)).toBe("1\n2\n3\n4\n5");
  });

  it("types into every cursor and closes brackets, as real typing does", async () => {
    const doc = workspace.newFile("a\nb");
    await tick();
    workspace.view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]) });
    await play([{ text: "(1)" }], 1);
    expect(text(doc)).toBe("a(1)\nb(1)");
  });

  it("records keys, text and commands from the editor and plays them back", async () => {
    const doc = workspace.newFile("one\ntwo\n");
    await tick();
    startRecording();
    const dom = workspace.view.contentDOM;
    dom.dispatchEvent(new KeyboardEvent("keydown", { key: "End", keyCode: 35, bubbles: true, cancelable: true } as KeyboardEventInit));
    dom.dispatchEvent(new KeyboardEvent("keydown", { key: "a", keyCode: 65, bubbles: true, cancelable: true } as KeyboardEventInit));
    dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", keyCode: 16, shiftKey: true, bubbles: true } as KeyboardEventInit));
    await runCommand("edit.duplicateLine");
    await runCommand("view.zoomReset");
    recordCommand("edit.upperCase");
    const steps = stopRecording();
    expect(steps).toMatchObject([{ key: "End" }, { command: "edit.duplicateLine" }, { command: "edit.upperCase" }]);
    expect(readSteps(JSON.parse(JSON.stringify(steps)))).toEqual(steps);
    expect(readSteps([null, 3, { nope: 1 }, { text: 5 }, { text: "ok" }])).toEqual([{ text: "ok" }]);
    expect(text(doc)).toBe("one\none\ntwo\n");
  });

  it("records typed text and finished compositions once", async () => {
    workspace.newFile("");
    await tick();
    const { view } = workspace;
    const type = (value: string) =>
      view.state.facet(EditorView.inputHandler).some((handler) => handler(view, 0, 0, value, () => view.state.update({})));
    startRecording();
    type("a");
    type("b");
    view.contentDOM.dispatchEvent(Object.assign(new Event("compositionend", { bubbles: true }), { data: "你好" }));
    type("好");
    type("!");
    expect(stopRecording()).toEqual([{ text: "ab你好!" }]);
  });

  it("copies and pastes whole lines and one line per cursor, as the keys do", async () => {
    let clip = "";
    vi.spyOn(backend, "writeClipboard").mockImplementation(async (value) => void (clip = value));
    vi.spyOn(backend, "readClipboard").mockImplementation(async () => clip);
    const doc = workspace.newFile("abcdef\nxyz");
    await tick();
    put(3);
    await play([{ command: "edit.copy" }, { command: "edit.paste" }], 1);
    expect(text(doc)).toBe("abcdef\nabcdef\nxyz");
    workspace.undo();
    clip = "1\n2";
    workspace.view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(7)]) });
    await play([{ command: "edit.paste" }], 1);
    expect(text(doc)).toBe("1abcdef\n2xyz");
    workspace.undo();
    // A copied line replaces a selection without bringing its line break.
    put(0);
    await runCommand("edit.copy");
    workspace.view.dispatch({ selection: { anchor: 0, head: 2 } });
    await runCommand("edit.paste");
    expect(text(doc)).toBe("abcdefcdef\nxyz");
    workspace.undo();
    workspace.view.dispatch({ selection: EditorSelection.create([EditorSelection.range(0, 5), EditorSelection.range(7, 10)]) });
    await runCommand("edit.paste");
    expect(text(doc)).toBe("abcdeff\nabcdef");
    workspace.undo();
    put(8);
    await play([{ command: "edit.cut" }], 1);
    expect([text(doc), clip]).toEqual(["abcdef\n", "xyz\n"]);
  });

  it("undoes within a macro the same way in both panes", async () => {
    const steps: MacroStep[] = [{ text: "abc" }, { command: "edit.undo" }, { text: "x" }];
    for (const split of [false, true]) {
      const doc = workspace.newFile("");
      await tick();
      if (split) await workspace.toggleSplit("row");
      // Typed right before, so an ordinary undo would take both back together.
      workspace.view.dispatch({ changes: { from: 0, insert: "1" }, selection: { anchor: 1 }, userEvent: "input.type" });
      await play(steps, 1);
      expect(text(doc)).toBe("1x");
      await play([{ command: "edit.undo" }], 2);
      expect(text(doc)).toBe("");
    }
  });

  it("stops at a command that fails", async () => {
    const readClipboard = vi.spyOn(backend, "readClipboard").mockRejectedValue(new Error("locked"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = workspace.newFile("");
    await tick();
    const result = await play([{ command: "edit.paste" }, { text: "!" }], 50);
    expect([text(doc), result.stopped, readClipboard.mock.calls.length]).toEqual(["", "blocked", 1]);
  });

  it("does nothing if the text changed meanwhile", async () => {
    const doc = workspace.newFile("a");
    await tick();
    const { view } = workspace;
    const running = playMacro(
      { view, prepare: macroState, withStage: (v, f) => workspace.withStage(v, f), progress, runCommand: () => tick(20).then(() => true) },
      [{ command: "slow" }, { text: "x" }],
      1,
    );
    view.dispatch({ changes: { from: 0, insert: "typed " } });
    expect((await running).stopped).toBe("conflict");
    expect(text(doc)).toBe("typed a");
  });

  it("shows a long playback, lets it be cancelled, and then leaves the text alone", async () => {
    const doc = workspace.newFile("a");
    await tick();
    let shown: ReturnType<typeof progress> | undefined;
    progress.mockImplementationOnce((onCancel) => {
      setTimeout(onCancel);
      return (shown = { update: vi.fn(), close: vi.fn() });
    });
    const result = await playMacro(
      { view: workspace.view, prepare: macroState, withStage: (v, f) => workspace.withStage(v, f), progress, runCommand: () => tick(30).then(() => true) },
      [{ text: "x" }, { command: "slow" }],
      1000,
    );
    expect(result).toEqual({ runs: 0, stopped: "cancelled" });
    expect(shown!.update).toHaveBeenCalled();
    expect(shown!.close).toHaveBeenCalledOnce();
    expect(text(doc)).toBe("a");
  });
});

describe("other commands", () => {
  it("formats and minifies JSON through the commands", async () => {
    const doc = workspace.newFile('{"a":[1,{"b":12345678901234567890}]}\n');
    await tick();
    await runCommand("edit.formatJson");
    expect(text(doc)).toBe('{\n    "a": [\n        1,\n        {\n            "b": 12345678901234567890\n        }\n    ]\n}\n');
    await runCommand("edit.minifyJson");
    expect(text(doc)).toBe('{"a":[1,{"b":12345678901234567890}]}\n');
  });

  it("keeps the line break after JSON that was selected as a line", async () => {
    const doc = workspace.newFile('{"a":1}\n{"b":2}\n');
    await tick();
    workspace.view.dispatch({ selection: { anchor: 0, head: 8 } });
    await runCommand("edit.formatJson");
    expect(text(doc)).toBe('{\n    "a": 1\n}\n{"b":2}\n');
    const other = workspace.newFile('// note\n{ "a": 1 }\n  rest');
    await tick();
    workspace.view.dispatch({ selection: { anchor: 7, head: 21 } });
    await runCommand("edit.minifyJson");
    expect(text(other)).toBe('// note\n{"a":1}\n  rest');
  });

  it("every menu entry refers to a command that exists", () => {
    for (const { label, entries } of menuDefinitions) {
      for (const entry of entries) {
        const id = typeof entry === "string" ? entry : "command" in entry ? entry.command : "-";
        if (id !== "-") expect(getCommand(id), `${label}: ${id}`).toBeDefined();
      }
    }
  });
});
