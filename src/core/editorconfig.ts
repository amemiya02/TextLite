// EditorConfig (https://spec.editorconfig.org): parser, glob matcher and per-file resolution.

import type { Eol } from "./backend";
import { dirname, joinPath, relativeTo } from "./paths";

export interface EditorConfigProps {
  insertSpaces?: boolean;
  indentSize?: number;
  eol?: Eol;
  charset?: { name: string; bom: boolean };
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
}

export interface EditorConfigSection {
  glob: string;
  pairs: [key: string, value: string][];
}

export interface EditorConfigFile {
  root: boolean;
  sections: EditorConfigSection[];
}

// Config files come from untrusted repositories, so every input is bounded.
const MAX_FILE = 1 << 18;
const MAX_GLOB = 1024;
const MAX_SECTIONS = 1000;
const MAX_GLOBS = 1 << 15;
const MAX_KEY = 1024;
const MAX_VALUE = 4096;
const MAX_PATH = 4096;
const MAX_BRACE_DEPTH = 10;
const MAX_DIGITS = 20;

// ---- parser ---------------------------------------------------------------

export function parseEditorConfig(text: string): EditorConfigFile {
  const file: EditorConfigFile = { root: false, sections: [] };
  let section: EditorConfigSection | null = null;
  let globs = 0;
  // trim() also removes a BOM and the CR of a CRLF ending.
  for (const raw of text.slice(0, MAX_FILE).split("\n")) {
    const line = raw.trim();
    if (!line || line[0] === ";" || line[0] === "#") continue;
    if (line[0] === "[") {
      // As in the reference implementations, a comment may follow the header.
      const end = line.endsWith("]") ? line.length - 1 : line.search(/\]\s+[#;]/);
      section = { glob: line.slice(1, Math.max(1, end)), pairs: [] };
      const { length } = section.glob;
      // A broken or oversized section is still opened so its pairs do not leak into the previous one.
      if (end < 1 || length > MAX_GLOB || globs + length > MAX_GLOBS || file.sections.length >= MAX_SECTIONS) continue;
      globs += length;
      file.sections.push(section);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (!key || key.length > MAX_KEY || value.length > MAX_VALUE) continue;
    if (section) section.pairs.push([key, value]);
    else if (key === "root") file.root = value.toLowerCase() === "true";
  }
  return file;
}

// ---- glob -----------------------------------------------------------------

type Node =
  | { t: "lit"; c: string }
  | { t: "any" | "star" | "globstar" | "dirs" }
  | { t: "class"; set: Set<string>; spans: [string, string][]; negated: boolean }
  | { t: "range"; lo: number; hi: number }
  | { t: "alt"; branches: Node[][] };

interface Brace {
  close: number;
  commas: number[];
}

/** Index of the `]` closing a class opened at `open`, or -1 when the `[` is literal text. */
function classEnd(g: string[], open: number): number {
  const first = g[open + 1] === "!" ? open + 2 : open + 1;
  for (let i = first; i < g.length; i++) {
    if (g[i] === "]") return i > first ? i : -1;
    if (g[i] === "\\") i++;
    if (g[i] === "/") return -1;
  }
  return -1;
}

/** Pairs up braces in one pass, so unmatched ones cost nothing, and notes whether a `/` anchors the glob. */
function scan(g: string[]): { braces: Map<number, Brace>; anchored: boolean } {
  const braces = new Map<number, Brace>();
  const stack: { open: number; commas: number[] }[] = [];
  let anchored = false;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "\\") {
      if (g[++i] === "/") anchored = true;
    } else if (c === "[") {
      const end = classEnd(g, i);
      if (end > 0) i = end;
    } else if (c === "/") anchored = true;
    else if (c === "{") stack.push({ open: i, commas: [] });
    else if (c === ",") stack[stack.length - 1]?.commas.push(i);
    else if (c === "}") {
      const top = stack.pop();
      if (top && stack.length < MAX_BRACE_DEPTH) braces.set(top.open, { close: i, commas: top.commas });
    }
  }
  return { braces, anchored };
}

