// The indexed list of all files in the open folder, for Go to File.

import { backend } from "../core/backend";
import { buildFileIndex, type FileIndex } from "../core/fuzzy";
import { samePath } from "../core/paths";

const STALE_MS = 20_000;

export class ProjectFiles {
  private index: FileIndex | null = null;
  private running: { root: string; done: Promise<void>; wanted: { current: boolean } } | null = null;

  constructor(private readonly onReady: () => void) {}

  /** The list as it is now, or null while there is none. An old one is renewed in the background. */
  get(root: string | null): FileIndex | null {
    if (!root) return null;
    const known = this.index && samePath(this.index.root, root) ? this.index : null;
    if (!known || Date.now() - known.at > STALE_MS) void this.refresh(root);
    return known;
  }

  /** Lists the folder again. A list still being made for another folder is discarded. */
  refresh(root: string): Promise<void> {
    if (this.running && samePath(this.running.root, root)) return this.running.done;
    this.cancel();
    const wanted = { current: true };
    this.running = { root, wanted, done: this.list(root, wanted) };
    return this.running.done;
  }

  clear(): void {
    this.index = null;
    this.cancel();
  }

  private cancel(): void {
    if (this.running) this.running.wanted.current = false;
    this.running = null;
  }

  private async list(root: string, wanted: { current: boolean }): Promise<void> {
    try {
      const { files, truncated } = await backend.listFiles(root);
      if (!wanted.current) return;
      this.index = buildFileIndex(root, files, truncated);
      this.running = null;
      this.onReady();
    } catch (e) {
      console.warn("file index failed", e);
      if (wanted.current) this.running = null;
    }
  }
}
