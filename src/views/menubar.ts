// The application menu bar: with the mouse, or from the keyboard with Alt or F10.

import { commandForKey, eventKey } from "../core/commands";
import { isMac } from "../core/util";
import { modalOpen } from "../ui/dialogs";
import { h } from "../ui/dom";
import { closeMenu, menuOpen, openMenu, type MenuEntry } from "../ui/menu";
import { quickPickOpen } from "../ui/quickpick";
import { workspace } from "../workspace/workspace";

export interface MenuDefinition {
  label: string;
  entries: MenuEntry[];
}

export function createMenuBar(menus: MenuDefinition[]): HTMLElement {
  let openIndex = -1;
  /** The keyboard is in the bar, or in a menu opened from it. */
  let entered = false;
  let returnTo: HTMLElement | null = null;
  const bar = h("div", { class: "menubar", role: "menubar", "aria-label": "Application menu" });
  const buttons = menus.map((menu, i) =>
    h(
      "button",
      {
        class: "menubar-item",
        type: "button",
        role: "menuitem",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        tabIndex: -1,
        onMousedown(e: MouseEvent) {
          e.preventDefault();
          e.stopPropagation();
          if (openIndex === i) closeMenu();
          else show(i);
        },
        onMouseenter: () => openIndex >= 0 && openIndex !== i && show(i, { instant: true }),
      },
      menu.label,
    ),
  );
  bar.append(...buttons);

  function show(index: number, options: { instant?: boolean; selectFirst?: boolean } = {}): void {
    const i = (index + menus.length) % menus.length;
    openIndex = i;
    buttons.forEach((b, n) => b.setAttribute("aria-expanded", String(n === i)));
    if (entered) buttons[i].focus();
    openMenu(
      menus[i].entries,
      { anchor: buttons[i] },
      {
        minWidth: 240,
        owner: bar,
        ...options,
        onNavigate: (direction) => show(openIndex + direction, { instant: true, selectFirst: options.selectFirst }),
        onClose() {
          // Another menu has already taken over.
          if (openIndex !== i) return;
          openIndex = -1;
          buttons[i].setAttribute("aria-expanded", "false");
          leave();
        },
      },
    );
  }

  /** Moves the focus to the bar, showing it if it is hidden. */
  function enter(): void {
    const from = document.activeElement as HTMLElement | null;
    if (!bar.contains(from)) returnTo = from === document.body ? null : from;
    entered = true;
    bar.classList.add("active");
    buttons[0].focus();
  }

  function leave(): void {
    bar.classList.remove("active");
    if (!entered) return;
    entered = false;
    if (returnTo?.isConnected) returnTo.focus();
    else workspace.view.focus();
    returnTo = null;
    // Without an open file the editor does not take it.
    const left = document.activeElement as HTMLElement | null;
    if (bar.contains(left)) left?.blur();
  }

  bar.addEventListener("mousedown", (e) => {
    if (e.target === bar) closeMenu();
  });
  bar.addEventListener("keydown", (e) => {
    const index = buttons.indexOf(e.target as HTMLButtonElement);
    if (index < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const letter = e.key.length === 1 ? menus.findIndex((m) => m.label.toLowerCase().startsWith(e.key.toLowerCase())) : -1;
    if (step) buttons[(index + step + buttons.length) % buttons.length].focus();
    else if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") show(index, { selectFirst: true });
    else if (letter >= 0) show(letter, { selectFirst: true });
    else if (e.key === "Escape" || e.key === "Tab") leave();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  bar.addEventListener("focusout", (e) => {
    // Not when the whole window loses the focus: that comes back to where it was.
    if (entered && openIndex < 0 && !bar.contains(e.relatedTarget as Node | null) && document.hasFocus()) {
      entered = false;
      returnTo = null;
      bar.classList.remove("active");
    }
  });

  // Alt pressed and let go on its own. macOS uses it for typing and has no such habit.
  let armed = false;
  window.addEventListener("mousedown", () => (armed = false), true);
  window.addEventListener("blur", () => (armed = false));
  window.addEventListener(
    "keydown",
    (e) => {
      armed = !isMac && e.key === "Alt" && !e.repeat && !e.ctrlKey && !e.shiftKey && !e.metaKey;
      if (e.key !== "F10" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || commandForKey(eventKey(e) ?? "")) return;
      if (menuOpen() || modalOpen() || quickPickOpen()) return;
      e.preventDefault();
      if (entered) leave();
      else enter();
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key !== "Alt" || !armed) return;
      armed = false;
      if (modalOpen() || quickPickOpen()) return;
      e.preventDefault();
      if (menuOpen()) closeMenu();
      else if (entered) leave();
      else enter();
    },
    true,
  );
  return bar;
}
