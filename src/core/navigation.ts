// Back / forward through the places the cursor has been, across documents.

import type { ChangeDesc } from "@codemirror/state";

export interface Visit {
  docId: string;
  path: string | null;
  pos: number;
  line: number;
}

/** Moves shorter than this many lines update the current place instead of adding one. */
const NEARBY_LINES = 10;
const MAX_ENTRIES = 100;

export class NavigationHistory {
  private entries: Visit[] = [];
  private index = -1;

  get current(): Visit | null {
    return this.entries[this.index] ?? null;
  }

  visit(place: Visit): void {
    const here = this.current;
    if (here && here.docId === place.docId && Math.abs(here.line - place.line) < NEARBY_LINES) {
      this.entries[this.index] = place;
      return;
    }
    this.entries.length = this.index + 1;
    this.entries.push(place);
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
    this.index = this.entries.length - 1;
  }

  /** Keeps remembered positions on the same text while a document is edited. */
  edited(docId: string, changes: ChangeDesc, lineAt: (pos: number) => number): void {
    for (const entry of this.entries) {
      if (entry.docId !== docId || entry.pos > changes.length) continue;
      entry.pos = changes.mapPos(entry.pos);
      entry.line = lineAt(entry.pos);
    }
  }

  canStep(direction: 1 | -1, reachable: (place: Visit) => boolean): boolean {
    return this.find(direction, reachable) >= 0;
  }

  /** Moves to the next reachable place in a direction and returns it. */
  step(direction: 1 | -1, reachable: (place: Visit) => boolean): Visit | null {
    const target = this.find(direction, reachable);
    if (target < 0) return null;
    this.index = target;
    return this.entries[target];
  }

  private find(direction: 1 | -1, reachable: (place: Visit) => boolean): number {
    for (let i = this.index + direction; i >= 0 && i < this.entries.length; i += direction) {
      if (reachable(this.entries[i])) return i;
    }
    return -1;
  }
}
