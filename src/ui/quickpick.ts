// Quick-pick overlay behind Command Palette, Go to File/Line/Symbol, and pickers.
// Uses event delegation so rendering 2,000 rows attaches zero per-row listeners.

import { fuzzyScore } from "../core/fuzzy";
import { h, highlighted, icon, textInput } from "./dom";
import { fileIcon, folderIcon } from "./fileIcons";

export interface PickItem {
  label: string;
  description?: string;
  hint?: string;
  hintKbd?: boolean;
  positions?: number[];
  descriptionPositions?: number[];
  checked?: boolean;
  kind?: "file" | "folder";
  data?: unknown;
}

export interface QuickPickOptions {
  placeholder: string;
  value?: string;
  provide(query: string): PickItem[];
  onAccept(item: PickItem | null, query: string): void;
  onHighlight?(item: PickItem | null): void;
  onCancel?(): void;
  emptyText?(query: string): string;
  initialIndex?(items: PickItem[], query: string): number;
  maxItems?: number;
}

export interface QuickPickHandle {
  refresh(): void;
  close(): void;
}

let current: { close: (cancelled: boolean) => void } | null = null;
export const quickPickOpen = (): boolean => current != null;

const leadingIcon = (item: PickItem) =>
  item.kind === "file" ? fileIcon(item.label) : item.kind === "folder" ? folderIcon() : null;

export function openQuickPick(options: QuickPickOptions): QuickPickHandle {
  current?.close(true);
  const previousFocus = document.activeElement as HTMLElement | null;

  const input = textInput(options.placeholder, options.value ?? "", "quickpick-input", {
    role: "combobox",
    "aria-expanded": "true",
    "aria-controls": "quickpick-list",
  });
  const list = h("div", { class: "quickpick-list", id: "quickpick-list", role: "listbox", "aria-label": options.placeholder });
  const box = h("div", { class: "quickpick" }, h("div", { class: "quickpick-header" }, icon("search", 15), input), list);
  const overlay = h("div", { class: "quickpick-overlay" }, box);

  let items: PickItem[] = [];
  let rows: HTMLElement[] = [];
  let selected = 0;

  function select(index: number, scroll = true): void {
    rows[selected]?.classList.remove("selected");
    rows[selected]?.removeAttribute("aria-selected");
    selected = index;
    const row = rows[selected];
    if (row) {
      row.classList.add("selected");
      row.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", row.id);
      if (scroll) row.scrollIntoView({ block: "nearest" });
    }
    options.onHighlight?.(items[selected] ?? null);
  }

  function render(): void {
    items = options.provide(input.value).slice(0, options.maxItems ?? 100);
    rows = items.map((item, i) =>
      h(
        "div",
        { class: "quickpick-item", role: "option", id: `quickpick-${i}`, dataset: { idx: String(i) } },
        h("span", { class: "quickpick-check" }, item.checked ? icon("check", 14) : leadingIcon(item)),
        h("span", { class: "quickpick-label" }, highlighted(item.label, item.positions)),
        item.description ? h("span", { class: "quickpick-description" }, highlighted(item.description, item.descriptionPositions)) : null,
        item.hint ? h(item.hintKbd ? "kbd" : "span", { class: "quickpick-hint" }, item.hint) : null,
      ),
    );
    if (rows.length === 0) {
      list.replaceChildren(h("div", { class: "quickpick-empty" }, options.emptyText?.(input.value) ?? "No matching results"));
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
    if (!document.activeElement || document.activeElement === document.body) previousFocus?.focus?.();
  }

  function accept(item: PickItem | null): void {
    const query = input.value;
    close(false);
    options.onAccept(item, query);
  }

  list.addEventListener("mousemove", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".quickpick-item");
    if (!row) return;
    const i = Number(row.dataset.idx);
    if (selected !== i) select(i, false);
  });
  list.addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".quickpick-item");
    if (row) accept(items[Number(row.dataset.idx)] ?? null);
  });

  input.addEventListener("input", render);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") select(rows.length ? (selected + 1) % rows.length : 0);
    else if (e.key === "ArrowUp") select(rows.length ? (selected - 1 + rows.length) % rows.length : 0);
    else if (e.key === "PageDown") select(Math.min(rows.length - 1, selected + 10));
    else if (e.key === "PageUp") select(Math.max(0, selected - 10));
    else if (e.key === "Enter") accept(items[selected] ?? null);
    else if (e.key === "Escape") close(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close(true);
    else if (e.target !== input) e.preventDefault();
  });

  document.body.append(overlay);
  const handle = { close };
  current = handle;
  render();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  return { refresh: () => { if (!closed) render(); }, close: () => close(true) };
}

export function filterItems(items: PickItem[], query: string): PickItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const scored: { item: PickItem; score: number }[] = [];
  for (const item of items) {
    const positions: number[] = [];
    const low = item.label.toLowerCase();
    let score = fuzzyScore(q, item.label, low, positions);
    if (score > -Infinity) {
      if (low.includes(q)) score += 20;
      scored.push({ item: { ...item, positions }, score: score + 10 });
    } else if (item.description) {
      const descriptionPositions: number[] = [];
      score = fuzzyScore(q, item.description, item.description.toLowerCase(), descriptionPositions);
      if (score > -Infinity) scored.push({ item: { ...item, descriptionPositions }, score });
    }
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
}

export function pick<T>(
  placeholder: string,
  choices: { label: string; description?: string; value: T; checked?: boolean }[],
  onHighlight?: (value: T | undefined) => void,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const items: PickItem[] = choices.map((c) => ({ label: c.label, description: c.description, checked: c.checked, data: c.value }));
    openQuickPick({
      placeholder,
      provide: (q) => filterItems(items, q),
      onAccept: (item) => resolve(item ? (item.data as T) : undefined),
      onCancel: () => resolve(undefined),
      onHighlight: onHighlight ? (item) => onHighlight(item ? (item.data as T) : undefined) : undefined,
    });
  });
}
