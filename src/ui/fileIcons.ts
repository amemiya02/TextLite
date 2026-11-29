// File-type icons for the explorer, tabs, pickers and search results.
//
// The drawings come from Material Icon Theme (see fileIcons.data.ts). Each one
// is turned into a CSS rule the first time it is needed, so a row costs one
// empty element and every row of a type shares one decoded image.

import { findLanguage } from "../editor/languages";
import { EXTENSIONS, FILE_NAMES, ICONS, LIGHT_ICONS } from "./fileIcons.data";

const DEFAULT_ICON = "file";

function lookupTable(source: Record<string, string>): Map<string, string> {
  const table = new Map<string, string>();
  for (const [name, keys] of Object.entries(source)) {
    for (const key of keys.split(" ")) table.set(key, name);
  }
  return table;
}

const byExtension = lookupTable(EXTENSIONS);
const byFileName = lookupTable(FILE_NAMES);
const byLanguage = new Map<string, string | null>();

/** The icon for a file name, or null when nothing is known about it. */
export function iconForName(filename: string): string | null {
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
  if (!styled.has(name)) {
    styled.add(name);
    if (!sheet) {
      const style = document.createElement("style");
      document.head.append(style);
      sheet = style.sheet!;
    }
    sheet.insertRule(`.fi-${name}{background-image:${imageUrl(ICONS[name])}}`, sheet.cssRules.length);
    // Some drawings are too pale for a light background and have a second version.
    const light = LIGHT_ICONS[name];
    if (light) {
      sheet.insertRule(`:root[data-theme-kind="light"] .fi-${name}{background-image:${imageUrl(light)}}`, sheet.cssRules.length);
    }
  }
  return `file-icon fi-${name}`;
}

function element(name: string): HTMLElement {
  const el = document.createElement("span");
  el.className = className(name);
  el.setAttribute("aria-hidden", "true");
  return el;
}

function fileIconName(filename: string, language?: string | null): string {
  return iconForName(filename) ?? (language ? iconForLanguage(language) : null) ?? DEFAULT_ICON;
}

/** `language` decides for names without a known ending, such as an untitled Python file. */
export function fileIcon(filename: string, language?: string | null): HTMLElement {
  return element(fileIconName(filename, language));
}

/** Points an element made by fileIcon() at another file. */
export function setFileIcon(el: HTMLElement, filename: string, language?: string | null): void {
  const next = className(fileIconName(filename, language));
  if (el.className !== next) el.className = next;
}

export function folderIcon(open = false): HTMLElement {
  return element(open ? "folder-open" : "folder");
}
