// Paths as the operating system writes them: joining, comparing and resolving.

import { isWindows } from "./util";

const sepOf = (p: string): string => (p.includes("\\") ? "\\" : "/");

export function basename(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  const i = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return i < 0 ? trimmed : trimmed.slice(i + 1);
}

export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (i < 0) return "";
  return i === 0 || p[i - 1] === ":" ? p.slice(0, i + 1) : p.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const sep = sepOf(dir);
  const rel = sep === "\\" ? name.replace(/\//g, "\\") : name;
  return dir.endsWith("/") || dir.endsWith("\\") ? dir + rel : dir + sep + rel;
}

/** Comparable path: forward slashes, collapsed separators, no trailing slash, case-folded on Windows. */
export function normPath(p: string): string {
  let s = p.replace(/\\/g, "/");
  // Preserve UNC leading "//" if present, collapse redundant slashes elsewhere.
  const unc = s.startsWith("//");
  s = (unc ? "//" : "") + s.slice(unc ? 2 : 0).replace(/\/+/g, "/");
  if (s.length > 1) s = s.replace(/\/+$/, "");
  return isWindows ? s.toLowerCase() : s;
}

export const samePath = (a: string | null, b: string | null): boolean =>
  a != null && b != null && normPath(a) === normPath(b);

function pathSegments(p: string): string[] {
  const s = p.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (s === "/") return [""];
  return (s.length > 1 ? s.replace(/\/+$/, "") : s).split("/");
}

function stripPrefixSegments(p: string, folder: string): string[] | null {
  const pSegs = pathSegments(p);
  const fSegs = pathSegments(folder);
  if (pSegs.length < fSegs.length) return null;
  for (let i = 0; i < fSegs.length; i++) {
    const a = isWindows ? pSegs[i].toLowerCase() : pSegs[i];
    const b = isWindows ? fSegs[i].toLowerCase() : fSegs[i];
    if (a !== b) return null;
  }
  return pSegs.slice(fSegs.length);
}

export const isInside = (p: string, folder: string): boolean => stripPrefixSegments(p, folder) !== null;

export function relativeTo(p: string, folder: string): string {
  const rest = stripPrefixSegments(p, folder);
  return rest ? rest.join("/") : p;
}

/** Safely rewrites a path prefix (handles trailing slashes & Unicode case-folding length changes). */
export function replacePathPrefix(p: string, from: string, to: string): string {
  const rest = stripPrefixSegments(p, from);
  if (rest === null) return p;
  if (rest.length === 0) return to;
  const cleanTo = to.length > 1 && !/^[A-Za-z]:[\\/]?$/.test(to) ? to.replace(/[\\/]+$/, "") : to;
  return joinPath(cleanTo, rest.join("/"));
}

/**
 * The local file a link or image in a document points to, or null when it is not
 * a plain local path. Network shares are refused: merely looking at one sends the
 * user's Windows credentials to that server.
 */
export function resolveReference(ref: string, from: string | null, root: string | null): string | null {
  let target = ref.replace(/[?#].*$/, "");
  try {
    target = decodeURIComponent(target);
  } catch {
    // Not percent-encoded: use it as it is.
  }
  target = target.replace(/\\/g, "/");
  if (!target || target.startsWith("//") || target.includes("\0")) return null;
  let base: string;
  if (/^[a-z]:\//i.test(target)) {
    base = target.slice(0, 3);
    target = target.slice(3);
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return null;
  } else if (target.startsWith("/")) {
    if (!from || !root || !isInside(from, root)) return null;
    base = root;
  } else {
    if (!from) return null;
    base = dirname(from);
  }
  for (const part of target.split("/")) {
    if (part === "..") base = dirname(base) || base;
    else if (part && part !== ".") base = joinPath(base, part);
  }
  return base;
}

const RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

/** What is wrong with a name for a file or folder, or null. With `nested` it may be a path like `a/b.txt`. */
export function fileNameProblem(name: string, nested = false): string | null {
  for (const part of nested ? name.split(isWindows ? /[\\/]/ : "/") : [name]) {
    if (!part) return "A folder name is missing.";
    if (part === "." || part === "..") return `“${part}” is not a name.`;
    if (/[/\0]/.test(part)) return "A name cannot contain /";
    if (!isWindows) continue;
    // Windows takes these without complaint, then stores or opens something else.
    if (/[\\:*?"<>|\x01-\x1f]/.test(part)) return 'A name cannot contain \\ / : * ? " < > |';
    if (/[. ]$/.test(part)) return "A name cannot end with a dot or a space.";
    if (RESERVED.test(part)) return `Windows reserves the name “${part}”.`;
  }
  return null;
}
