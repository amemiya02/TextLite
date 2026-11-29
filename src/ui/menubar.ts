// The application menu bar.

import { h } from "../core/util";
import { closeMenu, openMenu, type MenuEntry } from "./menu";

export interface MenuDefinition {
  label: string;
  entries: MenuEntry[];
}

export function createMenuBar(menus: MenuDefinition[]): HTMLElement {
  let openIndex = -1;
  const buttons: HTMLButtonElement[] = [];

  function show(index: number): void {
    const i = (index + menus.length) % menus.length;
    openIndex = i;
    buttons.forEach((b, n) => b.classList.toggle("open", n === i));
    openMenu(
      menus[i].entries,
      { anchor: buttons[i] },
      {
        minWidth: 240,
        owner: bar,
        onNavigate: (direction) => show(openIndex + direction),
        onClose: () => {
          // Only clear when the menu closed for good, not when switching menus.
          if (openIndex === i) {
            openIndex = -1;
            buttons[i].classList.remove("open");
          }
        },
      },
    );
  }

  const bar = h("div", { class: "menubar", role: "menubar" });
  bar.addEventListener("mousedown", (e) => {
    if (e.target === bar) closeMenu();
  });
  menus.forEach((menu, i) => {
    const button = h("button", { class: "menubar-item", type: "button", role: "menuitem", tabIndex: -1 }, menu.label);
    // mousedown (not click) so the menu opens before focus could move.
    button.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (openIndex === i) {
        closeMenu();
      } else {
        show(i);
      }
    });
    button.addEventListener("mouseenter", () => {
      if (openIndex >= 0 && openIndex !== i) show(i);
    });
    buttons.push(button);
    bar.append(button);
  });
  return bar;
}
