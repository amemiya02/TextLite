// Builds the window: menu bar, sidebar (explorer / search), tabs, editor, status bar.

import type { UiApi } from "../appCommands";
import { keyLabel } from "../core/commands";
import { settings } from "../core/settings";
import { clamp, h, icon } from "../core/util";
import { workspace } from "../core/workspace";
import { createExplorer, type Explorer } from "./explorer";
import { createMenuBar, type MenuDefinition } from "./menubar";
import { createSearchView } from "./searchView";
import { createStatusBar } from "./statusbar";
import { createTabs } from "./tabs";
import { createWelcome } from "./welcome";

type SidebarView = "explorer" | "search";

export interface Layout extends UiApi {
  explorer: Explorer;
}

export function createLayout(root: HTMLElement, menus: MenuDefinition[]): Layout {
  const editorHost = h("div", { class: "editor-host" });
  workspace.init(editorHost);

  const explorer = createExplorer();
  const search = createSearchView();
  const views: Record<SidebarView, HTMLElement> = { explorer: explorer.el, search: search.el };
  const switches: Record<SidebarView, HTMLButtonElement> = {
    explorer: switchButton("explorer", "files", `Explorer (${keyLabel("Mod+Shift+E")})`),
    search: switchButton("search", "search", `Search in Files (${keyLabel("Mod+Shift+F")})`),
  };
  let currentView: SidebarView = workspace.uiState.sidebarView === "search" ? "search" : "explorer";

  function switchButton(view: SidebarView, iconName: string, title: string): HTMLButtonElement {
    return h(
      "button",
      { class: "sidebar-switch-button", type: "button", title, "aria-label": title, onClick: () => showView(view) },
      icon(iconName),
    );
  }

  function showView(view: SidebarView): void {
    currentView = view;
    for (const key of Object.keys(views) as SidebarView[]) {
      views[key].hidden = key !== view;
      switches[key].setAttribute("aria-pressed", String(key === view));
    }
    workspace.uiState.sidebarView = view;
    workspace.touchSession();
  }

  const sidebar = h(
    "aside",
    { class: "sidebar" },
    h("div", { class: "sidebar-switch", role: "toolbar", "aria-label": "Sidebar views" }, switches.explorer, switches.search),
    explorer.el,
    search.el,
  );
  const resizer = h("div", { class: "sidebar-resizer", role: "separator", "aria-orientation": "vertical" });
  const content = h(
    "main",
    { class: "content" },
    createTabs(),
    h("div", { class: "editor-area" }, editorHost, createWelcome()),
  );
  root.append(createMenuBar(menus), h("div", { class: "main" }, sidebar, resizer, content), createStatusBar());
  showView(currentView);

  // Drag to resize; the width is committed to settings when the drag ends.
  resizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    let width = settings.get("sidebarWidth");
    const move = (ev: PointerEvent) => {
      width = clamp(ev.clientX - sidebar.getBoundingClientRect().left, 150, Math.min(700, window.innerWidth - 200));
      document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
    };
    const up = () => {
      resizer.removeEventListener("pointermove", move);
      resizer.classList.remove("active");
      settings.set({ sidebarWidth: Math.round(width) });
    };
    resizer.addEventListener("pointermove", move);
    resizer.addEventListener("pointerup", up, { once: true });
    resizer.addEventListener("pointercancel", up, { once: true });
  });
  resizer.addEventListener("dblclick", () => settings.set({ sidebarWidth: 250 }));

  // The session may select a different sidebar view once it has loaded.
  workspace.events.on("restored", () => {
    if (workspace.uiState.sidebarView === "search") showView("search");
  });

  return {
    explorer,
    showSidebar(view) {
      if (!settings.get("showSidebar")) settings.set({ showSidebar: true });
      showView(view);
      if (view === "explorer") explorer.focus();
    },
    focusSearch(query) {
      if (!settings.get("showSidebar")) settings.set({ showSidebar: true });
      showView("search");
      search.focus(query);
    },
  };
}
