// The application menu bar (instant switching between open menus).

import { h } from "../core/util";
import { closeMenu, openMenu, type MenuEntry } from "./menu";

export interface MenuDefinition {
  label: string;
  entries: MenuEntry[];
}

export function createMenuBar(menus: MenuDefinition[]): HTMLElement {
  let openIndex = -1;
  const buttons: HTMLButtonElement[] = [];

  function show(index: number, instant = false): void {
    const i = (index + menus.length) % menus.length;
    openIndex = i;
    buttons.forEach((b, n) => {
      b.classList.toggle("open", n === i);
      b.setAttribute("aria-expanded", String(n === i));
    });
    openMenu(
      menus[i].entries,
      { anchor: buttons[i] },
      {
        minWidth: 240,
        owner: bar,
        instant,
        onNavigate: (direction) => show(openIndex + direction, true),
        onClose: () => {
          if (openIndex === i) {
            openIndex = -1;
            buttons[i].classList.remove("open");
            buttons[i].setAttribute("aria-expanded", "false");
          }
        },
      },
    );
  }

  const bar = h("div", { class: "menubar", role: "menubar", "aria-label": "Application menu" });
  bar.addEventListener("mousedown", (e) => {
    if (e.target === bar) closeMenu();
  });
  menus.forEach((menu, i) => {
    const button = h(
      "button",
      { class: "menubar-item", type: "button", role: "menuitem", "aria-haspopup": "menu", "aria-expanded": "false", tabIndex: -1 },
      menu.label,
    );
    button.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (openIndex === i) closeMenu();
      else show(i, false);
    });
    button.addEventListener("mouseenter", () => {
      if (openIndex >= 0 && openIndex !== i) show(i, true);
    });
    buttons.push(button);
    bar.append(button);
  });
  return bar;
}