function parseGlob(g: string[], from: number, to: number, braces: Map<number, Brace>): Node[] {
  const out: Node[] = [];
  const startsDirs = (i: number) => i + 2 < to && g[i] === "*" && g[i + 1] === "*" && g[i + 2] === "/";
  for (let i = from; i < to; i++) {
    const c = g[i];
    if (c === "\\" && i + 1 < to) out.push({ t: "lit", c: g[++i] });
    else if (c === "?") out.push({ t: "any" });
    else if (c === "*") {
      let stars = 1;
      while (i + 1 < to && g[i + 1] === "*") {
        i++;
        stars++;
      }
      out.push({ t: stars > 1 ? "globstar" : "star" });
    } else if (c === "/" && startsDirs(i + 1)) {
      // "/**/" also matches a single "/", i.e. zero directories.
      while (startsDirs(i + 1)) i += 3;
      out.push({ t: "dirs" });
    } else if (c === "[" && classEnd(g, i) > 0) {
      const end = classEnd(g, i);
      const negated = g[i + 1] === "!";
      const set = new Set<string>();
      const spans: [string, string][] = [];
      for (let k = negated ? i + 2 : i + 1; k < end; k++) {
        // The specification only lists characters, but its reference implementations also accept [a-z].
        if (g[k + 1] === "-" && k + 2 < end && g[k] !== "\\" && g[k + 2] !== "\\") {
          spans.push([g[k], g[k + 2]]);
          k += 2;
        } else set.add(g[k] === "\\" ? g[++k] : g[k]);
      }
      out.push({ t: "class", set, spans, negated });
      i = end;
    } else if (c === "{" && braces.has(i)) {
      const { close, commas } = braces.get(i)!;
      if (commas.length) {
        const cuts = [i, ...commas, close];
        out.push({ t: "alt", branches: cuts.slice(1).map((end, k) => parseGlob(g, cuts[k] + 1, end, braces)) });
      } else {
        const range = /^([+-]?\d+)\.\.([+-]?\d+)$/.exec(g.slice(i + 1, close).join(""));
        if (range && Number(range[1]) < Number(range[2])) {
          out.push({ t: "range", lo: Number(range[1]), hi: Number(range[2]) });
        } else {
          // "{single}" and invalid ranges keep their braces.
          out.push({ t: "lit", c: "{" }, ...parseGlob(g, i + 1, close, braces), { t: "lit", c: "}" });
        }
      }
      i = close;
    } else out.push({ t: "lit", c });
  }
  return out;
}

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= "0" && c <= "9";

// The matcher tracks the set of reachable positions in the subject instead of
// backtracking, so the cost stays proportional to glob length x subject length.
function run(nodes: Node[], s: string[], start: Uint8Array): Uint8Array {
  const n = s.length;
  let cur = start;
  for (const node of nodes) {
    if (!cur.includes(1)) break;
    const next = new Uint8Array(n + 1);
    switch (node.t) {
      case "lit":
        for (let i = 0; i < n; i++) if (cur[i] && s[i] === node.c) next[i + 1] = 1;
        break;
      case "any":
        for (let i = 0; i < n; i++) if (cur[i] && s[i] !== "/") next[i + 1] = 1;
        break;
      case "class":
        for (let i = 0; i < n; i++) {
          if (!cur[i] || s[i] === "/") continue;
          const listed = node.set.has(s[i]) || node.spans.some(([lo, hi]) => s[i] >= lo && s[i] <= hi);
          if (listed !== node.negated) next[i + 1] = 1;
        }
        break;
      case "star":
      case "globstar":
        for (let i = 0, live = 0; i <= n; i++) {
          live |= cur[i];
          next[i] = live;
          if (node.t === "star" && s[i] === "/") live = 0;
        }
        break;
      case "dirs":
        for (let i = 0, opened = 0; i < n; i++) {
          if (s[i] !== "/") continue;
          if (cur[i] || opened) next[i + 1] = 1;
          opened |= cur[i];
        }
        break;
      case "range":
        for (let i = 0; i < n; i++) {
          if (!cur[i]) continue;
          const first = s[i] === "-" ? i + 1 : i;
          for (let j = first; j < first + MAX_DIGITS && isDigit(s[j]); j++) {
            const value = Number(s.slice(i, j + 1).join(""));
            if (value >= node.lo && value <= node.hi) next[j + 1] = 1;
            if (s[first] === "0") break; // no leading zeros
          }
        }
        break;
      case "alt":
        for (const branch of node.branches) {
          const ends = run(branch, s, cur);
          for (let i = 0; i <= n; i++) next[i] |= ends[i];
        }
        break;
    }
    cur = next;
  }
  return cur;
}

