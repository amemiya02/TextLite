// User settings: typed defaults, validation, persistence and change events.

import { backend } from "./backend";
import { clamp, debounce, Emitter } from "./util";

export interface Settings {
  theme: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  fontLigatures: boolean;
  tabSize: number;
  insertSpaces: boolean;
  detectIndentation: boolean;
  wordWrap: boolean;
  lineNumbers: boolean;
  minimap: boolean;
  indentGuides: boolean;
  renderWhitespace: boolean;
  highlightActiveLine: boolean;
  scrollPastEnd: boolean;
  autoCloseBrackets: boolean;
  autocomplete: boolean;
  autoSave: "off" | "afterDelay" | "onFocusChange";
  autoSaveDelay: number;
  trimTrailingWhitespace: boolean;
  insertFinalNewline: boolean;
  editorConfig: boolean;
  defaultEol: "auto" | "lf" | "crlf";
  hotExit: boolean;
  checkForUpdates: boolean;
  showSidebar: boolean;
  sidebarWidth: number;
  showStatusBar: boolean;
  showMenuBar: boolean;
  fileIcons: boolean;
  keybindings: Record<string, string>;
}

export const DEFAULT_FONT =
  '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

export const defaults: Settings = {
  theme: "auto",
  fontFamily: DEFAULT_FONT,
  fontSize: 14,
  lineHeight: 1.55,
  fontLigatures: false,
  tabSize: 4,
  insertSpaces: true,
  detectIndentation: true,
  wordWrap: false,
  lineNumbers: true,
  minimap: true,
  indentGuides: true,
  renderWhitespace: false,
  highlightActiveLine: true,
  scrollPastEnd: true,
  autoCloseBrackets: true,
  autocomplete: true,
  autoSave: "off",
  autoSaveDelay: 1000,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  editorConfig: true,
  defaultEol: "auto",
  hotExit: true,
  checkForUpdates: true,
  showSidebar: true,
  sidebarWidth: 250,
  showStatusBar: true,
  showMenuBar: true,
  fileIcons: true,
  keybindings: {},
};

const RANGES: Partial<Record<keyof Settings, [number, number]>> = {
  fontSize: [8, 40],
  lineHeight: [1, 3],
  tabSize: [1, 16],
  autoSaveDelay: [200, 60000],
  sidebarWidth: [150, 700],
};

const ENUMS: Partial<Record<keyof Settings, readonly string[]>> = {
  autoSave: ["off", "afterDelay", "onFocusChange"],
  defaultEol: ["auto", "lf", "crlf"],
};

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function stringMap(input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of Object.keys(input).sort().slice(0, 500)) {
    if (UNSAFE_KEYS.has(name)) continue;
    const value = input[name];
    if (typeof value === "string" && value.length <= 80) out[name] = value.trim();
  }
  return out;
}

const same = (a: unknown, b: unknown) =>
  a === b || (a != null && b != null && typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

/** Returns a complete, valid Settings object (never sharing mutable refs with `defaults`). */
export function sanitize(input: unknown): Settings {
  const out: Record<string, unknown> = { ...defaults, keybindings: {} };
  if (input && typeof input === "object") {
    for (const key of Object.keys(defaults) as (keyof Settings)[]) {
      const value = (input as Record<string, unknown>)[key];
      const fallback = defaults[key];
      if (typeof value !== typeof fallback) continue;
      if (typeof fallback === "object") {
        if (value && !Array.isArray(value)) out[key] = stringMap(value as Record<string, unknown>);
      } else if (typeof value === "number") {
        if (!Number.isFinite(value)) continue;
        const range = RANGES[key];
        out[key] = range ? clamp(value, range[0], range[1]) : value;
      } else if (typeof value === "string") {
        const allowed = ENUMS[key];
        if ((allowed && !allowed.includes(value)) || !value.trim()) continue;
        out[key] = value;
      } else {
        out[key] = value;
      }
    }
  }
  return out as unknown as Settings;
}

const STATE_KEY = "settings.json";

class SettingsStore {
  private current: Settings = { ...defaults, keybindings: {} };
  private readonly events = new Emitter<{ change: (keyof Settings)[] }>();
  private readonly persist = debounce(() => {
    void backend.saveState(STATE_KEY, JSON.stringify(this.current, null, 2)).catch(console.error);
  }, 300);

  get value(): Readonly<Settings> {
    return this.current;
  }

  get<K extends keyof Settings>(key: K): Settings[K] {
    return this.current[key];
  }

  async load(): Promise<void> {
    try {
      const raw = await backend.loadState(STATE_KEY);
      if (raw) this.current = sanitize(JSON.parse(raw));
    } catch (e) {
      console.warn("Could not load settings, using defaults", e);
    }
  }

  set(patch: Partial<Settings>): void {
    this.replace({ ...this.current, ...patch });
  }

  toggle(key: { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings]): void {
    this.set({ [key]: !this.current[key] } as Partial<Settings>);
  }

  replace(next: unknown): void {
    const clean = sanitize(next);
    const changed = (Object.keys(defaults) as (keyof Settings)[]).filter((k) => !same(clean[k], this.current[k]));
    if (changed.length === 0) return;
    this.current = clean;
    this.persist();
    this.events.emit("change", changed);
  }

  onChange(fn: (changed: (keyof Settings)[]) => void): () => void {
    return this.events.on("change", fn);
  }

  flush(): void {
    this.persist.flush();
  }
}

export const settings = new SettingsStore();
