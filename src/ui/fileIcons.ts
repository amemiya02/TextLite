// File-type icons for the explorer, tabs, pickers and search results.
//
// The icon data (~128 KB of Material Icon Theme SVGs and mappings) is loaded
// lazily in its own async chunk so cold startup parses less JavaScript. Any
// icon spans created before the chunk finishes loading are upgraded in place
// as soon as it resolves; every icon name shares one lazily inserted CSS rule.

import { findLanguage } from "../editor/languages";

const DEFAULT_ICON = "file";

type IconData = typeof import("./fileIcons.data");
type Pending = { kind: "file"; filename: string; language?: string | null } | { kind: "folder"; open: boolean };

let data: IconData | null = null;
let loading: Promise<void> | null = null;
let byExtension: Map<string, string> | null = null;
let byFileName: Map<string, string> | null = null;
const byLanguage = new Map<string, string | null>();
const pending = new Map<HTMLElement, Pending>();

function lookupTable(source: Record<string, string>): Map<string, string> {
  const table = new Map<string, string>();
  for (const [name, keys] of Object.entries(source)) {
    for (const key of keys.split(" ")) table.set(key, name);
  }
  return table;
}

/** Loads the icon table and SVG definitions once, upgrading any pending spans. */
export function loadFileIcons(): Promise<void> {
  if (data) return Promise.resolve();
  loading ??= import("./fileIcons.data").then((mod) => {
    data = mod;
    byExtension = lookupTable(mod.EXTENSIONS);
    byFileName = lookupTable(mod.FILE_NAMES);
    for (const [el, spec] of pending) {
      const iconName = spec.kind === "folder" ? (spec.open ? "folder-open" : "folder") : fileIconName(spec.filename, spec.language);
      el.className = className(iconName);
    }
    pending.clear();
  });
  return loading;
}

/** The icon for a file name, or null when unknown (or before icon data loads). */
export function iconForName(filename: string): string | null {
  if (!byExtension || !byFileName) return null;
  const name = filename.toLowerCase();
  const exact = byFileName.get(name);
  if (exact) return exact;
  // "a.test.ts" is tried as "test.ts" before "ts": the longest known ending wins.
  for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
    const found = byExtension.get(name.slice(dot + 1));
    if (found) return found;
  }
  return null;
}

/** The icon of a language's usual extension, for documents whose name says nothing. */
function iconForLanguage(language: string): string | null {
  if (!byExtension) return null;
  let name = byLanguage.get(language);
  if (name === undefined) {
    name = null;
    for (const extension of findLanguage(language)?.extensions ?? []) {
      name = byExtension.get(extension) ?? null;
      if (name) break;
    }
    byLanguage.set(language, name);
  }
  return name;
}

let sheet: CSSStyleSheet | null = null;
const styled = new Set<string>();

const imageUrl = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

function className(name: string): string {
  if (data && !styled.has(name)) {
    styled.add(name);
    if (!sheet) {
      const style = document.createElement("style");
      document.head.append(style);
      sheet = style.sheet!;
    }
    const svg = data.ICONS[name];
    if (svg) sheet.insertRule(`.fi-${name}{background-image:${imageUrl(svg)}}`, sheet.cssRules.length);
    // Some drawings are too pale for a light background and have a second version.
    const light = data.LIGHT_ICONS[name];
    if (light) {
      sheet.insertRule(`:root[data-theme-kind="light"] .fi-${name}{background-image:${imageUrl(light)}}`, sheet.cssRules.length);
    }
  }
  return `file-icon fi-${name}`;
}

function fileIconName(filename: string, language?: string | null): string {
  return iconForName(filename) ?? (language ? iconForLanguage(language) : null) ?? DEFAULT_ICON;
}

function createSpan(spec: Pending): HTMLElement {
  const el = document.createElement("span");
  el.setAttribute("aria-hidden", "true");
  if (data) {
    el.className = className(spec.kind === "folder" ? (spec.open ? "folder-open" : "folder") : fileIconName(spec.filename, spec.language));
  } else {
    el.className = "file-icon";
    pending.set(el, spec);
    void loadFileIcons();
  }
  return el;
}

/** `language` decides for names without a known ending, such as an untitled Python file. */
export function fileIcon(filename: string, language?: string | null): HTMLElement {
  return createSpan({ kind: "file", filename, language });
}

/** Points an element made by fileIcon() at another file. */
export function setFileIcon(el: HTMLElement, filename: string, language?: string | null): void {
  if (data) {
    const next = className(fileIconName(filename, language));
    if (el.className !== next) el.className = next;
  } else {
    pending.set(el, { kind: "file", filename, language });
    void loadFileIcons();
  }
}

export function folderIcon(open = false): HTMLElement {
  return createSpan({ kind: "folder", open });
}