/** Whether a section name matches `path`, given `/`-separated relative to the config file's folder. */
export function matchGlob(glob: string, path: string): boolean {
  if (glob.length > MAX_GLOB || path.length > MAX_PATH) return false;
  let g = Array.from(glob);
  // A glob without "/" matches at any depth ("**" may then cross folders, as in the reference cores).
  // The subject's leading "/" lets "/**/" match zero directories.
  const prefix = !scan(g).anchored ? "/**/" : g[0] === "/" ? "" : "/";
  g = [...prefix, ...g];
  const { braces } = scan(g);
  const subject = "/" + path;
  const s = Array.from(subject);
  const start = new Uint8Array(s.length + 1);
  start[0] = 1;
  return run(parseGlob(g, 0, g.length, braces), s, start)[s.length] === 1;
}

// ---- resolution -----------------------------------------------------------

const ROOT = /^(?:[\\/]{2}\?[\\/]UNC[\\/][^\\/]+[\\/][^\\/]+|[\\/]{2}[^\\/]+[\\/][^\\/]+|[A-Za-z]:[\\/]?|[\\/])/i;

/** The file's folder and its ancestors, closest first, never above the drive or share root. */
function ancestors(path: string): string[] {
  const root = ROOT.exec(path)?.[0].length ?? 0;
  const dirs: string[] = [];
  for (let dir = dirname(path); dir && dir.length >= root; dir = dirname(dir)) {
    if (dir === dirs[dirs.length - 1]) break;
    dirs.push(dir);
  }
  return dirs;
}

const CHARSETS: Record<string, { name: string; bom: boolean }> = {
  "utf-8": { name: "UTF-8", bom: false },
  "utf-8-bom": { name: "UTF-8", bom: true },
  latin1: { name: "windows-1252", bom: false },
  "utf-16le": { name: "UTF-16LE", bom: true },
  "utf-16be": { name: "UTF-16BE", bom: true },
};

function toWidth(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return n >= 1 && n <= 16 ? n : undefined;
}

const toBool = (value: string | undefined): boolean | undefined =>
  value === "true" ? true : value === "false" ? false : undefined;

/** `values` holds the merged pairs with lower-cased values. */
function toProps(values: Map<string, string>): EditorConfigProps {
  const props: EditorConfigProps = {};
  const style = values.get("indent_style");
  if (style === "space" || style === "tab") props.insertSpaces = style === "space";

  const rawSize = values.get("indent_size");
  let size = toWidth(rawSize);
  // Indenting with tabs, what matters is how wide a tab is shown.
  if (rawSize === "tab" || style === "tab") size = toWidth(values.get("tab_width")) ?? size;
  if (size !== undefined) props.indentSize = size;

  const eol = values.get("end_of_line");
  if (eol === "lf" || eol === "crlf" || eol === "cr") props.eol = eol;

  const charset = values.get("charset") ?? "";
  if (Object.prototype.hasOwnProperty.call(CHARSETS, charset)) props.charset = { ...CHARSETS[charset] };

  const trim = toBool(values.get("trim_trailing_whitespace"));
  if (trim !== undefined) props.trimTrailingWhitespace = trim;
  const final = toBool(values.get("insert_final_newline"));
  if (final !== undefined) props.insertFinalNewline = final;
  return props;
}

/** `read` returns the text of a file, or null when it does not exist or cannot be read. */
export async function resolveEditorConfig(
  path: string,
  read: (path: string) => Promise<string | null>,
): Promise<EditorConfigProps> {
  const dirs = ancestors(path);
  const texts = await Promise.all(
    dirs.map(async (dir) => {
      try {
        return await read(joinPath(dir, ".editorconfig"));
      } catch {
        return null;
      }
    }),
  );

  const found: { dir: string; file: EditorConfigFile }[] = [];
  for (let i = 0; i < dirs.length; i++) {
    const text = texts[i];
    if (typeof text !== "string") continue;
    const file = parseEditorConfig(text);
    found.push({ dir: dirs[i], file });
    if (file.root) break;
  }

  const values = new Map<string, string>();
  for (let i = found.length - 1; i >= 0; i--) {
    const { dir, file } = found[i];
    const rel = relativeTo(path, dir);
    for (const { glob, pairs } of file.sections) {
      if (!matchGlob(glob, rel)) continue;
      for (const [key, raw] of pairs) {
        const value = raw.toLowerCase();
        if (value === "unset") values.delete(key);
        else values.set(key, value);
      }
    }
  }
  return toProps(values);
}
