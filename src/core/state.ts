// The app's own small files: settings, the session, and backups of unsaved text.
//
// The host runs writes on a thread pool, so two writes to one file could finish in
// either order. Here each file has a queue: writes happen in the order they were
// asked for, and one that has been overtaken by a newer one is skipped.

import { backend } from "./backend";

interface Queue {
  tail: Promise<void>;
  /** Number of the newest request. */
  newest: number;
}

const queues = new Map<string, Queue>();

function enqueue(key: string, write: () => Promise<void>): Promise<void> {
  const queue = queues.get(key) ?? { tail: Promise.resolve(), newest: 0 };
  queues.set(key, queue);
  const mine = ++queue.newest;
  const done = queue.tail.then(() => (mine === queue.newest ? write() : undefined));
  queue.tail = done.catch(() => {}).then(() => {
    if (mine === queue.newest) queues.delete(key);
  });
  return done;
}

const TRIES = 3;
const RETRY_MS = 80;

/**
 * Resolves to null if there is no such file. A virus scanner or a sync program may hold a
 * file for a moment, so it tries a few times before it rejects.
 */
export async function loadState(key: string): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await backend.loadState(key);
    } catch (e) {
      if (attempt === TRIES) throw e;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}

/** Resolves once the value is stored, or a newer request for the same file has replaced it. */
export const saveState = (key: string, value: string): Promise<void> => enqueue(key, () => backend.saveState(key, value));
export const deleteState = (key: string): Promise<void> => enqueue(key, () => backend.deleteState(key));

/** Resolves when nothing is waiting to be written, whether or not the writes succeeded. */
export async function stateSettled(): Promise<void> {
  while (queues.size) await Promise.all([...queues.values()].map((queue) => queue.tail));
}
