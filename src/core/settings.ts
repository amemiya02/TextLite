// User settings. The schema below is the only place that knows about a setting: its
// type, default and limits, the check on what is read from disk, and the settings
// dialog all come from it.

import { loadState, saveState } from "./state";
import { clamp, debounce, Emitter } from "./util";

const DEFAULT_FONT =
  '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

export type SettingGroup = "Appearance" | "Editor" | "Files";

interface Info {
  /** Without a label a setting is not offered in the dialog: it has a control of its own. */
  label?: string;
  group?: SettingGroup;
  hint?: string;
}
interface Flag extends Info {
  kind: "flag";
  value: boolean;
}
interface Num extends Info {
  kind: "number";
  value: number;
  min: number;
  max: number;
  step: number;
}
interface Text extends Info {
  kind: "text";
  value: string;
}
interface Choice<T extends string> extends Info {
  kind: "choice";
  value: T;
  options: Record<T, string>;
}
interface Theme extends Info {
  kind: "theme";
  value: string;
}
interface Keys extends Info {
  kind: "keys";
  value: Record<string, string>;
}

const info = (group?: SettingGroup, label?: string, hint?: string): Info => ({ group, label, hint });
const flag = (value: boolean, ...about: Parameters<typeof info>): Flag => ({ kind: "flag", value, ...info(...about) });
const number = (value: number, [min, max, step]: [number, number, number], ...about: Parameters<typeof info>): Num => ({ kind: "number", value, min, max, step, ...info(...about) });
const choice = <T extends string>(value: NoInfer<T>, options: Record<T, string>, ...about: Parameters<typeof info>): Choice<T> => ({ kind: "choice", value, options, ...info(...about) });

export const schema = {
  theme: { kind: "theme", value: "auto", ...info("Appearance", "Color theme") } as Theme,
  fontFamily: { kind: "text", value: DEFAULT_FONT, ...info("Appearance", "Font", "The first one that is installed is used") } as Text,
  fontSize: number(14, [8, 40, 1], "Appearance", "Font size"),
  lineHeight: number(1.55, [1, 3, 0.05], "Appearance", "Line height"),
  fontLigatures: flag(false, "Appearance", "Font ligatures", "Draw => and != as single symbols, if the font has them"),
  minimap: flag(true, "Appearance", "Minimap"),
  fileIcons: flag(true, "Appearance", "File icons"),
  showStatusBar: flag(true, "Appearance", "Status bar"),
  showMenuBar: flag(true, "Appearance", "Menu bar", "While hidden, Alt shows it"),
  showSidebar: flag(true),
  sidebarWidth: number(250, [150, 700, 1]),

  tabSize: number(4, [1, 16, 1], "Editor", "Tab size"),
  insertSpaces: flag(true, "Editor", "Indent with spaces"),
  detectIndentation: flag(true, "Editor", "Detect indentation", "Follow what a file already uses"),
  wordWrap: flag(false, "Editor", "Word wrap"),
  lineNumbers: flag(true, "Editor", "Line numbers"),
  indentGuides: flag(true, "Editor", "Indent guides"),
  renderWhitespace: flag(false, "Editor", "Show whitespace"),
  highlightActiveLine: flag(true, "Editor", "Highlight current line"),
  scrollPastEnd: flag(true, "Editor", "Scroll past the end"),
  autoCloseBrackets: flag(true, "Editor", "Close brackets and quotes"),
  autocomplete: flag(true, "Editor", "Suggestions while typing"),

  autoSave: choice("off", { off: "Off", afterDelay: "After a delay", onFocusChange: "When the window loses focus" }, "Files", "Save automatically", "Files that already have a name"),
  autoSaveDelay: number(1000, [200, 60000, 100], "Files", "Delay before saving (ms)"),
  trimTrailingWhitespace: flag(false, "Files", "Trim trailing whitespace on save"),
  insertFinalNewline: flag(false, "Files", "End files with a newline on save"),
  editorConfig: flag(true, "Files", "Use .editorconfig files", "Their rules win over these settings"),
  defaultEol: choice("auto", { auto: "Same as the system", lf: "LF (Unix, macOS)", crlf: "CRLF (Windows)" }, "Files", "Line endings of new files"),
  hotExit: flag(true, "Files", "Keep unsaved text when closing", "Otherwise you are asked to save it"),
  checkForUpdates: flag(true, "Files", "Check for updates at startup"),
  keybindings: { kind: "keys", value: {} } as Keys,
};

