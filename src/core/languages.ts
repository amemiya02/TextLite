// Language detection. Grammars are loaded on demand, so only the languages
// actually opened cost anything.

import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

export const PLAIN = "Plain Text";

const SHEBANGS: [RegExp, string][] = [
  [/\b(python[\d.]*)\b/, "Python"],
  [/\b(node|deno|bun)\b/, "JavaScript"],
  [/\b(bash|sh|zsh|ksh|dash|fish)\b/, "Shell"],
  [/\bruby\b/, "Ruby"],
  [/\bperl\b/, "Perl"],
  [/\bphp\b/, "PHP"],
  [/\blua\b/, "Lua"],
];

/** File names the bundled language list does not recognise on its own. */
const EXTRA_NAMES: [RegExp, string][] = [
  [/^\.(bashrc|zshrc|profile|bash_profile|zprofile)$/i, "Shell"],
  [/^(\.gitconfig|\.editorconfig|\.npmrc)$/i, "Properties files"],
  [/\.(env|ini|cfg|conf)$|^\.env(\..+)?$/i, "Properties files"],
  [/\.(jsonc|json5|code-workspace|webmanifest)$|^\.(babelrc|eslintrc|prettierrc)$/i, "JSON"],
  [/\.(mjs|cjs)$/i, "JavaScript"],
  [/\.(mts|cts)$/i, "TypeScript"],
  [/\.(svg|xaml|csproj|plist|xsd)$/i, "XML"],
  [/\.(log|txt)$/i, PLAIN],
];

export function languageNames(): string[] {
  return [PLAIN, ...languages.map((l) => l.name).sort((a, b) => a.localeCompare(b))];
}

export function findLanguage(name: string): LanguageDescription | null {
  return languages.find((l) => l.name === name) ?? null;
}

export function detectLanguage(filename: string, firstLine: string): LanguageDescription | null {
  for (const [pattern, name] of EXTRA_NAMES) {
    if (pattern.test(filename)) return name === PLAIN ? null : findLanguage(name);
  }
  const byName = LanguageDescription.matchFilename(languages, filename);
  if (byName) return byName;
  if (firstLine.startsWith("#!")) {
    for (const [pattern, name] of SHEBANGS) if (pattern.test(firstLine)) return findLanguage(name);
  }
  if (/^<\?xml\b/.test(firstLine)) return findLanguage("XML");
  if (/^<!doctype html/i.test(firstLine)) return findLanguage("HTML");
  return null;
}
