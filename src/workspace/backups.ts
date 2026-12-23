// Copies of unsaved text, written while the user types, so that neither a crash
// nor closing the window loses anything.

import { backend } from "../core/backend";
import { deleteState, loadState, saveState } from "../core/state";
import type { Doc } from "./doc";

const PREFIX = "backup-";
const key = (id: string) => PREFIX + id;

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  /** When the oldest edit that is not backed up was made. */
  since: number;
}

const pending = new Map<string, Pending>();

function cancel(doc: Doc): void {
  clearTimeout(pending.get(doc.id)?.timer);
  pending.delete(doc.id);
}

/** Waits for a pause in typing, but not for ever. */
export function scheduleBackup(doc: Doc): void {
  if (doc.kind !== "file") return;
  const [pause, longest] = doc.large ? [10_000, 60_000] : [1000, 5000];
  const now = Date.now();
  const since = pending.get(doc.id)?.since ?? now;
  cancel(doc);
  const timer = setTimeout(() => void writeBackup(doc), Math.max(0, Math.min(pause, since + longest - now)));
  pending.set(doc.id, { timer, since });
}

/** Resolves to false if the text could not be stored. */
export async function writeBackup(doc: Doc): Promise<boolean> {
  cancel(doc);
  if (!doc.state || doc.kind !== "file") return true;
  try {
    await (doc.dirty ? saveState(key(doc.id), doc.state.doc.toString()) : deleteState(key(doc.id)));
    return true;
  } catch (e) {
    console.warn("backup failed", e);
    return false;
  }
}

export function dropBackup(doc: Doc): Promise<void> {
  cancel(doc);
  return deleteState(key(doc.id)).catch((e) => console.warn("could not remove a backup", e));
}

/** Resolves to null if there is none, and rejects if it cannot be read. */
export const readBackup = (doc: Doc): Promise<string | null> => loadState(key(doc.id));

/** The ids of all documents that have a backup, or null if that cannot be found out. */
export const listBackups = (): Promise<string[] | null> =>
  backend.listState(PREFIX).then((names) => names.map((name) => name.slice(PREFIX.length)), () => null);
