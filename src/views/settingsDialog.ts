// The settings dialog, made from the settings schema. Changes apply at once.

import { runCommand } from "../core/commands";
import { defaults, schema, settings, type SettingGroup, type SettingKey, type Settings } from "../core/settings";
import { themes } from "../core/themes";
import { debounce } from "../core/util";
import { confirmDialog, runModal } from "../ui/dialogs";
import { h, iconButton, textInput } from "../ui/dom";

const GROUPS: SettingGroup[] = ["Appearance", "Editor", "Files"];
/** Settings that only matter while another one has a certain value. */
const DEPENDS: Partial<Record<SettingKey, () => boolean>> = {
  autoSaveDelay: () => settings.get("autoSave") === "afterDelay",
};

interface Control {
  el: HTMLElement;
  /** Shows the current value. */
  sync(): void;
}

const change = (key: SettingKey, value: unknown): void => settings.set({ [key]: value } as Partial<Settings>);

function select(key: SettingKey, groups: { label?: string; options: [string, string][] }[]): Control {
  const options = groups.map(({ label, options }) => {
    const list = options.map(([value, text]) => h("option", { value }, text));
    return label ? h("optgroup", { label }, ...list) : list;
  });
  const el = h("select", { class: "select", onChange: () => change(key, el.value) }, ...options.flat());
  return { el, sync: () => void (el.value = String(settings.get(key))) };
}

function control(key: SettingKey): Control {
  const spec = schema[key];
  switch (spec.kind) {
    case "flag": {
      const el = h("input", { class: "switch", type: "checkbox", role: "switch", onChange: () => change(key, el.checked) });
      return { el, sync: () => void (el.checked = settings.get(key) as boolean) };
    }
    case "number": {
      const el = h("input", {
        class: "text-input number",
        type: "number",
        min: spec.min,
        max: spec.max,
        step: spec.step,
        onInput: () => el.value && el.validity.valid && change(key, el.valueAsNumber),
        // Leaving the field with something impossible in it corrects it.
        onChange: () => (el.value ? change(key, el.valueAsNumber) : undefined, (el.value = String(settings.get(key)))),
      });
      return { el, sync: () => void (Number(el.value) !== settings.get(key) && (el.value = String(settings.get(key)))) };
    }
    case "choice":
      return select(key, [{ options: Object.entries(spec.options) }]);
    case "theme": {
      const named = (dark: boolean): [string, string][] => themes.filter((t) => t.dark === dark).map((t) => [t.id, t.label]);
      return select(key, [{ options: [["auto", "Same as the system"]] }, { label: "Dark", options: named(true) }, { label: "Light", options: named(false) }]);
    }
    default: {
      const apply = debounce(() => change(key, el.value), 400);
      const el = h("input", { class: "text-input", type: "text", spellcheck: false, autocomplete: "off", onInput: apply, onChange: () => (apply.flush(), (el.value = String(settings.get(key)))) });
      return { el, sync: () => void (document.activeElement !== el && (el.value = String(settings.get(key)))) };
    }
  }
}

interface Row {
  el: HTMLElement;
  words: string;
  sync(): void;
}

function createRow(key: SettingKey): Row {
  const { label = key, hint, group } = schema[key];
  const id = `setting-${key}`;
  const { el: input, sync } = control(key);
  input.id = id;
  if (hint) input.setAttribute("aria-describedby", `${id}-hint`);
  const reset = iconButton("undo", `Reset “${label}” to its default`, () => {
    change(key, defaults[key]);
    input.focus();
  }, "setting-reset");
  const el = h(
    "div",
    { class: "setting" },
    h("div", { class: "setting-text" }, h("label", { htmlFor: id }, label), hint ? h("p", { id: `${id}-hint` }, hint) : null),
    reset,
    input,
  );
  return {
    el,
    words: `${label} ${hint ?? ""} ${key} ${group}`.toLowerCase(),
    sync() {
      sync();
      reset.classList.toggle("shown", settings.get(key) !== defaults[key]);
      const applies = DEPENDS[key]?.() ?? true;
      (input as HTMLInputElement).disabled = !applies;
      el.classList.toggle("disabled", !applies);
    },
  };
}

type Next = "prefs.settingsFile" | "prefs.keybindings" | "prefs.resetSettings" | null;

export async function openSettingsDialog(): Promise<void> {
  let unsubscribe = () => {};
  const next = await runModal<Next>((dialog, close) => {
    const keys = (Object.keys(schema) as SettingKey[]).filter((key) => schema[key].label);
    const sections = GROUPS.map((group) => {
      const rows = keys.filter((key) => schema[key].group === group).map(createRow);
      return { el: h("section", null, h("h3", null, group), ...rows.map((r) => r.el)), rows };
    });
    const nothing = h("p", { class: "muted settings-none", hidden: true }, "No setting matches.");
    const filter = textInput("Search settings", "", "text-input");
    filter.type = "search";
    filter.addEventListener("input", () => {
      const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
      for (const { el, rows } of sections) {
        for (const row of rows) row.el.hidden = !words.every((w) => row.words.includes(w));
        el.hidden = rows.every((row) => row.el.hidden);
      }
      nothing.hidden = sections.some((s) => !s.el.hidden);
    });
    const sync = () => sections.forEach((s) => s.rows.forEach((row) => row.sync()));
    unsubscribe = settings.onChange(sync);
    sync();
    const link = (label: string, id: NonNullable<Next>) => h("button", { class: "button quiet", type: "button", onClick: () => close(id) }, label);
    dialog.classList.add("settings");
    dialog.append(
      h("header", { class: "settings-header" }, h("h2", { class: "modal-title" }, "Settings"), filter, iconButton("close", "Close", () => close(null))),
      h("div", { class: "settings-body", tabIndex: -1 }, ...sections.map((s) => s.el), nothing),
      h("footer", { class: "settings-footer" }, link("Keyboard Shortcuts…", "prefs.keybindings"), link("Edit as JSON", "prefs.settingsFile"), link("Reset All…", "prefs.resetSettings")),
    );
    queueMicrotask(() => filter.focus());
  }, null);
  unsubscribe();
  if (next) await runCommand(next);
}

export async function resetSettings(): Promise<void> {
  const answer = await confirmDialog({
    title: "Reset all settings?",
    message: "Every setting goes back to its default. Your keyboard shortcuts stay as they are.",
    buttons: [{ id: "cancel", label: "Cancel", primary: true }, { id: "reset", label: "Reset", danger: true }],
  });
  if (answer === "reset") settings.reset();
}
