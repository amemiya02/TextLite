import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { themes } from "../src/core/themes";

const SRC = resolve(__dirname, "../src");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");
const app = read("styles/app.css").replace(/\/\*[\s\S]*?\*\//g, "");
const palette = read("styles/themes.css").replace(/\/\*[\s\S]*?\*\//g, "");
const code = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".data.ts"))
  .map((f) => ({ file: f.replace(/\\/g, "/"), text: read(f) }));

// ---- colours ----------------------------------------------------------------

type Rgb = [number, number, number];

/** The variables of a theme, in the order the browser applies them. */
function variables(id: string, dark: boolean): Map<string, string> {
  const all = new Map<string, string>();
  for (const [, selector, body] of palette.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = selector.split(",").map((s) => s.trim());
    if (!selectors.some((s) => s === ":root" || s === `:root[data-theme="${id}"]` || (!dark && s === ':root[data-theme-kind="light"]'))) continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) all.set(name, value.trim());
  }
  return all;
}

/** Works out a colour on top of `under`. Knows the few forms that themes.css uses. */
function color(value: string, vars: Map<string, string>, under: Rgb): Rgb {
  const variable = /^var\((--[\w-]+)\)$/.exec(value);
  if (variable) return color(vars.get(variable[1])!, vars, under);
  const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(value);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as Rgb;
  }
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (rgba) return under.map((u, i) => Number(rgba[i + 1]) * Number(rgba[4]) + u * (1 - Number(rgba[4]))) as Rgb;
  const mix = /^color-mix\(in srgb, (.+?) ([\d.]+)%, (.+)\)$/.exec(value);
  if (!mix) throw new Error(`Cannot read the colour ${value}`);
  const share = Number(mix[2]) / 100;
  const first = color(mix[1], vars, under);
  const second = mix[3] === "transparent" ? under : color(mix[3], vars, under);
  return first.map((c, i) => c * share + second[i] * (1 - share)) as Rgb;
}

function contrast(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe("themes", () => {
  const TEXT = 4.5;
  const EDGE = 3;
  /** Foreground, what is behind it, and what that lies on. */
  const PAIRS: [string, string, string, number][] = [
    ...["--fg", "--fg-muted"].flatMap((fg) => ["--bg", "--bg-elev", "--bg-panel", "--bg-input"].map((bg): [string, string, string, number] => [fg, bg, bg, TEXT])),
    ...["--bg", "--bg-elev", "--bg-input"].map((bg): [string, string, string, number] => ["--fg-faint", bg, bg, TEXT]),
    ["--fg", "--accent-soft", "--bg-elev", TEXT],
    ["--fg", "--accent-soft", "--bg-panel", TEXT],
    ["--accent-fg", "--accent", "--bg", TEXT],
    ["--danger-fg", "--danger", "--bg", TEXT],
    ["--accent", "--bg-panel", "--bg-panel", TEXT],
    ["--accent", "--accent-soft", "--bg-panel", EDGE],
    ...["--danger", "--warning", "--success"].map((fg): [string, string, string, number] => [fg, "--bg-panel", "--bg-panel", fg === "--danger" ? TEXT : EDGE]),
    ["--border-field", "--bg-input", "--bg-input", EDGE],
    ["--border-field", "--bg-panel", "--bg-panel", EDGE],
    ["--ed-gutter", "--bg", "--bg", TEXT],
    ["--syn-comment", "--bg", "--bg", TEXT],
  ];

  it.each(themes)("$label is readable", ({ id, dark }) => {
    const vars = variables(id, dark);
    const problems = PAIRS.flatMap(([fg, bg, base, needed]) => {
      const under = color(`var(${base})`, vars, [0, 0, 0]);
      const back = bg === base ? under : color(`var(${bg})`, vars, under);
      const ratio = contrast(color(`var(${fg})`, vars, back), back);
      return ratio < needed ? [`${fg} on ${bg}: ${ratio.toFixed(2)} < ${needed}`] : [];
    });
    expect(problems).toEqual([]);
  });
});

// ---- the stylesheet itself --------------------------------------------------

describe("app.css", () => {
  it("leaves colours to the themes", () => {
    expect(app.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/gi)).toBeNull();
    const inCode = code.filter(({ text }) => /["'`]#[0-9a-f]{3,8}["'`]|["'`]rgba?\(/i.test(text)).map((f) => f.file);
    expect(inCode).toEqual([]);
  });

  it("uses only variables that exist", () => {
    const known = new Set([...(app + palette).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]).concat("--depth"));
    const sources = [app, palette, read("styles/markdown.css"), ...code.map((c) => c.text)];
    const used = sources.flatMap((text) => [...text.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
    expect([...new Set(used)].filter((name) => !known.has(name))).toEqual([]);
  });

  it("has no rule for an element that nothing creates", () => {
    const classes = new Set([...app.matchAll(/\.([a-z][\w-]*)/gi)].map((m) => m[1]));
    const text = code.map((c) => c.text).join("\n");
    const unused = [...classes].filter((name) => !name.startsWith("cm-") && !new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text));
    expect(unused).toEqual([]);
  });
});
