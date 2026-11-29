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
      h("img", { class: "welcome-logo", src: "/icon.svg", alt: "", width: 56, height: 56 }),
      h("h1", null, "TextLite"),
      actions,
      recent,
    ),
  );

  function render(): void {
    actions.replaceChildren(
      ...ACTIONS.map((id) => {
        const command = getCommand(id);
        if (!command) return null;
        return h(
          "button",
          { class: "welcome-action", type: "button", onClick: () => runCommand(id) },
          h("span", null, command.title.replace("…", "")),
          h("kbd", null, keyLabel(commandKey(command))),
        );
      }).filter((x): x is HTMLButtonElement => x != null),
    );
    const files = workspace.recentFiles.slice(0, 6);
    recent.replaceChildren(
      files.length ? h("h2", null, "Recent") : "",
      ...files.map((path) =>
        h(
          "button",
          { class: "welcome-file", type: "button", title: path, onClick: () => workspace.openPath(path) },
          fileIcon(basename(path)),
          h("span", { class: "welcome-file-name" }, basename(path)),
          h("span", { class: "welcome-file-dir" }, dirname(path)),
        ),
      ),
    );
  }

  workspace.events.on("active", (doc) => {
    el.hidden = doc != null;
    if (!doc) render();
  });
  // The shortcuts shown next to the actions can be changed in the settings.
  settings.onChange((changed) => {
    if (changed.includes("keybindings") && !el.hidden) render();
  });
  el.hidden = workspace.active != null;
  render();
  return el;
}
