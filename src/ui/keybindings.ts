// "Keyboard Shortcuts": pick a command, press the new key combination.
// The result is stored in the `keybindings` setting.

import {
  FIND_BAR_KEYS,
  allCommands,
  commandForKey,
  commandKey,
  eventKey,
  getCommand,
  hasKeyOverride,
  keyLabel,
  keyText,
  usableKey,
  type Command,
} from "../core/commands";
import { settings } from "../core/settings";
import { h } from "../core/util";
import { runModal } from "./dialogs";
import { filterItems, openQuickPick, type PickItem } from "./quickpick";

type Choice = { action: "save"; key: string } | { action: "remove" } | { action: "reset" } | null;

const fullTitle = (command: Command) => (command.category ? `${command.category}: ${command.title}` : command.title);

/** Asks for a new shortcut for `command`. */
function captureKey(command: Command): Promise<Choice> {
  return runModal<Choice>((dialog, close) => {
    let key: string | null = null;
    const current = commandKey(command);
    const box = h(
      "div",
      { class: "key-capture", tabindex: "0", role: "textbox", "aria-label": "Press the new key combination" },
      "Press the new key combination",
    );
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
      const messages: string[] = [];
      if (next) {
        const taken = commandForKey(next);
        if (taken && taken !== command) messages.push(`Now used by “${fullTitle(taken)}”; saving moves it here.`);
        const builtIn = allCommands().find((c) => c !== command && c.keyHint === next && commandKey(c) === next);
        if (builtIn) messages.push(`This is the editor's own key for “${fullTitle(builtIn)}”; saving replaces it.`);
        if (FIND_BAR_KEYS.has(next)) messages.push("The find bar uses this key; saving takes it away there.");
      }
      note.textContent = messages.join(" ");
    }

    box.addEventListener("keydown", (e) => {
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      // Escape cancels, Tab moves to the buttons, Enter confirms what is shown.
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

    const buttons = [
      h("button", { class: "button", type: "button", onClick: () => close(null) }, "Cancel"),
      // Only a global shortcut can be removed; the editor's built-in keys stay.
      current && commandForKey(current) === command
        ? h("button", { class: "button", type: "button", onClick: () => close({ action: "remove" }) }, "Remove Shortcut")
        : null,
      hasKeyOverride(command.id)
        ? h("button", { class: "button", type: "button", onClick: () => close({ action: "reset" }) }, "Reset to Default")
        : null,
      save,
    ];
    dialog.append(
      h("h2", { class: "modal-title" }, "Change Keyboard Shortcut"),
      h("p", { class: "modal-message" }, `${fullTitle(command)}${current ? `  (now ${keyLabel(current)})` : ""}`),
      box,
      note,
      h("div", { class: "modal-buttons" }, ...buttons),
    );
    queueMicrotask(() => box.focus());
  }, null);
}

function apply(command: Command, choice: Exclude<Choice, null>): void {
  const map = { ...settings.get("keybindings") };
  if (choice.action === "save") {
    // The dialog said the key moves here, so a command that was given it loses it.
    const taken = commandForKey(choice.key);
    if (taken && taken !== command && hasKeyOverride(taken.id)) {
      if (taken.key || taken.altKeys?.length) map[taken.id] = "";
      else delete map[taken.id];
    }
    // Back on its own default key, a command needs no entry.
    if (choice.key === command.key) delete map[command.id];
    else map[command.id] = keyText(choice.key);
  } else if (choice.action === "remove" && (command.key || command.altKeys?.length)) {
    map[command.id] = "";
  } else {
    // "Reset", or "remove" on a command without a default global shortcut.
    delete map[command.id];
  }
  settings.set({ keybindings: map });
}

/** Opens the list of commands with their shortcuts; choosing one changes its shortcut. */
export function openKeybindings(query = ""): void {
  const items = allCommands()
    .filter((c) => c.id !== "prefs.keybindings")
    .map<PickItem>((c) => {
      const key = commandKey(c);
      return {
        label: fullTitle(c),
        description: hasKeyOverride(c.id) ? "changed" : undefined,
        hint: key ? keyLabel(key) : "",
        data: c.id,
      };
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
        // Back to the list, so several shortcuts can be changed in one go.
        openKeybindings(q);
      });
    },
  });
}
