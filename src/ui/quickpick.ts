// The quick-pick overlay behind the command palette, Go to File, Go to Line
// and every "choose one of these" prompt.

import { fuzzyScore, h, highlighted, icon } from "../core/util";
import { fileIcon, folderIcon } from "./fileIcons";

export interface PickItem {
  label: string;
  description?: string;
  /** Right-aligned text, e.g. a keyboard shortcut. */
  hint?: string;
  positions?: number[];
  descriptionPositions?: number[];
  checked?: boolean;
  /** Shows an icon in front: for "file", the one that fits the label as a file name. A check mark takes its place. */
  kind?: "file" | "folder";
  data?: unknown;
}

export interface QuickPickOptions {
  placeholder: string;
  value?: string;
  /** Returns the items for a query, already filtered and ordered. */
  provide(query: string): PickItem[];
  onAccept(item: PickItem | null, query: string): void;
  onHighlight?(item: PickItem | null): void;
  onCancel?(): void;
  emptyText?(query: string): string;
  /** Row to select after the list is (re)built; defaults to the first. */
  initialIndex?(items: PickItem[], query: string): number;
  /** Most rows to render (default 100). */
  maxItems?: number;
}

export interface QuickPickHandle {
  refresh(): void;
  close(): void;
}

const MAX_RENDERED = 100;

let current: { close: (cancelled: boolean) => void } | null = null;

export function quickPickOpen(): boolean {
  return current != null;
}

export function closeQuickPick(): void {
  current?.close(true);
}

export function openQuickPick(options: QuickPickOptions): QuickPickHandle {
  current?.close(true);
  const previousFocus = document.activeElement as HTMLElement | null;

  const input = h("input", {
    class: "quickpick-input",
    type: "text",
    placeholder: options.placeholder,
    value: options.value ?? "",
    spellcheck: false,
    autocomplete: "off",
    role: "combobox",
    "aria-expanded": "true",
    "aria-label": options.placeholder,
  });
  const list = h("div", { class: "quickpick-list", role: "listbox" });
  const box = h("div", { class: "quickpick" }, input, list);
  const overlay = h("div", { class: "quickpick-overlay" }, box);

  let items: PickItem[] = [];
  let rows: HTMLElement[] = [];
  let selected = 0;

  function select(index: number, scroll = true): void {
    rows[selected]?.classList.remove("selected");
    selected = index;
    const row = rows[selected];
    if (row) {
      row.classList.add("selected");
      if (scroll) row.scrollIntoView({ block: "nearest" });
    }
    options.onHighlight?.(items[selected] ?? null);
  }

  function render(): void {
    items = options.provide(input.value).slice(0, options.maxItems ?? MAX_RENDERED);
    rows = items.map((item, i) => {
      const row = h(
        "div",
        { class: "quickpick-item", role: "option" },
        h("span", { class: "quickpick-check" }, item.checked ? icon("check", 14) : leadingIcon(item)),
        h("span", { class: "quickpick-label" }, highlighted(item.label, item.positions)),
        item.description
          ? h("span", { class: "quickpick-description" }, highlighted(item.description, item.descriptionPositions))
          : null,
        item.hint ? h("span", { class: "quickpick-hint" }, item.hint) : null,
      );
      row.addEventListener("mousemove", () => {
        if (selected !== i) select(i, false);
      });
      row.addEventListener("click", () => accept(item));
      return row;
    });
    if (rows.length === 0) {
      const text = options.emptyText?.(input.value) ?? "No matching results";
      list.replaceChildren(h("div", { class: "quickpick-empty" }, text));
    } else {
      list.replaceChildren(...rows);
    }
    list.scrollTop = 0;
    selected = 0;
    const initial = options.initialIndex?.(items, input.value) ?? 0;
    select(initial >= 0 && initial < rows.length ? initial : 0);
  }

  let closed = false;
  function close(cancelled: boolean): void {
    if (closed) return;
    closed = true;
    overlay.remove();
    if (current === handle) current = null;
    if (cancelled) options.onCancel?.();
    // Give focus back unless the accepted action moved it somewhere on purpose.
    if (!document.activeElement || document.activeElement === document.body) previousFocus?.focus?.();
  }

  function accept(item: PickItem | null): void {
    const query = input.value;
    close(false);
    options.onAccept(item, query);
  }

  input.addEventListener("input", render);
  input.addEventListener("keydown", (e) => {
    const page = 10;
    if (e.key === "ArrowDown") select(rows.length ? (selected + 1) % rows.length : 0);
    else if (e.key === "ArrowUp") select(rows.length ? (selected - 1 + rows.length) % rows.length : 0);
    else if (e.key === "PageDown") select(Math.min(rows.length - 1, selected + page));
    else if (e.key === "PageUp") select(Math.max(0, selected - page));
    else if (e.key === "Enter") accept(items[selected] ?? null);
    else if (e.key === "Escape") close(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close(true);
    else if (e.target !== input) e.preventDefault(); // keep focus in the input
  });

  document.body.append(overlay);
  const handle = { close };
  current = handle;
  render();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  return {
    refresh: () => {
      if (!closed) render();
    },
    close: () => close(true),
  };
}

function leadingIcon(item: PickItem): HTMLElement | null {
  if (item.kind === "file") return fileIcon(item.label);
  return item.kind === "folder" ? folderIcon() : null;
}

/** Fuzzy-filters items by label and description, best matches first. */
export function filterItems(items: PickItem[], query: string): PickItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const scored: { item: PickItem; score: number }[] = [];
  for (const item of items) {
    const positions: number[] = [];
    let score = fuzzyScore(q, item.label, item.label.toLowerCase(), positions);
    if (score > -Infinity) {
      if (item.label.toLowerCase().includes(q)) score += 20;
      scored.push({ item: { ...item, positions }, score: score + 10 });
    } else if (item.description) {
      const descriptionPositions: number[] = [];
      score = fuzzyScore(q, item.description, item.description.toLowerCase(), descriptionPositions);
      if (score > -Infinity) scored.push({ item: { ...item, descriptionPositions }, score });
    }
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
}

/** Simple "choose one" prompt. Resolves to undefined when dismissed. */
export function pick<T>(
  placeholder: string,
  choices: { label: string; description?: string; value: T; checked?: boolean }[],
  onHighlight?: (value: T | undefined) => void,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const items: PickItem[] = choices.map((c) => ({
      label: c.label,
      description: c.description,
      checked: c.checked,
      data: c.value,
    }));
    openQuickPick({
      placeholder,
      provide: (query) => filterItems(items, query),
      onAccept: (item) => resolve(item ? (item.data as T) : undefined),
      onCancel: () => resolve(undefined),
      onHighlight: onHighlight ? (item) => onHighlight(item ? (item.data as T) : undefined) : undefined,
    });
  });
}
