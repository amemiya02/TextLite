// Builds src/ui/fileIcons.data.ts from the Material Icon Theme package.
//
// Only the icons named below are copied, together with every extension and
// file name the theme assigns to them, so the app carries a couple of hundred
// small SVGs instead of the whole set. Run with `npm run icons` after changing
// the list or updating the package; the output is committed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = dirname(require.resolve("material-icon-theme/package.json"));
const { version } = require("material-icon-theme/package.json");
const { generateManifest } = require("material-icon-theme");

const ICONS = `
  file folder folder-open document

  typescript typescript-def javascript react react_ts python python-misc rust go go-mod java javaclass jar
  c h cpp hpp csharp kotlin swift php ruby gemfile lua perl r scala dart haskell elixir erlang clojure ocaml
  fsharp visualstudio objective-c objective-cpp julia groovy zig nim assembly fortran pascal lisp
  powershell console vim coffee solidity verilog webassembly tcl crystal elm cobol

  html css sass less stylus vue svelte astro angular ejs handlebars pug twig liquid nunjucks mdx markdown
  graphql http

  json yaml toml xml settings tune database table proto hex lock key certificate diff git log readme
  changelog license contributing authors todo robots favicon

  nodejs npm yarn pnpm bun deno tsconfig jsconfig vite webpack rollup babel eslint prettier stylelint
  tailwindcss postcss next nuxt jest vitest playwright cypress docker kubernetes terraform makefile cmake
  gradle maven gitlab tauri jupyter tex asciidoc

  image svg audio video font pdf word powerpoint zip exe dll lib disc android adobe-photoshop
  adobe-illustrator figma epub regedit url email
`
  .split(/\s+/)
  .filter(Boolean);

/** Where the theme's choice is wrong or missing for a general-purpose editor. "" removes a mapping. */
const EXTENSION_OVERRIDES = {
  pl: "perl",
  pm: "perl",
  ogg: "audio",
  bak: "",
  data: "",
  do: "",
  inc: "",
  mod: "",
  "module.js": "",
  "module.ts": "",
  img: "disc",
  mjs: "javascript",
  cjs: "javascript",
  mts: "typescript",
  cts: "typescript",
};
const NAME_OVERRIDES = {
  "cargo.toml": "rust",
  "cargo.lock": "lock",
  ".dockerignore": "docker",
  ".editorconfig": "settings",
};

const UNSAFE = /<script|<foreignObject|<image|<use|<style|<a\b|\son[a-z]+\s*=|href\s*=|@import|javascript:|<!ENTITY/i;

function readIcon(name) {
  const file = join(packageDir, "icons", `${name}.svg`);
  if (!existsSync(file)) return null;
  const svg = readFileSync(file, "utf8")
    .replace(/<\?xml[^>]*\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+xml:space="preserve"/g, "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/>\s+</g, "><")
    .replace(/\s+\/>/g, "/>")
    .trim();
  // The icons become image data, where scripts never run; this is a second lock on that door.
  if (UNSAFE.test(svg) || /url\((?!#)/i.test(svg)) throw new Error(`${name}.svg contains markup this script does not accept`);
  if (!/^<svg[\s>]/.test(svg)) throw new Error(`${name}.svg is not a plain SVG document`);
  return svg;
}

const manifest = generateManifest();
const wanted = new Set(ICONS);
// A name becomes part of a CSS class, so it has to be a plain word.
const odd = ICONS.filter((name) => !/^[a-z0-9][a-z0-9_-]*$/.test(name));
if (odd.length) throw new Error(`Icon names this script does not accept: ${odd.join(", ")}`);
const icons = {};
const lightIcons = {};
const missing = [];
for (const name of ICONS) {
  const svg = readIcon(name);
  if (!svg) {
    missing.push(name);
    wanted.delete(name);
    continue;
  }
  icons[name] = svg;
  // "<name>_light" is the drawing for light backgrounds, where the theme has one.
  const light = readIcon(`${name}_light`);
  if (light) lightIcons[name] = light;
}
if (missing.length) {
  console.error(`Not in material-icon-theme ${version}: ${missing.join(", ")}`);
  process.exit(1);
}

function collect(table, overrides, usable) {
  // Lookups ignore case, so keys are folded here; of two spellings the first in sort order stays.
  const merged = new Map();
  for (const key of Object.keys(table).sort()) {
    if (!merged.has(key.toLowerCase())) merged.set(key.toLowerCase(), table[key]);
  }
  for (const [key, icon] of Object.entries(overrides)) {
    if (icon && !wanted.has(icon)) throw new Error(`The override for "${key}" names "${icon}", which is not in the icon list`);
    if (icon) merged.set(key.toLowerCase(), icon);
    else merged.delete(key.toLowerCase());
  }
  const byIcon = {};
  let count = 0;
  for (const [key, icon] of merged) {
    if (!wanted.has(icon) || !usable(key)) continue;
    (byIcon[icon] ??= []).push(key);
    count++;
  }
  for (const keys of Object.values(byIcon)) keys.sort();
  const out = {};
  for (const icon of Object.keys(byIcon).sort()) out[icon] = byIcon[icon].join(" ");
  return { out, count };
}

// Keys are stored space-separated; a name with a path in it would need the folder too.
const plain = (key) => !/[\s/\\]/.test(key);
const extensions = collect(manifest.fileExtensions, EXTENSION_OVERRIDES, plain);
const names = collect(manifest.fileNames, NAME_OVERRIDES, plain);

const body = `// Generated by scripts/gen-file-icons.mjs from material-icon-theme ${version}. Do not edit.
// Icons: Copyright (c) Material Extensions, MIT License (see THIRD_PARTY_NOTICES.md).

/** The licence the icons are distributed under; shown from the About dialog. */
export const ICONS_LICENSE = ${JSON.stringify(readFileSync(join(packageDir, "LICENSE"), "utf8").trim())};

/** Icon name -> SVG document. */
export const ICONS: Record<string, string> = ${JSON.stringify(icons, null, 1)};

/** Drawings for light backgrounds, for the icons that have one. */
export const LIGHT_ICONS: Record<string, string> = ${JSON.stringify(lightIcons, null, 1)};

/** Icon name -> the file extensions shown with it, separated by spaces. */
export const EXTENSIONS: Record<string, string> = ${JSON.stringify(extensions.out, null, 1)};

/** Icon name -> the whole file names shown with it, separated by spaces. */
export const FILE_NAMES: Record<string, string> = ${JSON.stringify(names.out, null, 1)};
`;

const target = join(root, "src", "ui", "fileIcons.data.ts");
writeFileSync(target, body);
console.log(
  `${Object.keys(icons).length} icons (${Object.keys(lightIcons).length} with a light drawing), ` +
    `${extensions.count} extensions, ${names.count} file names, ${(body.length / 1024).toFixed(0)} KB -> ${target}`,
);
