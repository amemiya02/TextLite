// An open document, and the text helpers shared by loading, reloading and saving.

import { Text, type EditorState, type StateEffect } from "@codemirror/state";
import type { Eol } from "../core/backend";
import type { EditorConfigProps } from "../core/editorconfig";

/** Above this many characters the features that look at the whole text are off. */
export const LARGE_CHARS = 4_000_000;

export const LINE_BREAKS: Record<Eol, string> = { lf: "\n", crlf: "\r\n", cr: "\r" };
export const toText = (s: string): Text => Text.of(s.split(/\r\n?|\n/));

export interface Doc {
  id: string;
  kind: "file" | "settings";
  path: string | null;
  name: string;
  /** Null until the document is shown for the first time. */
  state: EditorState | null;
  saved: Text | null;
  dirty: boolean;
  /** The text is as saved, but its line endings were changed. */
  metaDirty: boolean;
  encoding: string;
  bom: boolean;
  encodingForced: boolean;
  eol: Eol;
  /** The file on disk does not end all its lines the same way. */
  mixedEol: boolean;
  mtime: number;
  conflictMtime: number;
  readonly: boolean;
  language: string;
  languageLocked: boolean;
  indentSize: number;
  insertSpaces: boolean;
  indentLocked: boolean;
  editorConfig: EditorConfigProps;
  large: boolean;
  scroll: StateEffect<unknown> | null;
  /** Deleted or moved by another program. */
  missing: boolean;
  /** Has a path, but the file has not been created yet. */
  unsavedNew: boolean;
  /** The save in progress, if any. */
  saving: Promise<boolean> | null;
  restore: { cursor: number; hasBackup: boolean; bookmarks: number[] } | null;
  loading: Promise<boolean> | null;
  autoSaveTimer?: ReturnType<typeof setTimeout>;
}

export const cursorOf = (doc: Doc): number => (doc.state ? doc.state.selection.main.head : (doc.restore?.cursor ?? 0));

/** The single changed region between two texts, or null when they are the same. */
export function changedRegion(before: string, after: string): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  // Keep surrogate pairs whole.
  if (start > 0 && (before.charCodeAt(start - 1) & 0xfc00) === 0xd800) start--;
  if (end > 0 && (before.charCodeAt(before.length - end) & 0xfc00) === 0xdc00) end--;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}
