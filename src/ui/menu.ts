// Popup menus, used by the menu bar and by context menus. Menus never take
// keyboard focus, so commands still act on whatever was focused before.

import { commandKey, getCommand, keyLabel, runCommand } from "../core/commands";
import { clamp, h, icon } from "../core/util";

export type MenuEntry =
  | "separator"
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
  /** Left/right arrow pressed (used by the menu bar to switch menus). */
  onNavigate?: (direction: -1 | 1) => void;
  minWidth?: number;
  /** Clicks inside this element do not dismiss the menu (the opener handles them). */
  owner?: HTMLElement;
}

let current: { close: () => void } | null = null;

export function menuOpen(): boolean {
  return current != null;
}

export function closeMenu(): void {
  current?.close();
}

function resolve(entry: Exclude<MenuEntry, "separator">): ResolvedItem | null {
  if ("command" in entry) {
    const command = getCommand(entry.command);
    if (!command) return null;
    return {
      label: entry.label ?? command.title,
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

/** Opens a menu at a point, or below/beside an anchor element. */
export function openMenu(
  entries: MenuEntry[],
  position: { x: number; y: number } | { anchor: HTMLElement },
  options: MenuOptions = {},
): MenuHandle {
  closeMenu();

  const items: { el: HTMLElement; item: ResolvedItem }[] = [];
  const popup = h("div", { class: "menu-popup", role: "menu" });
  let lastWasSeparator = true;
  for (const entry of entries) {
    if (entry === "separator") {
      if (!lastWasSeparator) popup.append(h("div", { class: "menu-separator", role: "separator" }));
      lastWasSeparator = true;
      continue;
    }
    const item = resolve(entry);
    if (!item) continue;
    lastWasSeparator = false;
    const el = h(
      "div",
      {
        class: `menu-item${item.disabled ? " disabled" : ""}${item.danger ? " danger" : ""}`,
        role: "menuitem",
        "aria-disabled": String(item.disabled),
      },
      h("span", { class: "menu-check" }, item.checked ? icon("check", 14) : null),
      h("span", { class: "menu-label" }, item.label),
      item.key ? h("span", { class: "menu-key" }, item.key) : null,
    );
    el.addEventListener("mouseenter", () => select(items.findIndex((i) => i.el === el)));
    el.addEventListener("click", () => activate(item));
    items.push({ el, item });
    popup.append(el);
  }
  if (popup.lastElementChild?.classList.contains("menu-separator")) popup.lastElementChild.remove();
  if (options.minWidth) popup.style.minWidth = `${options.minWidth}px`;

  let selected = -1;
  function select(index: number): void {
    items[selected]?.el.classList.remove("selected");
    selected = index;
    items[selected]?.el.classList.add("selected");
    items[selected]?.el.scrollIntoView({ block: "nearest" });
  }
  function move(delta: number): void {
    if (items.length === 0) return;
    let index = selected;
    for (let i = 0; i < items.length; i++) {
      index = (index + delta + items.length) % items.length;
      if (!items[index].item.disabled) break;
    }
    select(index);
  }
  function activate(item: ResolvedItem): void {
    if (item.disabled) return;
    close();
    void item.run();
  }

  const onKey = (e: KeyboardEvent) => {
    let handled = true;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(selected < 0 ? 0 : -1);
    else if (e.key === "Home") select(0);
    else if (e.key === "End") select(items.length - 1);
    else if (e.key === "Enter" || e.key === " ") {
      if (items[selected]) activate(items[selected].item);
    } else if (e.key === "ArrowLeft" && options.onNavigate) options.onNavigate(-1);
    else if (e.key === "ArrowRight" && options.onNavigate) options.onNavigate(1);
    else if (e.key === "Tab") close();
    else handled = false;
    // Swallow everything while a menu is open so keys do not reach the editor.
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

  // Keep focus where it was.
  popup.addEventListener("mousedown", (e) => e.preventDefault());
  popup.addEventListener("contextmenu", (e) => e.preventDefault());
  document.body.append(popup);

  const rect = popup.getBoundingClientRect();
  let x: number;
  let y: number;
  if ("anchor" in position) {
    const a = position.anchor.getBoundingClientRect();
    x = a.left;
    y = a.bottom + 2;
    if (y + rect.height > window.innerHeight - 4 && a.top - rect.height - 2 >= 4) y = a.top - rect.height - 2;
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
