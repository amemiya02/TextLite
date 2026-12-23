// "Keyboard Shortcuts": pick a command, record a new key combination.

import {
  allCommands,
  commandForKey,
  commandFullTitle,
  commandKey,
  eventKey,
  FIND_BAR_KEYS,
  getCommand,
  hasKeyOverride,
  keyLabel,
  keyText,
  usableKey,
  type Command,
} from "../core/commands";
import { settings } from "../core/settings";
import { h } from "../ui/dom";
import { runModal } from "../ui/dialogs";
import { filterItems, openQuickPick, type PickItem } from "../ui/quickpick";

type Choice = { action: "save"; key: string } | { action: "remove" } | { action: "reset" } | null;

function captureKey(command: Command): Promise<Choice> {
  return runModal<Choice>((dialog, close) => {
    let key: string | null = null;
    const current = commandKey(command);
    const box = h("div", { class: "key-capture", tabindex: "0", role: "textbox", "aria-label": "Press the new key combination" }, "Press the new key combination");
    const note = h("p", { class: "modal-detail key-capture-note", role: "status" });
    const save = h("button", { class: "button primary", type: "button", disabled: true, onClick: () => key && close({ action: "save", key }) }, "Save");

    function show(next: string | null, problem?: string): void {
      key = next;
      save.disabled = !next;
      box.classList.toggle("has-key", !!next);
      if (next) box.textContent = keyLabel(next);
      note.classList.toggle("problem", !!problem);
      if (problem) {
        note.textContent = problem;
        return;
      }
      const msgs: string[] = [];
      if (next) {
        const taken = commandForKey(next);
        if (taken && taken !== command) msgs.push(`Now used by “${commandFullTitle(taken)}”; saving moves it here.`);
        const builtIn = allCommands().find((c) => c !== command && c.keyHint === next && commandKey(c) === next);
        if (builtIn) msgs.push(`This is the editor's own key for “${commandFullTitle(builtIn)}”; saving replaces it.`);
        if (FIND_BAR_KEYS.has(next)) msgs.push("The find bar uses this key; saving takes it away there.");
      }
      note.textContent = msgs.join(" ");
    }

    box.addEventListener("keydown", (e) => {
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      if (plain && (e.key === "Escape" || e.key === "Tab")) return;
      e.preventDefault();
      e.stopPropagation();
      if (["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"].includes(e.key)) return;
      if (plain && !e.shiftKey && e.key === "Enter") {
        if (key) close({ action: "save", key });
        return;
      }
      const pressed = eventKey(e);
      if (!pressed) show(null, "That key cannot be used in a shortcut.");
      else if (!usableKey(pressed)) show(null, "This key types text. Add Ctrl (or Cmd), or use a function key.");
      else show(pressed);
    });

    dialog.append(
      h("h2", { class: "modal-title" }, "Change Keyboard Shortcut"),
      h("p", { class: "modal-message" }, `${commandFullTitle(command)}${current ? `  (now ${keyLabel(current)})` : ""}`),
      box,
      note,
      h(
        "div",
        { class: "modal-buttons" },
        h("button", { class: "button", type: "button", onClick: () => close(null) }, "Cancel"),
        current && commandForKey(current) === command
          ? h("button", { class: "button", type: "button", onClick: () => close({ action: "remove" }) }, "Remove Shortcut")
          : null,
        hasKeyOverride(command.id)
          ? h("button", { class: "button", type: "button", onClick: () => close({ action: "reset" }) }, "Reset to Default")
          : null,
        save,
      ),
    );
    queueMicrotask(() => box.focus());
  }, null);
}

function apply(command: Command, choice: Exclude<Choice, null>): void {
  const map = { ...settings.get("keybindings") };
  if (choice.action === "save") {
    const taken = commandForKey(choice.key);
    if (taken && taken !== command && hasKeyOverride(taken.id)) {
      if (taken.key || taken.altKeys?.length) map[taken.id] = "";
      else delete map[taken.id];
    }
    if (choice.key === command.key) delete map[command.id];
    else map[command.id] = keyText(choice.key);
  } else if (choice.action === "remove" && (command.key || command.altKeys?.length)) {
    map[command.id] = "";
  } else {
    delete map[command.id];
  }
  settings.set({ keybindings: map });
}

export function openKeybindings(query = ""): void {
  const items = allCommands()
    .filter((c) => c.id !== "prefs.keybindings")
    .map<PickItem>((c) => {
      const key = commandKey(c);
      return { label: commandFullTitle(c), description: hasKeyOverride(c.id) ? "changed" : undefined, hint: key ? keyLabel(key) : "", hintKbd: !!key, data: c.id };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  openQuickPick({
    placeholder: "Choose a command to change its keyboard shortcut",
    value: query,
    maxItems: 400,
    provide: (q) => filterItems(items, q),
    emptyText: () => "No matching commands",
    onAccept(item, q) {
      const command = item && getCommand(item.data as string);
      if (!command) return;
      void captureKey(command).then((choice) => {
        if (choice) apply(command, choice);
        openKeybindings(q);
      });
    },
  });
}
