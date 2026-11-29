// Colour themes. Each one is a block of CSS variables in styles/themes.css,
// selected through <html data-theme="...">.

import { backend } from "./core/backend";

export interface Theme {
  id: string;
  label: string;
  dark: boolean;
}

export const themes: Theme[] = [
  { id: "dark", label: "TextLite Dark", dark: true },
  { id: "light", label: "TextLite Light", dark: false },
  { id: "monokai", label: "Monokai", dark: true },
  { id: "nord", label: "Nord", dark: true },
  { id: "dracula", label: "Dracula", dark: true },
  { id: "one-dark", label: "One Dark", dark: true },
  { id: "tokyo-night", label: "Tokyo Night", dark: true },
  { id: "catppuccin-mocha", label: "Catppuccin Mocha", dark: true },
  { id: "gruvbox-dark", label: "Gruvbox Dark", dark: true },
  { id: "github-dark", label: "GitHub Dark", dark: true },
  { id: "solarized-light", label: "Solarized Light", dark: false },
  { id: "github-light", label: "GitHub Light", dark: false },
  { id: "catppuccin-latte", label: "Catppuccin Latte", dark: false },
  { id: "rose-pine-dawn", label: "Rosé Pine Dawn", dark: false },
];

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
let active: Theme = themes[0];

export function resolveTheme(setting: string): Theme {
  if (setting === "auto") return systemDark.matches ? themes[0] : themes[1];
  return themes.find((t) => t.id === setting) ?? themes[0];
}

export function currentTheme(): Theme {
  return active;
}

/** Applies a theme setting ("auto" or an id) to the document and the window chrome. */
export function applyTheme(setting: string): Theme {
  active = resolveTheme(setting);
  const root = document.documentElement;
  root.dataset.theme = active.id;
  root.dataset.themeKind = active.dark ? "dark" : "light";
  root.style.colorScheme = active.dark ? "dark" : "light";
  backend?.setWindowTheme(active.dark);
  return active;
}

export function onSystemThemeChange(fn: () => void): void {
  systemDark.addEventListener("change", fn);
}
