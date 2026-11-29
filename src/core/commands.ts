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
/** Key -> command, after the user's overrides have been applied. */
const keymap = new Map<string, Command>();
/** The user's shortcuts by command id; null removes the command's shortcut. */
let overrides = new Map<string, string | null>();

export function registerCommands(list: Command[]): void {
  for (const command of list) commands.set(command.id, command);
  rebuildKeymap();
}

function rebuildKeymap(): void {
  keymap.clear();
  for (const command of commands.values()) {
    if (overrides.has(command.id)) continue;
    for (const key of [command.key, ...(command.altKeys ?? [])]) {
      if (key) keymap.set(key, command);
    }
  }
  // Overrides go in last, so a user's shortcut wins over another command's default.
  for (const [id, key] of overrides) {
    const command = commands.get(id);
    if (command && key) keymap.set(key, command);
  }
}

/**
 * Applies the user's shortcut overrides (the `keybindings` setting).
 * Returns a description of each entry that could not be used.
 */
export function setKeyOverrides(bindings: Record<string, string>): string[] {
  const problems: string[] = [];
  const next = new Map<string, string | null>();
  for (const [id, text] of Object.entries(bindings)) {
    if (!commands.has(id)) {
      problems.push(`unknown command "${id}"`);
    } else if (text === "") {
      next.set(id, null);
    } else {
      const key = parseKey(text);
      if (key) next.set(id, key);
      else problems.push(`"${text}" is not a usable shortcut for ${id}`);
    }
  }
  overrides = next;
  rebuildKeymap();
  return problems;
}

export function hasKeyOverride(id: string): boolean {
  return overrides.has(id);
}

/** The command a key currently triggers through the global handler. */
export function commandForKey(key: string): Command | undefined {
  return keymap.get(key);
}

/** The shortcut to show for a command: the one that works right now. */
export function commandKey(command: Command | undefined): string | undefined {
  if (!command) return undefined;
  const own = overrides.has(command.id) ? [overrides.get(command.id)] : [command.key, ...(command.altKeys ?? [])];
  for (const key of own) {
    if (key && keymap.get(key) === command) return key;
  }
  // The editor's built-in binding still works unless a global shortcut took the key.
  return command.keyHint && !keymap.has(command.keyHint) ? command.keyHint : undefined;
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

/** A shortcut as plain text, the way it is written in the settings file ("Ctrl+Shift+K"). */
export function keyText(key: string): string {
  const names: Record<string, string> = {
    Mod: isMac ? "Cmd" : "Ctrl",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
  };
  return key
    .split("+")
    .map((p) => names[p] ?? p)
    .join("+");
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

const NAMED_KEYS = new Set([
  "Tab",
  "Enter",
  "Escape",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Insert",
  "Delete",
  "Backspace",
]);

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
  else if (e.code === "Space") key = "Space";
  else return null;
  const parts: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) parts.push("Mod");
  if (isMac && e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** Names accepted in the settings file for keys that are not a single character. */
const KEY_ALIASES: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  esc: "Escape",
  escape: "Escape",
  space: "Space",
  spacebar: "Space",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  home: "Home",
  end: "End",
  insert: "Insert",
  ins: "Insert",
  delete: "Delete",
  del: "Delete",
  backspace: "Backspace",
  plus: "=",
  minus: "-",
};

const PUNCTUATION = new Set(Object.values(CODE_KEYS));

/** A shortcut must not be something the user types: it needs Ctrl/Cmd/Alt, or a function key. */
export function usableKey(key: string): boolean {
  const parts = key.split("+");
  const name = parts[parts.length - 1];
  if (/^F\d{1,2}$/.test(name)) return true;
  if (parts.some((p) => p === "Mod" || p === "Ctrl")) return true;
  if (!parts.includes("Alt")) return false;
  // On macOS, Option plus a character key types a character (Option+L is "@" on some
  // layouts), so only the combinations the app itself ships are accepted there.
  return !(isMac && name.length === 1) || isDefaultKey(key);
}

function isDefaultKey(key: string): boolean {
  for (const command of commands.values()) {
    if (command.key === key || command.altKeys?.includes(key)) return true;
  }
  return false;
}

/** Keys the find bar handles itself; a global shortcut on one of them takes it away there. */
export const FIND_BAR_KEYS = new Set(["Alt+C", "Alt+W", "Alt+R", "Alt+L", "Alt+A", "Alt+Enter", "Mod+Enter"]);

/**
 * Parses a shortcut written by the user ("ctrl+shift+k", "Cmd+Alt+Up", "F6")
 * into the normalised form, or null when it is not a usable shortcut.
 */
export function parseKey(text: string): string | null {
  const tokens = text
    .split("+")
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const mods = new Set<string>();
  let key: string | null = null;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "mod") mods.add("Mod");
    else if (lower === "ctrl" || lower === "control") mods.add(isMac ? "Ctrl" : "Mod");
    else if (lower === "cmd" || lower === "command" || lower === "meta") {
      if (!isMac) return null; // the Windows key belongs to the system
      mods.add("Mod");
    } else if (lower === "alt" || lower === "option" || lower === "opt") mods.add("Alt");
    else if (lower === "shift") mods.add("Shift");
    else if (key != null) return null; // two keys: chords are not supported
    else if (/^[a-z0-9]$/.test(lower)) key = lower.toUpperCase();
    else if (/^f([1-9]|1\d|2[0-4])$/.test(lower)) key = lower.toUpperCase();
    else if (KEY_ALIASES[lower]) key = KEY_ALIASES[lower];
    else if (PUNCTUATION.has(token)) key = token;
    else return null;
  }
  if (!key) return null;
  const parts = ["Mod", "Ctrl", "Alt", "Shift"].filter((m) => mods.has(m));
  parts.push(key);
  const normalised = parts.join("+");
  return usableKey(normalised) ? normalised : null;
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
  const blocked = backend.native && BLOCKED.has(key);
  if (modalOpen()) {
    // Shortcuts are suspended while a dialog is up, but the webview must still not reload.
    if (blocked) e.preventDefault();
    return;
  }
  const command = keymap.get(key);
  if (command && (command.when !== "editor" || editorFocused()) && (!command.enabled || command.enabled())) {
    e.preventDefault();
    e.stopPropagation();
    void runCommand(command.id);
    return;
  }
  if (blocked) e.preventDefault();
}
