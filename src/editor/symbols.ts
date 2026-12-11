// Go to Symbol: fast per-language line patterns with precompiled /d regexes,
// WeakMap<Text> caching, O(log S) symbolAt, and spec-accurate Markdown fences/front-matter.

import type { Text } from "@codemirror/state";

export interface DocSymbol {
  name: string;
  kind: string;
  line: number;
  col: number;
  length: number;
  container?: string;
}

interface Rule {
  kind: string | ((m: RegExpExecArray) => string);
  re: RegExp;
  group?: number;
  loose?: boolean;
  clean?: (name: string) => string;
}

const MAX_LINES = 300_000;
const MAX_LINE_LENGTH = 240;
export const MAX_SYMBOLS = 2000;
const TIME_BUDGET_MS = 120;

function deadline(): () => boolean {
  const end = performance.now() + TIME_BUDGET_MS;
  let calls = 0;
  return () => (++calls & 31) === 0 && performance.now() > end;
}

const d = (re: RegExp) => new RegExp(re.source, re.flags.includes("d") ? re.flags : re.flags + "d");
const r = (kind: Rule["kind"], re: RegExp, extra?: Partial<Rule>): Rule => ({ kind, re: d(re), ...extra });

const ID = "[A-Za-z_$][\\w$]*";
const NOT_A_NAME = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "catch", "try", "finally", "return", "throw", "new", "delete",
  "typeof", "sizeof", "function", "with", "using", "typedef", "await", "yield", "foreach", "lock", "synchronized",
  "elif", "when", "match", "default", "in", "of", "and", "or", "not",
]);

const scriptRules: Rule[] = [
  r("class", new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+(${ID})`)),
  r("function", new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(${ID})`)),
  r((m) => m[1], new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const\\s+)?(interface|type|enum|namespace)\\s+(${ID})`), { group: 2 }),
  r("function", new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+(${ID})\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>|${ID}\\s*=>)`)),
  r("method", new RegExp(`^\\s+(?:(?:public|private|protected|static|async|override|readonly|abstract|get|set)\\s+)*\\*?\\s*(#?${ID})\\s*(?:<[^>]*>)?\\([^()]*\\)\\s*(?::\\s*[^{;]+)?\\{\\s*$`), { loose: true }),
];

