// Builds the window: menu bar, sidebar (explorer / search), tabs, editor, status bar.

import type { UiApi } from "../appCommands";
import { commandKey, getCommand, keyLabel } from "../core/commands";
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
    explorer: switchButton("explorer", "files"),
    search: switchButton("search", "search"),
  };
  let currentView: SidebarView = workspace.uiState.sidebarView === "search" ? "search" : "explorer";

  function switchButton(view: SidebarView, iconName: string): HTMLButtonElement {
    return h("button", { class: "sidebar-switch-button", type: "button", onClick: () => pickView(view) }, icon(iconName));
  }

  /** Button titles name the shortcut, which the user can change. */
  function syncTitles(): void {
    const titled: [HTMLButtonElement, string, string][] = [
      [switches.explorer, "Explorer", "view.explorer"],
      [switches.search, "Search in Files", "find.inFiles"],
      [toggle, "Toggle Sidebar", "view.sidebar"],
    ];
    for (const [button, text, command] of titled) {
      const key = keyLabel(commandKey(getCommand(command)));
      const title = key ? `${text} (${key})` : text;
      button.title = title;
      button.setAttribute("aria-label", title);
    }
  }

  /** A click on a view's button opens it; a click on the open one collapses the sidebar. */
  function pickView(view: SidebarView): void {
    if (!settings.get("showSidebar")) {
      showView(view);
      settings.set({ showSidebar: true });
    } else if (view === currentView) {
      settings.set({ showSidebar: false });
    } else {
      showView(view);
    }
  }

  function showView(view: SidebarView): void {
    currentView = view;
    for (const key of Object.keys(views) as SidebarView[]) views[key].hidden = key !== view;
    syncPressed();
    workspace.uiState.sidebarView = view;
    workspace.touchSession();
  }

  /** A view's button reads as pressed only while that view is actually on screen. */
  function syncPressed(): void {
    const open = settings.get("showSidebar");
    for (const key of Object.keys(views) as SidebarView[]) {
      switches[key].setAttribute("aria-pressed", String(open && key === currentView));
    }
  }

  const toggle = h(
    "button",
    { class: "sidebar-switch-button sidebar-toggle", type: "button", onClick: () => settings.toggle("showSidebar") },
    icon("sidebar"),
  );
  syncTitles();
  const switchBar = h(
    "div",
    { class: "sidebar-switch", role: "toolbar", "aria-label": "Sidebar views" },
    switches.explorer,
    switches.search,
    toggle,
  );
  const syncCollapsed = () => {
    const open = settings.get("showSidebar");
    toggle.setAttribute("aria-expanded", String(open));
    switchBar.setAttribute("aria-orientation", open ? "horizontal" : "vertical");
    syncPressed();
    // Keyboard focus must not be left inside a view that is about to disappear.
    const focused = document.activeElement;
    if (!open && focused && (explorer.el.contains(focused) || search.el.contains(focused))) {
      if (workspace.active) workspace.view.focus();
      else toggle.focus();
    }
    // Collapsed, the views are out of the tab order as well as out of sight.
    explorer.el.inert = !open;
    search.el.inert = !open;
  };
  syncCollapsed();
  settings.onChange((changed) => {
    if (changed.includes("showSidebar")) syncCollapsed();
    if (changed.includes("keybindings")) syncTitles();
  });

  const sidebar = h("aside", { class: "sidebar" }, switchBar, explorer.el, search.el);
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
    sidebar.classList.add("resizing");
    let width = settings.get("sidebarWidth");
    const move = (ev: PointerEvent) => {
      width = clamp(ev.clientX - sidebar.getBoundingClientRect().left, 150, Math.min(700, window.innerWidth - 200));
      document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
    };
    const up = () => {
      resizer.removeEventListener("pointermove", move);
      resizer.classList.remove("active");
      sidebar.classList.remove("resizing");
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

  // A folder opened while the sidebar is collapsed would otherwise load out of sight.
  workspace.events.on("folderOpened", () => {
    if (settings.get("showSidebar")) return;
    showView("explorer");
    settings.set({ showSidebar: true });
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
