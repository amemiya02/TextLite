// Popup menus, used by the menu bar and by context menus.

import { commandKey, getCommand, keyLabel, runCommand } from "../core/commands";
import { clamp, h, icon } from "../core/util";

export type MenuEntry =
  | "-"
  | "separator"
  | string
  | { command: string; label?: string }
  | { label: string; run: () => unknown; key?: string; checked?: boolean; disabled?: boolean; danger?: boolean };

interface ResolvedItem {
  label: string;
  key: string;
  checked: boolean;
  disabled: boolean;
  danger: boolean;
  run: () => unknown;
}

export interface MenuHandle {
  close(): void;
}

export interface MenuOptions {
  onClose?: () => void;
  onNavigate?: (direction: -1 | 1) => void;
  minWidth?: number;
  owner?: HTMLElement;
  /** Skip open animation when switching directly from another open menubar menu. */
  instant?: boolean;
}

let current: MenuHandle | null = null;
export const menuOpen = (): boolean => current != null;
export const closeMenu = (): void => current?.close();

function resolve(entry: Exclude<MenuEntry, "-" | "separator">): ResolvedItem | null {
  if (typeof entry === "string" || "command" in entry) {
    const id = typeof entry === "string" ? entry : entry.command;
    const command = getCommand(id);
    if (!command) return null;
    return {
      label: typeof entry === "string" ? command.title : (entry.label ?? command.title),
      key: keyLabel(commandKey(command)),
      checked: command.checked?.() ?? false,
      disabled: command.enabled ? !command.enabled() : false,
      danger: false,
      run: () => runCommand(command.id),
    };
  }
  return {
    label: entry.label,
    key: keyLabel(entry.key),
    checked: !!entry.checked,
    disabled: !!entry.disabled,
    danger: !!entry.danger,
    run: entry.run,
  };
}

export function openMenu(
  entries: MenuEntry[],
  position: { x: number; y: number } | { anchor: HTMLElement },
  options: MenuOptions = {},
): MenuHandle {
  closeMenu();

  const items: { el: HTMLElement; item: ResolvedItem }[] = [];
  const popup = h("div", { class: `menu-popup${options.instant ? " instant" : ""}`, role: "menu" });
  let lastWasSep = true;
  for (const entry of entries) {
    if (entry === "-" || entry === "separator") {
      if (!lastWasSep) popup.append(h("div", { class: "menu-separator", role: "separator" }));
      lastWasSep = true;
      continue;
    }
    const item = resolve(entry);
    if (!item) continue;
    lastWasSep = false;
    const idx = items.length;
    const el = h(
      "div",
      {
        class: `menu-item${item.disabled ? " disabled" : ""}${item.danger ? " danger" : ""}`,
        role: "menuitem",
        dataset: { idx: String(idx) },
        "aria-disabled": String(item.disabled),
      },
      h("span", { class: "menu-check" }, item.checked ? icon("check", 14) : null),
      h("span", { class: "menu-label" }, item.label),
      item.key ? h("span", { class: "menu-key" }, item.key) : null,
    );
    items.push({ el, item });
    popup.append(el);
  }
  if (popup.lastElementChild?.classList.contains("menu-separator")) popup.lastElementChild.remove();
  if (options.minWidth) popup.style.minWidth = `${options.minWidth}px`;

  let selected = -1;
  const select = (index: number) => {
    items[selected]?.el.classList.remove("selected");
    selected = index;
    items[selected]?.el.classList.add("selected");
    items[selected]?.el.scrollIntoView({ block: "nearest" });
  };
  const move = (delta: number) => {
    if (!items.length) return;
    let index = selected;
    for (let i = 0; i < items.length; i++) {
      index = (index + delta + items.length) % items.length;
      if (!items[index].item.disabled) break;
    }
    select(index);
  };
  const activate = (item: ResolvedItem) => {
    if (item.disabled) return;
    close();
    void item.run();
  };

  popup.addEventListener("mousemove", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".menu-item");
    if (row) {
      const i = Number(row.dataset.idx);
      if (i !== selected) select(i);
    }
  });
  popup.addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".menu-item");
    if (row) activate(items[Number(row.dataset.idx)].item);
  });

  const onKey = (e: KeyboardEvent) => {
    let handled = true;
    if (e.key === "Escape" || e.key === "Tab") close();
    else if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(selected < 0 ? 0 : -1);
    else if (e.key === "Home") select(0);
    else if (e.key === "End") select(items.length - 1);
    else if (e.key === "Enter" || e.key === " ") {
      if (items[selected]) activate(items[selected].item);
    } else if (e.key === "ArrowLeft" && options.onNavigate) options.onNavigate(-1);
    else if (e.key === "ArrowRight" && options.onNavigate) options.onNavigate(1);
    else handled = false;
    e.preventDefault();
    e.stopPropagation();
    if (!handled && e.key.length === 1) {
      const ch = e.key.toLowerCase();
      const index = items.findIndex((i) => !i.item.disabled && i.item.label.toLowerCase().startsWith(ch));
      if (index >= 0) select(index);
    }
  };
  const onPointer = (e: Event) => {
    const target = e.target as Node;
    if (!popup.contains(target) && !options.owner?.contains(target)) close();
  };

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    popup.remove();
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("mousedown", onPointer, true);
    window.removeEventListener("blur", close);
    window.removeEventListener("resize", close);
    if (current === handle) current = null;
    options.onClose?.();
  }

  popup.addEventListener("mousedown", (e) => e.preventDefault());
  popup.addEventListener("contextmenu", (e) => e.preventDefault());
  document.body.append(popup);

  const rect = popup.getBoundingClientRect();
  let x: number;
  let y: number;
  if ("anchor" in position) {
    const a = position.anchor.getBoundingClientRect();
    x = a.left;
    y = a.bottom + 3;
    if (y + rect.height > window.innerHeight - 4 && a.top - rect.height - 3 >= 4) y = a.top - rect.height - 3;
  } else {
    x = position.x;
    y = position.y;
    if (y + rect.height > window.innerHeight - 4) y = Math.max(4, y - rect.height);
  }
  popup.style.left = `${clamp(x, 4, Math.max(4, window.innerWidth - rect.width - 4))}px`;
  popup.style.top = `${clamp(y, 4, Math.max(4, window.innerHeight - rect.height - 4))}px`;

  window.addEventListener("keydown", onKey, true);
  window.addEventListener("mousedown", onPointer, true);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);

  const handle = { close };
  current = handle;
  return handle;
}
