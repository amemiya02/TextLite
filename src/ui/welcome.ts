// Shown in the editor area when no document is open.

import { commandKey, getCommand, keyLabel, runCommand } from "../core/commands";
import { settings } from "../core/settings";
import { basename, dirname, h } from "../core/util";
import { workspace } from "../core/workspace";
import { fileIcon } from "./fileIcons";

const ACTIONS = ["file.new", "file.open", "file.openFolder", "go.file", "view.palette", "find.inFiles"];

export function createWelcome(): HTMLElement {
  const actions = h("div", { class: "welcome-actions" });
  const recent = h("div", { class: "welcome-recent" });
  const el = h(
    "div",
    { class: "welcome" },
    h(
      "div",
      { class: "welcome-inner" },
      h(
        "div",
        { class: "welcome-brand" },
        h("img", { class: "welcome-logo", src: "/icon.svg", alt: "", width: 48, height: 48 }),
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
    const files = workspace.recentFiles.slice(0, 6);
    recent.replaceChildren(
      files.length ? h("h2", null, "Recent") : "",
      ...files.map((p) =>
        h("button", { class: "welcome-file", type: "button", title: p, onClick: () => workspace.openPath(p) }, fileIcon(basename(p)), h("span", { class: "welcome-file-name" }, basename(p)), h("span", { class: "welcome-file-dir" }, dirname(p))),
      ),
    );
  }

  workspace.events.on("active", (doc) => {
    el.hidden = doc != null;
    if (!doc) render();
  });
  settings.onChange((changed) => {
    if (changed.includes("keybindings") && !el.hidden) render();
  });
  el.hidden = workspace.active != null;
  render();
  return el;
}
