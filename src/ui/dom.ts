// Building blocks of the interface: elements, icons, buttons and fields.

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> | null;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      // On unless it is turned off.
      if (key === "spellcheck") el.spellcheck = value === true;
      if (value == null || value === false) continue;
      if (key === "class") el.className = String(value);
      else if (key === "dataset") Object.assign(el.dataset, value);
      else if (key.startsWith("on") && typeof value === "function") {
        el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      } else if (key in el && key !== "list" && key !== "form") {
        (el as unknown as Record<string, unknown>)[key] = value;
      } else {
        el.setAttribute(key, value === true ? "" : String(value));
      }
    }
  }
  for (const child of children) {
    if (child != null && child !== false) el.append(child);
  }
  return el;
}

const ICONS = {
  files: '<path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5L9.5 1.5Z"/><path d="M9.5 1.5V5H13"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/>',
  sidebar: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6 3v10"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  chevron: '<path d="m6 3.5 4.5 4.5L6 12.5"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  newFile: '<path d="M9 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4"/><path d="M9 1.5 13 5v2.5M9 1.5V5h4"/><path d="M12 10v5M9.5 12.5h5"/>',
  newFolder: '<path d="M8 13H2.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h3.2l1.5 1.6h6.3a1 1 0 0 1 1 1V8"/><path d="M12.5 10v5M10 12.5h5"/>',
  refresh: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2v3h-3"/>',
  collapse: '<path d="M3 5.5 8 2l5 3.5M3 10.5 8 14l5-3.5"/><path d="M5 8h6"/>',
  up: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>',
  down: '<path d="M8 3v10M3.5 8.5 8 13l4.5-4.5"/>',
  check: '<path d="m3 8.5 3.2 3.2L13 5"/>',
  replace: '<path d="M2 5h8.5a2.5 2.5 0 0 1 0 5H8"/><path d="m10 7.5-2.5 2.5L10 12.5"/>',
  replaceAll: '<path d="M2 3.5h8.5a2.5 2.5 0 0 1 0 5H8"/><path d="m10 6-2.5 2.5L10 11"/><path d="M2 13h10"/>',
  selectAll: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>',
  inSelection: '<path d="M5 3H3.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1H5M11 3h1.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H11"/><path d="M6 6.5h4M6 9.5h4"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.5V11M8 5v.1"/>',
  success: '<circle cx="8" cy="8" r="6"/><path d="m5.5 8.3 1.8 1.7 3.2-3.8"/>',
  warning: '<path d="M8 2 14.5 13.5h-13L8 2Z"/><path d="M8 6.5v3M8 11.5v.1"/>',
  error: '<circle cx="8" cy="8" r="6"/><path d="m6 6 4 4M10 6l-4 4"/>',
  undo: '<path d="M3 6.5h6.5a3.5 3.5 0 0 1 0 7H6"/><path d="M5.5 4 3 6.5 5.5 9"/>',
  filter: '<path d="M2.5 4h11M4.5 8h7M6.5 12h3"/>',
  list: '<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.7" cy="4" r=".7"/><circle cx="2.7" cy="8" r=".7"/><circle cx="2.7" cy="12" r=".7"/>',
};

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 16): HTMLElement {
  const span = document.createElement("span");
  span.className = "icon";
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

export function iconButton(name: IconName, title: string, onClick: (e: MouseEvent) => unknown, cls = "", size = 16): HTMLButtonElement {
  return h("button", { class: cls ? `icon-button ${cls}` : "icon-button", type: "button", title, "aria-label": title, onClick }, icon(name, size));
}

export function toggleButton(label: string, title: string, initial: boolean, onToggle: () => void, cls = ""): HTMLButtonElement {
  const btn = h(
    "button",
    { class: cls ? `toggle-button ${cls}` : "toggle-button", type: "button", title, "aria-label": title, "aria-pressed": String(initial) },
    label,
  );
  btn.addEventListener("click", () => {
    btn.setAttribute("aria-pressed", String(btn.getAttribute("aria-pressed") !== "true"));
    onToggle();
  });
  return btn;
}

export const isPressed = (b: HTMLButtonElement): boolean => b.getAttribute("aria-pressed") === "true";

export function textInput(placeholder: string, value = "", cls = "find-input", extra?: Props): HTMLInputElement {
  return h("input", { class: cls, type: "text", placeholder, value, spellcheck: false, autocomplete: "off", "aria-label": placeholder, ...extra });
}

export function highlighted(text: string, positions: readonly number[] | undefined): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!positions || positions.length === 0) {
    frag.append(text);
    return frag;
  }
  let last = 0;
  for (let i = 0; i < positions.length; ) {
    let end = i;
    while (end + 1 < positions.length && positions[end + 1] === positions[end] + 1) end++;
    const from = positions[i];
    const to = Math.min(text.length, positions[end] + 1);
    if (from > last) frag.append(text.slice(last, from));
    if (to > from) frag.append(h("b", null, text.slice(from, to)));
    last = to;
    i = end + 1;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}