const cTypes = r(
  (m) => m[1],
  /^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|export|open|data|inline|value|case)\s+)*(class|interface|struct|enum|namespace|trait|object|record|protocol|extension|union)\s+([A-Za-z_]\w*)/,
  { group: 2 },
);
const cFn = r(
  "function",
  /^[ \t]*(?:[\w:<>\[\],.?*&~]+[ \t]+)+[*&]*((?:\w+::)*~?[A-Za-z_]\w*)[ \t]*\([^;{}]*\)[ \t]*(?:const[ \t]*)?(?:noexcept[ \t]*)?(?:override[ \t]*)?(?:throws[ \t]+[\w., \t]+)?\{?[ \t]*$/,
  { loose: true },
);
const kwFn = r(
  "function",
  /^\s*(?:(?:public|private|protected|internal|static|final|abstract|open|override|suspend|inline|async|export)\s+)*(?:fun|func|def|function)\s+(?:<[^>]*>\s*)?(?:[\w<>?]+\.)?([A-Za-z_]\w*)/,
);
const sqlRules = [
  r((m) => m[1].toLowerCase(), /^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:unique\s+)?(table|view|materialized\s+view|function|procedure|trigger|index|type|schema)\s+(?:if\s+not\s+exists\s+)?([\w."`[\]]+)/i, { group: 2 }),
];
const styleRules = [
  r("at-rule", /^\s*(@(?:media|keyframes|font-face|supports|layer|container|mixin|function|include)\b[^{;]*?)\s*\{?\s*$/),
  r("rule", /^([^\s@/{}][^{};]*?)\s*\{\s*$/),
];
const markupRules = [
  r((m) => `h${m[1]}`, /<h([1-6])\b[^>]*>\s*(.*?)\s*<\/h\1>/i, { group: 2, clean: (s) => s.replace(/<[^>]*>/g, "") }),
  r("id", /<([A-Za-z][\w-]*)\b[^>]*?\sid\s*=\s*["']([^"']+)["']/, { group: 2 }),
];
const sectionRules = [r("section", /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:[#;].*)?$/)];
const clojureRules = [r("definition", /^\s*\((?:defn-?|defmacro|defmulti|defprotocol|defrecord|def)\s+(?:\^\S+\s+)*([^\s()[\]{}]+)/)];
const latexRules = [r((m) => m[1], /^\s*\\(part|chapter|section|subsection|subsubsection)\*?\{(.+?)\}/, { group: 2 })];
const rubyLike = (types: string) => [
  r((m) => m[1], new RegExp(`^\\s*(${types})\\s+([A-Z][\\w:]*)`), { group: 2 }),
  r("function", /^\s*def\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)/),
];

const RULES: Record<string, Rule[]> = {
  Vue: [...markupRules, ...scriptRules],
  Python: [r("class", /^\s*class\s+([A-Za-z_]\w*)/), r("function", /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/)],
  Rust: [
    r("function", /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:default|async|const|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_]\w*)/),
    r((m) => m[1], /^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|mod|union|type)\s+([A-Za-z_]\w*)/, { group: 2 }),
    r("impl", /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(.+?)\s*(?:\{|where\b|$)/),
    r("macro", /^\s*macro_rules!\s+([A-Za-z_]\w*)/),
  ],
  Go: [r("function", /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/), r("type", /^type\s+([A-Za-z_]\w*)/)],
  Groovy: [cTypes, kwFn, cFn],
  Ruby: rubyLike("class|module"),
  Crystal: rubyLike("class|module|struct"),
  Lua: [r("function", /^\s*(?:local\s+)?function\s+([\w.:]+)/), r("function", /^\s*(?:local\s+)?([\w.]+)\s*=\s*function\b/)],
  Shell: [r("function", /^\s*function\s+([\w:-]+)/), r("function", /^\s*([A-Za-z_][\w:-]*)\s*\(\)\s*\{?\s*$/)],
  PowerShell: [r("function", /^\s*(?:function|filter)\s+(?:(?:global|script|local|private):)?([\w-]+)/i), r("class", /^\s*class\s+([A-Za-z_]\w*)/i)],
  Perl: [r("package", /^\s*package\s+([\w:]+)/), r("function", /^\s*sub\s+([A-Za-z_]\w*)/)],
  R: [r("function", /^\s*([A-Za-z.][\w.]*)\s*(?:<-|=)\s*function\b/)],
  Julia: [r("function", /^\s*(?:function|macro)\s+([\w.!]+)/), r((m) => m[1], /^\s*(?:mutable\s+)?(struct|module)\s+([A-Za-z_]\w*)/, { group: 2 })],
  Haskell: [r((m) => m[1], /^(data|newtype|type|class)\s+([A-Z]\w*)/, { group: 2 }), r("function", /^([a-z_][\w']*)\s*::/)],
  Elm: [r("type", /^type\s+(?:alias\s+)?([A-Z]\w*)/), r("function", /^([a-z_]\w*)\s*:/)],
  Erlang: [r("function", /^([a-z]\w*)\s*\([^)]*\)\s*(?:when\b[^-]*)?->/)],
  "Common Lisp": [r("definition", /^\s*\((?:defun|defmacro|defgeneric|defmethod|defclass|defstruct|defvar|defparameter)\s+([^\s()]+)/i)],
  Scheme: [r("definition", /^\s*\(define\s+\(?([^\s()]+)/)],
  Pascal: [r((m) => m[1].toLowerCase(), /^\s*(procedure|function|constructor|destructor)\s+([\w.]+)/i, { group: 2 })],
  "VB.NET": [r((m) => m[1].toLowerCase(), /^\s*(?:(?:public|private|protected|friend|shared|overrides|overridable)\s+)*(sub|function|class|module|structure|interface|enum)\s+([A-Za-z_]\w*)/i, { group: 2 })],
  VBScript: [r((m) => m[1].toLowerCase(), /^\s*(?:(?:public|private)\s+)?(sub|function|class)\s+([A-Za-z_]\w*)/i, { group: 2 })],
  Fortran: [r((m) => m[1].toLowerCase(), /^\s*(?:(?:pure|elemental|recursive)\s+)*(subroutine|function|module|program)\s+([A-Za-z_]\w*)/i, { group: 2 })],
  ProtoBuf: [r((m) => m[1], /^\s*(message|enum|service|rpc)\s+([A-Za-z_]\w*)/, { group: 2 })],
  HTML: markupRules,
  XML: [r("id", /<([A-Za-z][\w:.-]*)\b[^>]*?\s(?:id|name|x:Name|x:Key)\s*=\s*["']([^"']+)["']/, { group: 2 })],
  YAML: [r("key", /^([A-Za-z_][\w.-]*)\s*:(?:\s|$)/)],
  JSON: [r("key", /^\s*"([^"\\]+)"\s*:\s*[[{]\s*$/)],
  Dockerfile: [r("stage", /^FROM\s+(.+?)\s*$/i)],
  CMake: [r((m) => m[1].toLowerCase(), /^\s*(function|macro|add_executable|add_library|project)\s*\(\s*([\w.-]+)/i, { group: 2 })],
  Nginx: [r("block", /^\s*((?:server|location|upstream|http|events)\b[^{;]*?)\s*\{\s*$/)],
};

function addRules(names: string[], rules: Rule[]): void {
  for (const name of names) RULES[name] = rules;
}
addRules(["JavaScript", "TypeScript", "JSX", "TSX"], scriptRules);
addRules(["C", "C++", "Objective-C", "Objective-C++", "Java", "C#", "D", "Dart"], [cTypes, cFn]);
addRules(["Kotlin", "Swift", "Scala", "PHP"], [cTypes, kwFn]);
addRules(["SQL", "PostgreSQL", "MySQL", "MariaDB SQL", "MS SQL", "SQLite", "PLSQL"], sqlRules);
addRules(["CSS", "SCSS", "LESS"], styleRules);
addRules(["TOML", "Properties files"], sectionRules);
addRules(["Clojure", "ClojureScript"], clojureRules);
addRules(["LaTeX", "sTeX"], latexRules);

const genericRules: Rule[] = [
  r((m) => m[1].toLowerCase(), /^\s*(?:(?:public|private|protected|static|export|async|pub)\s+)*(function|def|class|fn|func|sub|proc|procedure|module|interface|struct|enum|trait)\s+([A-Za-z_][\w.:]*)/i, { group: 2 }),
];

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
const UNDERLINE = /^(=+|-+)\s*$/;

/** Only treat a leading `---` as YAML front matter if a closing `---` or `...` exists. */
function frontMatterEndLine(doc: Text): number {
  if (doc.lines < 2 || !/^---\s*$/.test(doc.line(1).text)) return 0;
  const max = Math.min(doc.lines, 200);
  for (let i = 2; i <= max; i++) {
    if (/^(---|\.\.\.)\s*$/.test(doc.line(i).text)) return i;
  }
  return 0;
}

function headings(doc: Text, withUnderlines: boolean): DocSymbol[] {
  const out: DocSymbol[] = [];
  const open: { level: number; name: string }[] = [];
  let fence: { ch: string; len: number } | null = null;
  let previous = "";
  let n = 0;
  const skipUntil = frontMatterEndLine(doc);
  const expired = deadline();
  const add = (level: number, name: string, line: number, col: number) => {
    while (open.length && open[open.length - 1].level >= level) open.pop();
    out.push({ name, kind: `h${level}`, line, col, length: name.length, container: open[open.length - 1]?.name });
    open.push({ level, name });
  };
  for (const text of doc.iterLines()) {
    if (++n > MAX_LINES || out.length >= MAX_SYMBOLS || expired()) break;
    if (n <= skipUntil) continue;
    if (text.length > MAX_LINE_LENGTH) {
      previous = "";
      continue;
    }
    const f = FENCE_OPEN.exec(text);
    if (f) {
      const marker = f[1];
      if (!fence) {
        fence = { ch: marker[0], len: marker.length };
      } else if (marker[0] === fence.ch && marker.length >= fence.len && text.slice(f[0].length).trim() === "") {
        fence = null;
      }
      previous = "";
      continue;
    }
    if (fence) continue;
    const m = HEADING.exec(text);
    if (m) {
      add(m[1].length, m[2], n, text.indexOf(m[2], m[1].length));
    } else if (withUnderlines && previous.trim() && !/^\s*[-*+>|]/.test(previous)) {
      const u = UNDERLINE.exec(text);
      if (u && u[1].length >= 3) {
        const trimmed = previous.trim();
        add(u[1][0] === "=" ? 1 : 2, trimmed, n - 1, previous.indexOf(trimmed));
      }
    }
    previous = text;
  }
  return out;
}

function scan(doc: Text, rules: Rule[]): DocSymbol[] {
  const out: DocSymbol[] = [];
  const open: { indent: number; name: string }[] = [];
  let n = 0;
  const expired = deadline();
  for (const text of doc.iterLines()) {
    if (++n > MAX_LINES || out.length >= MAX_SYMBOLS || expired()) break;
    const len = text.length;
    if (len === 0 || len > MAX_LINE_LENGTH) continue;
    let i = 0;
    let indent = 0;
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c === 32) {
        indent++;
        i++;
      } else if (c === 9) {
        indent += 4;
        i++;
      } else break;
    }
    if (i === len) continue;
    // Fast skip for common non-definition comment / closing-brace lines.
    const c0 = text.charCodeAt(i);
    if (c0 === 125 || c0 === 41 || c0 === 93 || (c0 === 47 && text.charCodeAt(i + 1) === 47)) continue;
    for (let rIdx = 0; rIdx < rules.length; rIdx++) {
      const rule = rules[rIdx];
      const m = rule.re.exec(text);
      if (!m) continue;
      const group = rule.group ?? 1;
      const captured = m[group] ?? "";
      const raw = captured.trim();
      const name = rule.clean ? rule.clean(raw).trim() : raw;
      if (!name) continue;
      if (rule.loose) {
        const first = /^[ \t]*([A-Za-z_]\w*)/.exec(text)?.[1];
        if (NOT_A_NAME.has(name) || (first && NOT_A_NAME.has(first))) continue;
      }
      while (open.length && open[open.length - 1].indent >= indent) open.pop();
      const kind = typeof rule.kind === "string" ? rule.kind : rule.kind(m);
      const at = (m.indices?.[group]?.[0] ?? m.index) + (captured.length - captured.trimStart().length);
      out.push({ name, kind, line: n, col: at, length: raw.length, container: open[open.length - 1]?.name });
      open.push({ indent, name });
      break;
    }
  }
  return out;
}

const symbolCache = new WeakMap<Text, Map<string, DocSymbol[]>>();

export function findSymbols(doc: Text, language: string): DocSymbol[] {
  let byLang = symbolCache.get(doc);
  const cached = byLang?.get(language);
  if (cached) return cached;
  let result: DocSymbol[];
  if (language === "Markdown") {
    result = headings(doc, true);
  } else if (RULES[language]) {
    result = scan(doc, RULES[language]);
  } else {
    const found = headings(doc, false);
    result = found.length ? found : scan(doc, genericRules);
  }
  if (!byLang) symbolCache.set(doc, (byLang = new Map()));
  byLang.set(language, result);
  return result;
}

/** Binary search: index of the last symbol at or before `line`, or -1. */
export function symbolAt(symbols: readonly { line: number }[], line: number): number {
  let lo = 0;
  let hi = symbols.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (symbols[mid].line <= line) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
