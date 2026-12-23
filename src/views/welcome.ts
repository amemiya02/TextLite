// Shown in the editor area when no document is open.

import { commandKey, getCommand, keyLabel, runCommand } from "../core/commands";
import { settings } from "../core/settings";
import { basename, dirname, samePath } from "../core/paths";
import { h } from "../ui/dom";
import { workspace } from "../workspace/workspace";
import { fileIcon, folderIcon } from "../ui/fileIcons";

const MAX_FOLDERS = 3;
const MAX_FILES = 5;
const ACTIONS = ["file.new", "file.open", "file.openFolder", "go.file", "view.palette", "find.inFiles"];

export function createWelcome(): HTMLElement {
  const actions = h("div");
  const recent = h("div");
  const el = h(
    "div",
    { class: "welcome" },
    h(
      "div",
      { class: "welcome-inner" },
      h(
        "div",
        { class: "welcome-brand" },
        h("img", { src: "/icon.svg", alt: "", width: 48, height: 48 }),
        h("div", { class: "welcome-title-group" }, h("h1", null, "TextLite"), h("p", { class: "welcome-subtitle" }, "Fast, focused text & code editing")),
      ),
      actions,
      recent,
    ),
  );

  function render(): void {
    actions.replaceChildren(
      ...ACTIONS.map((id) => {
        const c = getCommand(id);
        if (!c) return null;
        return h("button", { class: "welcome-action", type: "button", onClick: () => runCommand(id) }, h("span", null, c.title.replace("…", "")), h("kbd", null, keyLabel(commandKey(c))));
      }).filter((x): x is HTMLButtonElement => x != null),
    );
    const row = (path: string, icon: HTMLElement, open: () => unknown) =>
      h("button", { class: "welcome-file", type: "button", title: path, onClick: open }, icon, h("span", { class: "welcome-file-name" }, basename(path)), h("span", { class: "welcome-file-dir" }, h("bdi", null, dirname(path))));
    const rows = [
      ...workspace.recentFolders.filter((p) => !samePath(p, workspace.folder)).slice(0, MAX_FOLDERS).map((p) => row(p, folderIcon(), () => workspace.setFolder(p))),
      ...workspace.recentFiles.slice(0, MAX_FILES).map((p) => row(p, fileIcon(basename(p)), () => workspace.openPath(p))),
    ];
    recent.replaceChildren(...(rows.length ? [h("h2", null, "Recent"), ...rows] : []));
  }

  workspace.events.on("active", (doc) => {
    el.hidden = doc != null;
    if (!doc) render();
  });
  workspace.events.on("folder", () => !el.hidden && render());
  settings.onChange((changed) => {
    if (changed.includes("keybindings") && !el.hidden) render();
  });
  el.hidden = workspace.active != null;
  render();
  return el;
}
