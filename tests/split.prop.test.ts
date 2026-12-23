import fc from "fast-check";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Doc } from "../src/workspace/doc";
import { workspace } from "../src/workspace/workspace";
import { startApp } from "./app";

const text = (doc: Doc) => doc.state!.doc.toString();

beforeAll(startApp);

describe("split editor", () => {
  it("property: both panes always agree with the document, whatever happens", async () => {
    // Badly indented braces: typing after one of them re-indents its line.
    const code = "function f() {\n  if (a) {\n      }\n   }\nx\n";
    const ins = fc.oneof(fc.string({ maxLength: 5 }), fc.constantFrom("}", "\n", "x", "{"));
    const step = fc.oneof(
      fc.record({ op: fc.constant("edit" as const), pane: fc.nat(1), at: fc.nat(200), del: fc.nat(6), ins }),
      fc.record({ op: fc.constant("type" as const), pane: fc.nat(1), ins }),
      fc.record({ op: fc.constant("move" as const), pane: fc.nat(1), at: fc.constantFrom(14, 25, 33, 38, 40, 200) }),
      fc.record({ op: fc.constantFrom("undo" as const, "redo" as const), pane: fc.nat(1) }),
      fc.record({ op: fc.constantFrom("split" as const, "swap" as const, "beside" as const, "open" as const, "remove" as const), pane: fc.nat(1) }),
    );
    const complaints = vi.spyOn(console, "error");
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 25 }), async (steps) => {
        for (const d of [...workspace.docs]) await workspace.close(d, { force: true });
        const docs = [workspace.newFile(code), workspace.newFile("alpha\nbeta\n")];
        workspace.setLanguage(docs[0], "JavaScript");
        await vi.waitFor(() => expect(docs[0].state!.languageDataAt("commentTokens", 0).length).toBeGreaterThan(0));
        const original = docs.map(text);
        for (const s of steps) {
          const pane = workspace.panes[s.pane % workspace.panes.length];
          const { view } = pane;
          if (s.op === "edit") {
            const from = Math.min(s.at, view.state.doc.length);
            view.dispatch({ changes: { from, to: Math.min(from + s.del, view.state.doc.length), insert: s.ins }, userEvent: "input.type" });
          } else if (s.op === "type") {
            const { from, to } = view.state.selection.main;
            view.dispatch({ changes: { from, to, insert: s.ins }, selection: { anchor: from + s.ins.length }, userEvent: "input.type" });
          } else if (s.op === "move") {
            view.dispatch({ selection: { anchor: Math.min(s.at, view.state.doc.length) }, userEvent: "select" });
          } else if (s.op === "undo" || s.op === "redo") {
            workspace.focusPane(pane);
            workspace[s.op](view);
          }
          else if (s.op === "split") await workspace.toggleSplit("row");
          else if (s.op === "swap") workspace.focusOtherPane();
          else if (s.op === "beside") await workspace.openBeside(docs[s.pane]);
          else if (s.op === "open") await workspace.activate(docs[s.pane]);
          else workspace.removePane(pane);

          expect(workspace.active).toBe(workspace.focusedPane.doc);
          for (const p of workspace.panes) expect(p.view.state.doc.eq(p.doc!.state!.doc)).toBe(true);
          const shared = workspace.panes.length > 1 && workspace.panes[0].doc === workspace.panes[1].doc;
          expect(workspace.panes.filter((p) => p.mirror).length).toBe(shared ? 1 : 0);
          expect(workspace.focusedPane.mirror).toBe(false);
          // They never had to be brought back in step.
          expect(complaints).not.toHaveBeenCalled();
        }
        // Every edit is still undoable, wherever it was made.
        while (workspace.panes.length > 1) workspace.removePane(workspace.panes[1]);
        for (const [i, d] of docs.entries()) {
          await workspace.activate(d);
          for (let n = 0; n < 60; n++) workspace.undo();
          expect(text(d)).toBe(original[i]);
        }
      }),
      { numRuns: 60 },
    );
  }, 60_000);
});