type Schema = typeof schema;
export type SettingKey = keyof Schema;
export type Settings = { [K in SettingKey]: Schema[K]["value"] };
export type FlagKey = { [K in SettingKey]: Settings[K] extends boolean ? K : never }[SettingKey];

const KEYS = Object.keys(schema) as SettingKey[];
const defaultSettings = (): Settings => ({ ...Object.fromEntries(KEYS.map((key) => [key, schema[key].value])), keybindings: {} }) as unknown as Settings;
export const defaults: Readonly<Settings> = defaultSettings();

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

function accepted(key: SettingKey, value: unknown): unknown {
  const spec: Flag | Num | Text | Choice<string> | Theme | Keys = schema[key];
  if (typeof value !== typeof spec.value) return undefined;
  switch (spec.kind) {
    case "number":
      return Number.isFinite(value) ? clamp(value as number, spec.min, spec.max) : undefined;
    case "choice":
      return Object.hasOwn(spec.options, value as string) ? value : undefined;
    case "keys":
      return value && !Array.isArray(value) ? stringMap(value as Record<string, unknown>) : undefined;
    case "flag":
      return value;
    default:
      return (value as string).trim() ? value : undefined;
  }
}

/** A complete, valid Settings object made from whatever was read. */
export function sanitize(input: unknown): Settings {
  const out: Record<string, unknown> = defaultSettings();
  if (input && typeof input === "object") {
    for (const key of KEYS) {
      const value = accepted(key, (input as Record<string, unknown>)[key]);
      if (value !== undefined) out[key] = value;
    }
  }
  return out as unknown as Settings;
}

const same = (a: unknown, b: unknown) => a === b || (typeof a === "object" && JSON.stringify(a) === JSON.stringify(b));

const STATE_KEY = "settings.json";
const UNREADABLE_KEY = "settings.unreadable.json";

class SettingsStore {
  private current: Settings = defaultSettings();
  private readonly events = new Emitter<{ change: SettingKey[] }>();
  /** Set if the file is there but could not be read: then it must not be overwritten. */
  private untouchable = false;
  private readonly persist = debounce(() => {
    if (!this.untouchable) void saveState(STATE_KEY, JSON.stringify(this.current, null, 2)).catch(console.error);
  }, 300);

  get value(): Readonly<Settings> {
    return this.current;
  }

  get<K extends SettingKey>(key: K): Settings[K] {
    return this.current[key];
  }

  /**
   * Resolves to what is wrong with the settings file, if anything. Of a damaged one a copy
   * is kept, since the next change overwrites it. One that cannot be read stays as it is.
   */
  async load(): Promise<{ damaged: string | null } | null> {
    let raw: string | null;
    try {
      raw = await loadState(STATE_KEY);
      this.untouchable = false;
    } catch (e) {
      console.warn("Could not load settings, using defaults", e);
      this.untouchable = true;
      return { damaged: null };
    }
    if (!raw) return null;
    try {
      this.current = sanitize(JSON.parse(raw));
      return null;
    } catch {
      await saveState(UNREADABLE_KEY, raw).catch(console.error);
      return { damaged: raw };
    }
  }

  set(patch: Partial<Settings>): void {
    this.replace({ ...this.current, ...patch });
  }

  toggle(key: FlagKey): void {
    this.set({ [key]: !this.current[key] } as Partial<Settings>);
  }

  /** Puts everything back to its default, except the keyboard shortcuts: they are the user's own work. */
  reset(): void {
    this.replace({ keybindings: this.current.keybindings });
  }

  replace(next: unknown): void {
    const clean = sanitize(next);
    const changed = KEYS.filter((key) => !same(clean[key], this.current[key]));
    if (changed.length === 0) return;
    this.current = clean;
    this.persist();
    this.events.emit("change", changed);
  }

  onChange(fn: (changed: SettingKey[]) => void): () => void {
    return this.events.on("change", fn);
  }

  flush(): void {
    this.persist.flush();
  }
}

export const settings = new SettingsStore();
