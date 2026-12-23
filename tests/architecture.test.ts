import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../src");
/** From the bottom up. A module may import from its own layer and from those before it. */
const LAYERS = ["core", "ui", "editor", "workspace", "views", "app"];

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));
const imports = files.flatMap((file) =>
  [...readFileSync(join(SRC, file), "utf8").matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)].map(([, target]) => ({
    file: file.replace(/\\/g, "/"),
    target: relative(SRC, resolve(SRC, dirname(file), target)).replace(/\\/g, "/"),
  })),
);
const layer = (path: string) => LAYERS.indexOf(path.split("/")[0]);

describe("source layers", () => {
  it("depend only on lower ones", () => {
    const wrong = imports.filter(({ file, target }) => layer(target) > layer(file) && layer(file) >= 0).map(({ file, target }) => `${file} → ${target}`);
    expect(wrong).toEqual([]);
  });

  it("leave the host application to core/backend", () => {
    const direct = files.filter((f) => /from "@tauri-apps|import\("@tauri-apps/.test(readFileSync(join(SRC, f), "utf8"))).map((f) => f.replace(/\\/g, "/"));
    expect(direct).toEqual(["core/backend.tauri.ts"]);
  });

  it("write state files only through core/state, which keeps them in order", () => {
    const direct = files.filter((f) => /backend\.(save|delete)State/.test(readFileSync(join(SRC, f), "utf8"))).map((f) => f.replace(/\\/g, "/"));
    expect(direct).toEqual(["core/state.ts"]);
  });
});
