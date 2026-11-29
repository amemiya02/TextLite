// Command registry and global keyboard shortcuts. Every user-visible action is
// a command, so menus, the palette and key bindings all share one definition.

import { modalOpen, toast } from "../ui/dialogs";
import { backend } from "./backend";
import { errorMessage, isMac } from "./util";

export interface Command {
  id: string;
  title: string;
  category?: string;
  /** Global shortcut, e.g. "Mod+Shift+P" (Mod is Ctrl, or Cmd on macOS). */
  key?: string;
  /** Additional global shortcuts for the same command. */
  altKeys?: string[];
  /** Shortcut that is only displayed; the editor or the OS handles it. */
  keyHint?: string;
  /** "editor": the shortcut only fires while the text area has focus. */
  when?: "editor";
  run: () => unknown;
  checked?: () => boolean;
  enabled?: () => boolean;
  /** Hide from the command palette. */
  hidden?: boolean;
}

const commands = new Map<string, Command>();
const keymap = new Map<string, Command>();

export function registerCommands(list: Command[]): void {
  for (const command of list) {
    commands.set(command.id, command);
    for (const key of [command.key, ...(command.altKeys ?? [])]) {
      if (key) keymap.set(key, command);
    }
  }
}

export function getCommand(id: string): Command | undefined {
  return commands.get(id);
}

export function allCommands(): Command[] {
  return [...commands.values()];
}

export async function runCommand(id: string): Promise<void> {
  const command = commands.get(id);
  if (!command) {
    console.warn(`Unknown command: ${id}`);
    return;
  }
  if (command.enabled && !command.enabled()) return;
  try {
    await command.run();
  } catch (e) {
    console.error(`Command ${id} failed`, e);
    toast(`${command.title} failed: ${errorMessage(e)}`, { type: "error" });
  }
}

/** Human-readable shortcut for the current platform. */
export function keyLabel(key: string | undefined): string {
  if (!key) return "";
  const arrows: Record<string, string> = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" };
  const parts = key.split("+").map((p) => arrows[p] ?? p);
  if (isMac) {
    const symbols: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥", Ctrl: "⌃" };
    return parts.map((p) => symbols[p] ?? p).join("");
  }
  return parts.map((p) => (p === "Mod" ? "Ctrl" : p)).join("+");
}

const CODE_KEYS: Record<string, string> = {
  Equal: "=",
  Minus: "-",
  NumpadAdd: "=",
  NumpadSubtract: "-",
  Numpad0: "0",
  Slash: "/",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Backquote: "`",
};

const NAMED_KEYS = new Set(["Tab", "Enter", "Escape", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/** Normalises a key event to the "Mod+Shift+P" form used in command definitions. */
export function eventKey(e: KeyboardEvent): string | null {
  // AltGr reports as Ctrl+Alt on Windows; it types characters, never shortcuts.
  if (e.getModifierState?.("AltGraph")) return null;
  let key: string;
  if (/^[a-zA-Z]$/.test(e.key)) key = e.key.toUpperCase();
  else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (CODE_KEYS[e.code]) key = CODE_KEYS[e.code];
  else if (/^F\d{1,2}$/.test(e.key) || NAMED_KEYS.has(e.key)) key = e.key;
  else return null;
  const parts: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) parts.push("Mod");
  if (isMac && e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** Webview shortcuts that make no sense in an editor (reload, print, caret browsing...). */
const BLOCKED = new Set(["F5", "Mod+R", "Mod+Shift+R", "F7", "Mod+J", "Mod+U", "Mod+P", "Mod+F", "Mod+G", "F3", "Mod+Shift+P", "Mod+Shift+S"]);

function editorFocused(): boolean {
  return document.activeElement?.closest(".cm-content") != null;
}

/** Window-level keydown handler (capture phase). */
export function handleGlobalKeydown(e: KeyboardEvent): void {
  if (e.isComposing) return;
  const key = eventKey(e);
  if (!key) return;
  if (modalOpen()) return;
  const command = keymap.get(key);
  if (command && (command.when !== "editor" || editorFocused()) && (!command.enabled || command.enabled())) {
    e.preventDefault();
    e.stopPropagation();
    void runCommand(command.id);
    return;
  }
  if (backend.native && BLOCKED.has(key)) e.preventDefault();
}
