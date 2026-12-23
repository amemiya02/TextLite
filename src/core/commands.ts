// Command registry and global keyboard shortcuts.

import { backend } from "./backend";
import { Emitter, isMac } from "./util";

export interface Command {
  id: string;
  title: string;
  category?: string;
  key?: string;
  altKeys?: string[];
  keyHint?: string;
  when?: "editor";
  /** Works on the text of the editor, so it can be part of a macro. */
  macro?: boolean;
  run: () => unknown;
  checked?: () => boolean;
  enabled?: () => boolean;
  hidden?: boolean;
}

/** `run` comes before a command starts, `failed` when it threw. */
export const commandEvents = new Emitter<{ run: Command; failed: { command: Command; error: unknown } }>();

const commands = new Map<string, Command>();
const keymap = new Map<string, Command>();
let overrides = new Map<string, string | null>();

export const commandFullTitle = (c: Command): string => (c.category ? `${c.category}: ${c.title}` : c.title);

export function registerCommands(list: Command[]): void {
  for (const c of list) commands.set(c.id, c);
  rebuildKeymap();
}

function rebuildKeymap(): void {
  keymap.clear();
  for (const c of commands.values()) {
    if (overrides.has(c.id)) continue;
    for (const k of [c.key, ...(c.altKeys ?? [])]) if (k) keymap.set(k, c);
  }
  for (const [id, k] of overrides) {
    const c = commands.get(id);
    if (c && k) keymap.set(k, c);
  }
}

export function setKeyOverrides(bindings: Record<string, string>): string[] {
  const problems: string[] = [];
  const next = new Map<string, string | null>();
  for (const [id, text] of Object.entries(bindings)) {
    if (!commands.has(id)) problems.push(`unknown command "${id}"`);
    else if (text === "") next.set(id, null);
    else {
      const k = parseKey(text);
      if (k) next.set(id, k);
      else problems.push(`"${text}" is not a usable shortcut for ${id}`);
    }
  }
  overrides = next;
  rebuildKeymap();
  return problems;
}

export const hasKeyOverride = (id: string): boolean => overrides.has(id);
export const commandForKey = (key: string): Command | undefined => keymap.get(key);
export const getCommand = (id: string): Command | undefined => commands.get(id);
export const allCommands = (): Command[] => [...commands.values()];

export function commandKey(command: Command | undefined): string | undefined {
  if (!command) return undefined;
  const own = overrides.has(command.id) ? [overrides.get(command.id)] : [command.key, ...(command.altKeys ?? [])];
  for (const k of own) if (k && keymap.get(k) === command) return k;
  return command.keyHint && !keymap.has(command.keyHint) ? command.keyHint : undefined;
}

/** Resolves to false if the command failed. */
export async function runCommand(id: string): Promise<boolean> {
  const c = commands.get(id);
  if (!c) console.warn(`Unknown command: ${id}`);
  if (!c || (c.enabled && !c.enabled())) return true;
  commandEvents.emit("run", c);
  try {
    await c.run();
    return true;
  } catch (error) {
    console.error(`Command ${id} failed`, error);
    commandEvents.emit("failed", { command: c, error });
    return false;
  }
}

const ARROWS: Record<string, [string, string]> = {
  ArrowUp: ["↑", "Up"],
  ArrowDown: ["↓", "Down"],
  ArrowLeft: ["←", "Left"],
  ArrowRight: ["→", "Right"],
};
const MAC_MODS: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥", Ctrl: "⌃" };

export function keyLabel(key: string | undefined): string {
  if (!key) return "";
  const parts = key.split("+").map((p) => ARROWS[p]?.[0] ?? p);
  return isMac ? parts.map((p) => MAC_MODS[p] ?? p).join("") : parts.map((p) => (p === "Mod" ? "Ctrl" : p)).join("+");
}

export function keyText(key: string): string {
  return key
    .split("+")
    .map((p) => (p === "Mod" ? (isMac ? "Cmd" : "Ctrl") : (ARROWS[p]?.[1] ?? p)))
    .join("+");
}

