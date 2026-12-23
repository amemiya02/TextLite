// The editor area: one pane, or two with a divider and a title bar each.

import { h, iconButton } from "../ui/dom";
import type { Pane } from "../workspace/panes";
import { workspace } from "../workspace/workspace";
import { fileIcon, setFileIcon } from "../ui/fileIcons";
import { createSplitter, storedPercent } from "../ui/splitter";

interface Bar {
  el: HTMLElement;
  icon: HTMLElement;
  name: HTMLElement;
}

export function createEditorPanes(): HTMLElement {
  const host = h("div", { class: "editor-panes" });
  workspace.init(host);

  const bars = new WeakMap<Pane, Bar>();
  const size = () => storedPercent(workspace.uiState.splitSize, 50);
  const applySize = () => {
    for (const pane of workspace.panes) pane.el.style.flexBasis = "";
    if (workspace.panes.length > 1) workspace.panes[0].el.style.flexBasis = `${size()}%`;
  };
  const divider = createSplitter({
    label: "Resize editor panes",
    direction: () => workspace.splitDirection,
    initial: 50,
    get: size,
    set(percent) {
      workspace.uiState.splitSize = percent;
      applySize();
    },
    done: () => workspace.touchSession(),
  });

  function barFor(pane: Pane): Bar {
    let bar = bars.get(pane);
    if (!bar) {
      const icon = fileIcon("");
      const name = h("span", { class: "pane-bar-name" });
      const close = iconButton("close", "Close This Pane", () => workspace.removePane(pane), "", 14);
      const el = h("div", { class: "pane-bar" }, icon, name, h("span", { class: "tab-dot" }), close);
      el.addEventListener("mousedown", (e) => {
        if (close.contains(e.target as Node)) return;
        e.preventDefault();
        workspace.focusPane(pane);
        pane.view.focus();
      });
      pane.el.prepend(el);
      bar = { el, icon, name };
      bars.set(pane, bar);
    }
    return bar;
  }

  function render(): void {
    const { panes, splitDirection } = workspace;
    const split = panes.length > 1;
    host.classList.toggle("split", split);
    host.classList.toggle("column", split && splitDirection === "column");
    if (split) {
      if (panes[1].el.previousElementSibling !== divider) host.insertBefore(divider, panes[1].el);
      divider.setAttribute("aria-orientation", splitDirection === "row" ? "vertical" : "horizontal");
    } else {
      divider.remove();
    }
    applySize();
    for (const pane of panes) {
      const { el, icon, name } = barFor(pane);
      const { doc } = pane;
      pane.el.classList.toggle("focused", pane === workspace.focusedPane);
      el.hidden = !split;
      if (!doc) continue;
      setFileIcon(icon, doc.name, doc.language);
      if (name.textContent !== doc.name) name.textContent = doc.name;
      el.title = doc.path ?? doc.name;
      el.classList.toggle("dirty", doc.dirty);
    }
  }

  workspace.events.on("panes", render);
  workspace.events.on("active", render);
  workspace.events.on("tabs", render);
  workspace.events.on("doc", render);
  workspace.events.on("restored", applySize);
  render();
  return host;
}
