// Status bar: cursor position, indentation, encoding, line endings, language.

import type { Eol } from "../core/backend";
import { runCommand } from "../core/commands";
import { h } from "../ui/dom";
import { workspace } from "../workspace/workspace";
import { macroEvents } from "../editor/macros";

const EOL_LABELS: Record<Eol, string> = { lf: "LF", crlf: "CRLF", cr: "CR" };

function encodingLabel(encoding: string, bom: boolean): string {
  if (encoding === "UTF-8") return bom ? "UTF-8 with BOM" : "UTF-8";
  return encoding;
}

export function createStatusBar(): HTMLElement {
  const item = (command: string, title: string) =>
    h("button", { class: "status-item", type: "button", title, onClick: () => runCommand(command) });

  const macro = item("macro.toggle", "Stop recording");
  macro.classList.add("status-recording");
  macro.textContent = "Recording macro";
  macro.hidden = true;
  macroEvents.on("recording", (on) => void (macro.hidden = !on));
  const message = h("span", { class: "status-message" });
  const cursor = item("go.line", "Go to Line");
  const indent = item("editor.indentation", "Change Indentation");
  const encoding = item("file.encoding", "Change Encoding");
  const eol = item("file.eol", "Change Line Endings");
  const language = item("editor.language", "Change Language");
  const right = h("div", { class: "status-right" }, cursor, indent, encoding, eol, language);
  const bar = h("div", { class: "statusbar" }, macro, message, right);

  function updateCursor(): void {
    const doc = workspace.active;
    if (!doc?.state) return;
    const state = workspace.view.state;
    const selection = state.selection;
    const head = selection.main.head;
    const line = state.doc.lineAt(head);
    let text = `Ln ${line.number.toLocaleString()}, Col ${(head - line.from + 1).toLocaleString()}`;
    if (selection.ranges.length > 1) {
      text += `  (${selection.ranges.length} cursors)`;
    } else if (!selection.main.empty) {
      const length = selection.main.to - selection.main.from;
      const lines = state.doc.lineAt(selection.main.to).number - state.doc.lineAt(selection.main.from).number + 1;
      text += lines > 1 ? `  (${lines} lines, ${length.toLocaleString()} selected)` : `  (${length.toLocaleString()} selected)`;
    }
    cursor.textContent = text;
  }

  function updateDoc(): void {
    const doc = workspace.active;
    right.hidden = !doc;
    if (!doc) {
      message.textContent = "";
      return;
    }
    indent.textContent = doc.insertSpaces ? `Spaces: ${doc.indentSize}` : `Tab Size: ${doc.indentSize}`;
    encoding.textContent = encodingLabel(doc.encoding, doc.bom);
    eol.textContent = EOL_LABELS[doc.eol] + (doc.mixedEol ? " (mixed)" : "");
    eol.title = doc.mixedEol ? `This file mixes line endings. Saving writes ${EOL_LABELS[doc.eol]} everywhere.` : "Change Line Endings";
    language.textContent = doc.language;
    const flags = [doc.readonly ? "Read-only" : "", doc.missing ? "Deleted on disk" : "", doc.large ? "Large file mode" : ""].filter(Boolean);
    message.textContent = flags.join(" · ");
    const settingsDoc = doc.kind === "settings";
    encoding.hidden = eol.hidden = settingsDoc;
    updateCursor();
  }

  workspace.events.on("cursor", updateCursor);
  workspace.events.on("active", updateDoc);
  workspace.events.on("doc", (doc) => {
    if (doc === workspace.active) updateDoc();
  });
  updateDoc();
  return bar;
}
