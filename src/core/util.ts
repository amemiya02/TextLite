// Small shared helpers: platform flags, paths, DOM building, fuzzy matching.

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const isWindows = /Win/.test(navigator.platform);

// ---- paths ----------------------------------------------------------------

export function sepOf(path: string): string {
  return path.includes("\\") ? "\\" : "/";
}

export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const i = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return i < 0 ? trimmed : trimmed.slice(i + 1);
}

export function dirname(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (i < 0) return "";
  // Keep the root ("/" or "C:\").
  if (i === 0 || path[i - 1] === ":") return path.slice(0, i + 1);
  return path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const sep = sepOf(dir);
  const rel = sep === "\\" ? name.replace(/\//g, "\\") : name;
  return dir.endsWith("/") || dir.endsWith("\\") ? dir + rel : dir + sep + rel;
}

/** Comparable form of a path: forward slashes, no trailing slash, case-folded on Windows. */
export function normPath(path: string): string {
  let p = path.replace(/\\/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return isWindows ? p.toLowerCase() : p;
}

export function samePath(a: string | null, b: string | null): boolean {
  return a != null && b != null && normPath(a) === normPath(b);
}

export function isInside(path: string, folder: string): boolean {
  const p = normPath(path);
  const f = normPath(folder);
  return p === f || p.startsWith(f.endsWith("/") ? f : f + "/");
}

export function relativeTo(path: string, folder: string): string {
  if (!isInside(path, folder)) return path;
  return path.slice(folder.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
}

// ---- misc -----------------------------------------------------------------

export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  flush(): void;
  cancel(): void;
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: A | undefined;
  const run = () => {
    timer = undefined;
    if (pending) {
      const args = pending;
      pending = undefined;
      fn(...args);
    }
  };
  const debounced = ((...args: A) => {
    pending = args;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(run, ms);
  }) as Debounced<A>;
  debounced.flush = () => {
    if (timer !== undefined) clearTimeout(timer);
    run();
  };
  debounced.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = undefined;
  };
  return debounced;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

type Listener<T> = (payload: T) => void;

/** Minimal typed event emitter. */
export class Emitter<Events extends Record<string, unknown>> {
  private listeners = new Map<keyof Events, Set<Listener<never>>>();

  on<K extends keyof Events>(event: K, fn: Listener<Events[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn as Listener<never>);
    return () => set.delete(fn as Listener<never>);
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    this.listeners.get(event)?.forEach((fn) => (fn as Listener<Events[K]>)(payload));
  }
}

// ---- DOM ------------------------------------------------------------------

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> | null;

/** Hyperscript-style element builder. `on*` props attach listeners. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === "class") el.className = String(value);
      else if (key === "dataset") Object.assign(el.dataset, value);
      else if (key.startsWith("on") && typeof value === "function") {
        el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      } else if (key in el && key !== "list" && key !== "form") {
        (el as unknown as Record<string, unknown>)[key] = value;
      } else {
        el.setAttribute(key, value === true ? "" : String(value));
      }
    }
  }
  for (const child of children) {
    if (child != null && child !== false) el.append(child);
  }
  return el;
}

const ICONS: Record<string, string> = {
  files:
    '<path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5L9.5 1.5Z"/><path d="M9.5 1.5V5H13"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/>',
  sidebar: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6 3v10"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  chevron: '<path d="m6 3.5 4.5 4.5L6 12.5"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  file: '<path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5L9.5 1.5Z"/><path d="M9.5 1.5V5H13"/>',
  folder:
    '<path d="M1.5 4a1 1 0 0 1 1-1h3.2l1.5 1.6h6.3a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4Z"/>',
  newFile:
    '<path d="M9 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4"/><path d="M9 1.5 13 5v2.5M9 1.5V5h4"/><path d="M12 10v5M9.5 12.5h5"/>',
  newFolder:
    '<path d="M8 13H2.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h3.2l1.5 1.6h6.3a1 1 0 0 1 1 1V8"/><path d="M12.5 10v5M10 12.5h5"/>',
  refresh: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2v3h-3"/>',
  collapse: '<path d="M3 5.5 8 2l5 3.5M3 10.5 8 14l5-3.5"/><path d="M5 8h6"/>',
  up: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>',
  down: '<path d="M8 3v10M3.5 8.5 8 13l4.5-4.5"/>',
  check: '<path d="m3 8.5 3.2 3.2L13 5"/>',
  replace: '<path d="M2 5h8.5a2.5 2.5 0 0 1 0 5H8"/><path d="m10 7.5-2.5 2.5L10 12.5"/>',
  replaceAll:
    '<path d="M2 3.5h8.5a2.5 2.5 0 0 1 0 5H8"/><path d="m10 6-2.5 2.5L10 11"/><path d="M2 13h10"/>',
  selectAll: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>',
  inSelection:
    '<path d="M5 3H3.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1H5M11 3h1.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H11"/><path d="M6 6.5h4M6 9.5h4"/>',
  list:
    '<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.7" cy="4" r=".7"/><circle cx="2.7" cy="8" r=".7"/><circle cx="2.7" cy="12" r=".7"/>',
  clear: '<path d="M2.5 4h11M2.5 8h7M2.5 12h4"/><path d="m10.5 10 3.5 3.5M14 10l-3.5 3.5"/>',
  more: '<circle cx="3.5" cy="8" r=".9"/><circle cx="8" cy="8" r=".9"/><circle cx="12.5" cy="8" r=".9"/>',
};

export function icon(name: keyof typeof ICONS | string, size = 16): HTMLElement {
  const span = document.createElement("span");
  span.className = "icon";
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
  return span;
}

/** Renders `text` with the characters at `positions` wrapped in <b>. */
export function highlighted(text: string, positions: readonly number[] | undefined): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!positions || positions.length === 0) {
    frag.append(text);
    return frag;
  }
  let last = 0;
  let i = 0;
  while (i < positions.length) {
    let end = i;
    while (end + 1 < positions.length && positions[end + 1] === positions[end] + 1) end++;
    const from = positions[i];
    const to = positions[end] + 1;
    if (from > last) frag.append(text.slice(last, from));
    frag.append(h("b", null, text.slice(from, to)));
    last = to;
    i = end + 1;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

// ---- fuzzy matching ---------------------------------------------------------

const WORD_BREAK = /[\s/\\_.\-:]/;

/**
 * Subsequence match of `query` (already lower-cased) against `text`.
 * Returns a score (higher is better) or -Infinity, filling `positions` if given.
 * Greedy and allocation-free so it can run over ~100k paths per keystroke.
 */
export function fuzzyScore(
  query: string,
  text: string,
  lower: string,
  positions?: number[],
  start = 0,
): number {
  let score = 0;
  let ti = start;
  let prev = -2;
  for (let qi = 0; qi < query.length; qi++) {
    const ch = query[qi];
    if (ch === " ") continue;
    const found = lower.indexOf(ch, ti);
    if (found < 0) return -Infinity;
    score += 1;
    if (found === prev + 1) score += 6;
    if (found === start) score += 10;
    else if (WORD_BREAK.test(text[found - 1])) score += 8;
    else if (text[found] !== lower[found] && text[found - 1] === lower[found - 1]) score += 6;
    if (found > prev + 1 && prev >= 0) score -= Math.min(3, (found - prev - 1) * 0.2);
    positions?.push(found);
    prev = found;
    ti = found + 1;
  }
  return score - text.length * 0.02;
}

/** Scores a path, strongly preferring matches inside the file name. */
export function fuzzyPathScore(query: string, path: string, lower: string, positions?: number[]): number {
  const slash = path.lastIndexOf("/") + 1;
  if (!query.includes("/")) {
    const inName = fuzzyScore(query, path, lower, positions, slash);
    if (inName > -Infinity) {
      let bonus = 40;
      const compact = query.replace(/ /g, "");
      if (lower.startsWith(compact, slash)) bonus += 30;
      else if (lower.indexOf(compact, slash) >= 0) bonus += 15;
      return inName + bonus;
    }
    if (positions) positions.length = 0;
  }
  return fuzzyScore(query, path, lower, positions);
}