const CODE_KEYS: Record<string, string> = {
  Equal: "=", Minus: "-", NumpadAdd: "=", NumpadSubtract: "-", Numpad0: "0",
  Slash: "/", Backslash: "\\", BracketLeft: "[", BracketRight: "]", Comma: ",", Period: ".", Backquote: "`",
};
const NAMED_KEYS = new Set([
  "Tab", "Enter", "Escape", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "Insert", "Delete", "Backspace",
]);
const KEY_ALIASES: Record<string, string> = {
  enter: "Enter", return: "Enter", tab: "Tab", esc: "Escape", escape: "Escape",
  space: "Space", spacebar: "Space", pageup: "PageUp", pgup: "PageUp", pagedown: "PageDown", pgdn: "PageDown",
  up: "ArrowUp", arrowup: "ArrowUp", down: "ArrowDown", arrowdown: "ArrowDown",
  left: "ArrowLeft", arrowleft: "ArrowLeft", right: "ArrowRight", arrowright: "ArrowRight",
  home: "Home", end: "End", insert: "Insert", ins: "Insert", delete: "Delete", del: "Delete",
  backspace: "Backspace", plus: "=", minus: "-",
};
const PUNCTUATION = new Set(Object.values(CODE_KEYS));
const FKEY_RE = /^F([1-9]|1\d|2[0-4])$/i;

export function eventKey(e: KeyboardEvent): string | null {
  if (e.getModifierState?.("AltGraph")) return null;
  let key: string;
  if (/^[a-zA-Z]$/.test(e.key)) key = e.key.toUpperCase();
  else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (CODE_KEYS[e.code]) key = CODE_KEYS[e.code];
  else if (FKEY_RE.test(e.key) || NAMED_KEYS.has(e.key)) key = e.key;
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

function isDefaultKey(key: string): boolean {
  for (const c of commands.values()) if (c.key === key || c.altKeys?.includes(key)) return true;
  return false;
}

export function usableKey(key: string): boolean {
  const parts = key.split("+");
  const name = parts[parts.length - 1];
  if (FKEY_RE.test(name)) return true;
  if (parts.some((p) => p === "Mod" || p === "Ctrl")) return true;
  if (!parts.includes("Alt")) return false;
  return !(isMac && name.length === 1) || isDefaultKey(key);
}

export const FIND_BAR_KEYS = new Set(["Alt+C", "Alt+W", "Alt+R", "Alt+L", "Alt+A", "Alt+Enter", "Mod+Enter"]);

export function parseKey(text: string): string | null {
  // Support literal "+" key at the end (e.g. "Ctrl++" -> "Ctrl+plus").
  const safe = text.trim().replace(/\+\s*\+$/, "+plus");
  const tokens = safe.split("+").map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return null;
  const mods = new Set<string>();
  let key: string | null = null;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "mod") mods.add("Mod");
    else if (lower === "ctrl" || lower === "control") mods.add(isMac ? "Ctrl" : "Mod");
    else if (lower === "cmd" || lower === "command" || lower === "meta") {
      if (!isMac) return null;
      mods.add("Mod");
    } else if (lower === "alt" || lower === "option" || lower === "opt") mods.add("Alt");
    else if (lower === "shift") mods.add("Shift");
    else if (key != null) return null;
    else if (/^[a-z0-9]$/.test(lower) || FKEY_RE.test(lower)) key = lower.toUpperCase();
    else if (KEY_ALIASES[lower]) key = KEY_ALIASES[lower];
    else if (PUNCTUATION.has(token)) key = token;
    else return null;
  }
  if (!key) return null;
  const normalised = [...["Mod", "Ctrl", "Alt", "Shift"].filter((m) => mods.has(m)), key].join("+");
  return usableKey(normalised) ? normalised : null;
}

const BLOCKED = new Set([
  "F5", "Mod+R", "Mod+Shift+R", "F7", "Mod+J", "Mod+U", "Mod+P", "Mod+F", "Mod+G", "F3", "Mod+Shift+P", "Mod+Shift+S",
]);

/** With `suspended`, as behind a dialog, keys only lose what the browser would do with them. */
export function handleGlobalKeydown(e: KeyboardEvent, suspended = false): void {
  // Enter, Escape and the arrows belong to an open input method, not to the field it types into.
  // 229 is what Safari still says when it has already ended the composition.
  if (e.isComposing || e.keyCode === 229) {
    if (!(e.target as Element).closest?.(".cm-content")) e.stopPropagation();
    return;
  }
  const key = eventKey(e);
  if (!key) return;
  const blocked = backend.native && BLOCKED.has(key);
  if (suspended) {
    if (blocked) e.preventDefault();
    return;
  }
  const c = keymap.get(key);
  if (c && (c.when !== "editor" || document.activeElement?.closest(".cm-content") != null) && (!c.enabled || c.enabled())) {
    e.preventDefault();
    e.stopPropagation();
    void runCommand(c.id);
    return;
  }
  if (blocked) e.preventDefault();
}
