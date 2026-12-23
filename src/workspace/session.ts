// The session file: which tabs, folder and split come back at the next start.

import type { Eol } from "../core/backend";

export type SplitDirection = "row" | "column";

export interface SessionTab {
  id: string;
  path: string | null;
  name: string;
  dirty: boolean;
  /** Which version of the file the unsaved text is based on. 0 when that is not known. */
  mtime: number;
  cursor: number;
  encoding: string;
  bom: boolean;
  encodingForced: boolean;
  eol: Eol | null;
  metaDirty: boolean;
  /** Only when it was picked by hand. */
  language: string | null;
  bookmarks: number[];
}

export interface Session {
  folder: string | null;
  active: string | null;
  split: { direction: SplitDirection; focused: 0 | 1; docs: (string | null)[] } | null;
  tabs: SessionTab[];
  recentFiles: string[];
  recentFolders: string[];
  ui: Record<string, unknown>;
}

type Json = Record<string, unknown>;
const object = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const string = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === "string");

function readTab(data: unknown): SessionTab | null {
  const tab = object(data);
  if (typeof tab.id !== "string" || typeof tab.name !== "string") return null;
  return {
    id: tab.id,
    name: tab.name,
    path: string(tab.path),
    dirty: !!tab.dirty,
    mtime: Number(tab.mtime) || 0,
    cursor: Number(tab.cursor) || 0,
    encoding: string(tab.encoding) || "UTF-8",
    bom: !!tab.bom,
    encodingForced: !!tab.encodingForced,
    eol: tab.eol === "crlf" || tab.eol === "lf" || tab.eol === "cr" ? tab.eol : null,
    metaDirty: !!tab.metaDirty,
    language: string(tab.language),
    bookmarks: list(tab.bookmarks).filter((n): n is number => Number.isInteger(n)).slice(0, 5000),
  };
}

/** Never throws and fills every gap: a damaged file costs as little as possible. */
export function readSession(raw: string | null): { session: Session; damaged: boolean } {
  let data: Json = {};
  let damaged = false;
  try {
    data = object(raw ? JSON.parse(raw) : null);
  } catch {
    damaged = true;
  }
  const split = object(data.split);
  const focused = split.focused;
  return {
    damaged,
    session: {
      folder: string(data.folder),
      active: string(data.active),
      split:
        Array.isArray(split.docs) && (focused === 0 || focused === 1)
          ? { direction: split.direction === "column" ? "column" : "row", focused, docs: split.docs.map(string) }
          : null,
      tabs: list(data.tabs).map(readTab).filter((t) => t !== null),
      recentFiles: strings(data.recentFiles),
      recentFolders: strings(data.recentFolders),
      ui: object(data.ui),
    },
  };
}

export const writeSession = (session: Session): string => JSON.stringify({ version: 1, ...session });
