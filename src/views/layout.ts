// Window shell: menu bar, collapsible sidebar (explorer / search), tabs, editor, status bar.

import { commandKey, getCommand, keyLabel } from "../core/commands";
import { schema, settings } from "../core/settings";
import { clamp } from "../core/util";
import { h, icon } from "../ui/dom";
import { workspace } from "../workspace/workspace";
import { createExplorer, type Explorer } from "./explorer";
import { createMarkdownPreview, type MarkdownPreview } from "./markdownPreview";
import { createMenuBar, type MenuDefinition } from "./menubar";
import { createEditorPanes } from "./editorPanes";
import { createSearchView } from "./searchView";
import { createStatusBar } from "./statusbar";
import { createTabs } from "./tabs";
import { createWelcome } from "./welcome";

type SidebarView = "explorer" | "search";

const SIDEBAR = schema.sidebarWidth;
const KEY_STEP = 16;

/** What commands can do with the window. */
export interface Layout {
  explorer: Explorer;
  preview: MarkdownPreview;
  showSidebar(view: SidebarView): void;
  focusSearch(query?: string): void;
}

export function createLayout(root: HTMLElement, menus: MenuDefinition[]): Layout {
  const panes = createEditorPanes();
  const preview = createMarkdownPreview();

  const explorer = createExplorer();
  const search = createSearchView();
  const views: Record<SidebarView, HTMLElement> = { explorer: explorer.el, search: search.el };
  const switches: Record<SidebarView, HTMLButtonElement> = {
    explorer: h("button", { class: "sidebar-switch-button", type: "button", onClick: () => pickView("explorer") }, icon("files"), h("span", { class: "sidebar-switch-label" }, "Files")),
    search: h("button", { class: "sidebar-switch-button", type: "button", onClick: () => pickView("search") }, icon("search"), h("span", { class: "sidebar-switch-label" }, "Search")),
  };
  let currentView: SidebarView = workspace.uiState.sidebarView === "search" ? "search" : "explorer";

  const toggle = h(
    "button",
    { class: "sidebar-switch-button sidebar-toggle", type: "button", onClick: () => settings.toggle("showSidebar") },
    icon("sidebar"),
  );

  function syncTitles(): void {
    const items: [HTMLButtonElement, string, string][] = [
      [switches.explorer, "Explorer", "view.explorer"],
      [switches.search, "Search in Files", "find.inFiles"],
      [toggle, "Toggle Sidebar", "view.sidebar"],
    ];
    for (const [btn, text, cmd] of items) {
      const k = keyLabel(commandKey(getCommand(cmd)));
      const t = k ? `${text} (${k})` : text;
      btn.title = t;
      btn.setAttribute("aria-label", t);
    }
  }

  function syncPressed(): void {
    const open = settings.get("showSidebar");
    for (const key of Object.keys(views) as SidebarView[]) switches[key].setAttribute("aria-pressed", String(open && key === currentView));
  }

  function showView(view: SidebarView): void {
    currentView = view;
    for (const key of Object.keys(views) as SidebarView[]) views[key].hidden = key !== view;
    syncPressed();
    workspace.uiState.sidebarView = view;
    workspace.touchSession();
  }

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

  syncTitles();
  const switchBar = h("div", { class: "sidebar-switch", role: "toolbar", "aria-label": "Sidebar views" }, switches.explorer, switches.search, toggle);

  const syncCollapsed = () => {
    const open = settings.get("showSidebar");
    toggle.setAttribute("aria-expanded", String(open));
    switchBar.setAttribute("aria-orientation", open ? "horizontal" : "vertical");
    syncPressed();
    const focused = document.activeElement;
    if (!open && focused && (explorer.el.contains(focused) || search.el.contains(focused))) {
      if (workspace.active) workspace.view.focus();
      else toggle.focus();
    }
    explorer.el.inert = !open;
    search.el.inert = !open;
  };
  syncCollapsed();
  settings.onChange((changed) => {
    if (changed.includes("showSidebar")) syncCollapsed();
    if (changed.includes("keybindings")) syncTitles();
    if (changed.includes("sidebarWidth")) announceWidth();
  });

  const sidebar = h("aside", { class: "sidebar" }, switchBar, explorer.el, search.el);
  const resizer = h("div", { class: "sidebar-resizer", role: "separator", tabIndex: 0, "aria-orientation": "vertical", "aria-label": "Resize sidebar", "aria-valuemin": String(SIDEBAR.min), "aria-valuemax": String(SIDEBAR.max) });
  const announceWidth = () => resizer.setAttribute("aria-valuenow", String(settings.get("sidebarWidth")));
  announceWidth();
  const content = h("main", { class: "content" }, createTabs(), h("div", { class: "editor-area" }, panes, ...preview.elements, createWelcome()));
  root.append(createMenuBar(menus), h("div", { class: "main" }, sidebar, resizer, content), createStatusBar());
  showView(currentView);

  resizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    sidebar.classList.add("resizing");
    let width = settings.get("sidebarWidth");
    const left = sidebar.getBoundingClientRect().left;
    const move = (ev: PointerEvent) => {
      width = clamp(ev.clientX - left, SIDEBAR.min, Math.min(SIDEBAR.max, window.innerWidth - 200));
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
  resizer.addEventListener("dblclick", () => settings.set({ sidebarWidth: SIDEBAR.value }));
  resizer.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowLeft" ? -KEY_STEP : e.key === "ArrowRight" ? KEY_STEP : 0;
    if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    settings.set({ sidebarWidth: settings.get("sidebarWidth") + step });
  });

  workspace.events.on("restored", () => { if (workspace.uiState.sidebarView === "search") showView("search"); });
  workspace.events.on("folderOpened", () => {
    if (settings.get("showSidebar")) return;
    showView("explorer");
    settings.set({ showSidebar: true });
  });

  return {
    explorer,
    preview,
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
