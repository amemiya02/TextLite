// Go to Symbol: finds the functions, classes, headings and sections of a
// document with per-language line patterns. It reads the text only, so it also
// works for large files and for languages without a full parser.

import type { Text } from "@codemirror/state";

export interface DocSymbol {
  name: string;
  /** "function", "class", "heading"... shown next to the name. */
  kind: string;
  /** 1-based line. */
  line: number;
  /** Offset of the name within the line. */
  col: number;
  /** Length of the name as written in the text. */
  length: number;
  /** Name of the enclosing symbol, if any. */
  container?: string;
}

interface Rule {
  kind: string | ((m: RegExpExecArray) => string);
  re: RegExp;
  /** Capture group holding the name (default 1). */
  group?: number;
  /** The pattern is loose enough to match statements, so keywords are not accepted as names. */
  loose?: boolean;
  /** Tidies the captured text for display. */
  clean?: (name: string) => string;
}

const MAX_LINES = 300_000;
/** Definitions sit on short lines; long ones are data, and cost the most to match. */
const MAX_LINE_LENGTH = 240;
export const MAX_SYMBOLS = 2000;
/** A scan gives up after this long, so no file can stall the window. */
const TIME_BUDGET_MS = 120;
const CLOCK_INTERVAL = 32;

function deadline(): () => boolean {
  const end = performance.now() + TIME_BUDGET_MS;
  let calls = 0;
  return () => ++calls % CLOCK_INTERVAL === 0 && performance.now() > end;
}

/** The same patterns with match indices, so a name's position never has to be guessed. */
const indexed = new WeakMap<RegExp, RegExp>();
function withIndices(re: RegExp): RegExp {
  let out = indexed.get(re);
  if (!out) indexed.set(re, (out = new RegExp(re.source, re.flags.includes("d") ? re.flags : re.flags + "d")));
  return out;
}

const ID = "[A-Za-z_$][\\w$]*";
const NOT_A_NAME = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "catch", "try", "finally", "return", "throw", "new", "delete",
  "typeof", "sizeof", "function", "with", "using", "typedef", "await", "yield", "foreach", "lock", "synchronized",
  "elif", "when", "match", "default", "in", "of", "and", "or", "not",
]);

const scriptRules: Rule[] = [
  { kind: "class", re: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+(${ID})`) },
  { kind: "function", re: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(${ID})`) },
  {
    kind: (m) => m[1],
    re: new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const\\s+)?(interface|type|enum|namespace)\\s+(${ID})`),
    group: 2,
  },
  {
    kind: "function",
    re: new RegExp(
      `^\\s*(?:export\\s+)?(?:const|let|var)\\s+(${ID})\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>|${ID}\\s*=>)`,
    ),
  },
  {
    kind: "method",
    loose: true,
    re: new RegExp(
      `^\\s+(?:(?:public|private|protected|static|async|override|readonly|abstract|get|set)\\s+)*\\*?\\s*(#?${ID})\\s*(?:<[^>]*>)?\\([^()]*\\)\\s*(?::\\s*[^{;]+)?\\{\\s*$`,
    ),
  },
];

const cFamilyTypes: Rule = {
  kind: (m) => m[1],
  re: /^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|export|open|data|inline|value|case)\s+)*(class|interface|struct|enum|namespace|trait|object|record|protocol|extension|union)\s+([A-Za-z_]\w*)/,
  group: 2,
};

/** `returnType name(args) {` as written in C, C++, Java, C# and friends. */
const cFamilyFunction: Rule = {
  kind: "function",
  loose: true,
  re: /^[ \t]*(?:[\w:<>\[\],.?*&~]+[ \t]+)+[*&]*((?:\w+::)*~?[A-Za-z_]\w*)[ \t]*\([^;{}]*\)[ \t]*(?:const[ \t]*)?(?:noexcept[ \t]*)?(?:override[ \t]*)?(?:throws[ \t]+[\w., \t]+)?\{?[ \t]*$/,
};

const keywordFunction: Rule = {
  kind: "function",
  re: /^\s*(?:(?:public|private|protected|internal|static|final|abstract|open|override|suspend|inline|async|export)\s+)*(?:fun|func|def|function)\s+(?:<[^>]*>\s*)?(?:[\w<>?]+\.)?([A-Za-z_]\w*)/,
};

const sqlRules: Rule[] = [
  {
    kind: (m) => m[1].toLowerCase(),
    re: /^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:unique\s+)?(table|view|materialized\s+view|function|procedure|trigger|index|type|schema)\s+(?:if\s+not\s+exists\s+)?([\w."`[\]]+)/i,
    group: 2,
  },
];

const styleRules: Rule[] = [
  { kind: "at-rule", re: /^\s*(@(?:media|keyframes|font-face|supports|layer|container|mixin|function|include)\b[^{;]*?)\s*\{?\s*$/ },
  { kind: "rule", re: /^([^\s@/{}][^{};]*?)\s*\{\s*$/ },
];

const markupRules: Rule[] = [
  { kind: (m) => `h${m[1]}`, re: /<h([1-6])\b[^>]*>\s*(.*?)\s*<\/h\1>/i, group: 2, clean: (name) => name.replace(/<[^>]*>/g, "") },
  { kind: "id", re: /<([A-Za-z][\w-]*)\b[^>]*?\sid\s*=\s*["']([^"']+)["']/, group: 2 },
];

const sectionRules: Rule[] = [{ kind: "section", re: /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:[#;].*)?$/ }];

const RULES: Record<string, Rule[]> = {
  JavaScript: scriptRules,
  TypeScript: scriptRules,
  JSX: scriptRules,
  TSX: scriptRules,
  Vue: [...markupRules, ...scriptRules],
  Python: [
    { kind: "class", re: /^\s*class\s+([A-Za-z_]\w*)/ },
    { kind: "function", re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/ },
  ],
  Rust: [
    { kind: "function", re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:default|async|const|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_]\w*)/ },
    { kind: (m) => m[1], re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|mod|union|type)\s+([A-Za-z_]\w*)/, group: 2 },
    { kind: "impl", re: /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(.+?)\s*(?:\{|where\b|$)/ },
    { kind: "macro", re: /^\s*macro_rules!\s+([A-Za-z_]\w*)/ },
  ],
  Go: [
    { kind: "function", re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/ },
    { kind: "type", re: /^type\s+([A-Za-z_]\w*)/ },
  ],
  C: [cFamilyTypes, cFamilyFunction],
  "C++": [cFamilyTypes, cFamilyFunction],
  "Objective-C": [cFamilyTypes, cFamilyFunction],
  "Objective-C++": [cFamilyTypes, cFamilyFunction],
  Java: [cFamilyTypes, cFamilyFunction],
  "C#": [cFamilyTypes, cFamilyFunction],
  D: [cFamilyTypes, cFamilyFunction],
  Dart: [cFamilyTypes, cFamilyFunction],
  Groovy: [cFamilyTypes, keywordFunction, cFamilyFunction],
  Kotlin: [cFamilyTypes, keywordFunction],
  Swift: [cFamilyTypes, keywordFunction],
  Scala: [cFamilyTypes, keywordFunction],
  PHP: [cFamilyTypes, keywordFunction],
  Ruby: [
    { kind: (m) => m[1], re: /^\s*(class|module)\s+([A-Z][\w:]*)/, group: 2 },
    { kind: "function", re: /^\s*def\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)/ },
  ],
  Crystal: [
    { kind: (m) => m[1], re: /^\s*(class|module|struct)\s+([A-Z][\w:]*)/, group: 2 },
    { kind: "function", re: /^\s*def\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)/ },
  ],
  Lua: [
    { kind: "function", re: /^\s*(?:local\s+)?function\s+([\w.:]+)/ },
    { kind: "function", re: /^\s*(?:local\s+)?([\w.]+)\s*=\s*function\b/ },
  ],
  Shell: [
    { kind: "function", re: /^\s*function\s+([\w:-]+)/ },
    { kind: "function", re: /^\s*([A-Za-z_][\w:-]*)\s*\(\)\s*\{?\s*$/ },
  ],
  PowerShell: [
    { kind: "function", re: /^\s*(?:function|filter)\s+(?:(?:global|script|local|private):)?([\w-]+)/i },
    { kind: "class", re: /^\s*class\s+([A-Za-z_]\w*)/i },
  ],
  Perl: [
    { kind: "package", re: /^\s*package\s+([\w:]+)/ },
    { kind: "function", re: /^\s*sub\s+([A-Za-z_]\w*)/ },
  ],
  R: [{ kind: "function", re: /^\s*([A-Za-z.][\w.]*)\s*(?:<-|=)\s*function\b/ }],
  Julia: [
    { kind: "function", re: /^\s*(?:function|macro)\s+([\w.!]+)/ },
    { kind: (m) => m[1], re: /^\s*(?:mutable\s+)?(struct|module)\s+([A-Za-z_]\w*)/, group: 2 },
  ],
  Haskell: [
    { kind: (m) => m[1], re: /^(data|newtype|type|class)\s+([A-Z]\w*)/, group: 2 },
    { kind: "function", re: /^([a-z_][\w']*)\s*::/ },
  ],
  Elm: [
    { kind: "type", re: /^type\s+(?:alias\s+)?([A-Z]\w*)/ },
    { kind: "function", re: /^([a-z_]\w*)\s*:/ },
  ],
  Erlang: [{ kind: "function", re: /^([a-z]\w*)\s*\([^)]*\)\s*(?:when\b[^-]*)?->/ }],
  Clojure: [{ kind: "definition", re: /^\s*\((?:defn-?|defmacro|defmulti|defprotocol|defrecord|def)\s+(?:\^\S+\s+)*([^\s()[\]{}]+)/ }],
  ClojureScript: [{ kind: "definition", re: /^\s*\((?:defn-?|defmacro|defmulti|defprotocol|defrecord|def)\s+(?:\^\S+\s+)*([^\s()[\]{}]+)/ }],
  "Common Lisp": [{ kind: "definition", re: /^\s*\((?:defun|defmacro|defgeneric|defmethod|defclass|defstruct|defvar|defparameter)\s+([^\s()]+)/i }],
  Scheme: [{ kind: "definition", re: /^\s*\(define\s+\(?([^\s()]+)/ }],
  Pascal: [{ kind: (m) => m[1].toLowerCase(), re: /^\s*(procedure|function|constructor|destructor)\s+([\w.]+)/i, group: 2 }],
  "VB.NET": [{ kind: (m) => m[1].toLowerCase(), re: /^\s*(?:(?:public|private|protected|friend|shared|overrides|overridable)\s+)*(sub|function|class|module|structure|interface|enum)\s+([A-Za-z_]\w*)/i, group: 2 }],
  VBScript: [{ kind: (m) => m[1].toLowerCase(), re: /^\s*(?:(?:public|private)\s+)?(sub|function|class)\s+([A-Za-z_]\w*)/i, group: 2 }],
  Fortran: [{ kind: (m) => m[1].toLowerCase(), re: /^\s*(?:(?:pure|elemental|recursive)\s+)*(subroutine|function|module|program)\s+([A-Za-z_]\w*)/i, group: 2 }],
  ProtoBuf: [{ kind: (m) => m[1], re: /^\s*(message|enum|service|rpc)\s+([A-Za-z_]\w*)/, group: 2 }],
  SQL: sqlRules,
  PostgreSQL: sqlRules,
  MySQL: sqlRules,
  "MariaDB SQL": sqlRules,
  "MS SQL": sqlRules,
  SQLite: sqlRules,
  PLSQL: sqlRules,
  CSS: styleRules,
  SCSS: styleRules,
  LESS: styleRules,
  HTML: markupRules,
  XML: [{ kind: "id", re: /<([A-Za-z][\w:.-]*)\b[^>]*?\s(?:id|name|x:Name|x:Key)\s*=\s*["']([^"']+)["']/, group: 2 }],
  TOML: sectionRules,
  "Properties files": sectionRules,
  YAML: [{ kind: "key", re: /^([A-Za-z_][\w.-]*)\s*:(?:\s|$)/ }],
  JSON: [{ kind: "key", re: /^\s*"([^"\\]+)"\s*:\s*[[{]\s*$/ }],
  Dockerfile: [{ kind: "stage", re: /^FROM\s+(.+?)\s*$/i }],
  CMake: [{ kind: (m) => m[1].toLowerCase(), re: /^\s*(function|macro|add_executable|add_library|project)\s*\(\s*([\w.-]+)/i, group: 2 }],
  Nginx: [{ kind: "block", re: /^\s*((?:server|location|upstream|http|events)\b[^{;]*?)\s*\{\s*$/ }],
  LaTeX: [{ kind: (m) => m[1], re: /^\s*\\(part|chapter|section|subsection|subsubsection)\*?\{(.+?)\}/, group: 2 }],
  sTeX: [{ kind: (m) => m[1], re: /^\s*\\(part|chapter|section|subsection|subsubsection)\*?\{(.+?)\}/, group: 2 }],
};

/** For plain text and languages without their own patterns. */
const genericRules: Rule[] = [
  {
    kind: (m) => m[1].toLowerCase(),
    re: /^\s*(?:(?:public|private|protected|static|export|async|pub)\s+)*(function|def|class|fn|func|sub|proc|procedure|module|interface|struct|enum|trait)\s+([A-Za-z_][\w.:]*)/i,
    group: 2,
  },
];

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
/** Underlined headings as used in Markdown and reStructuredText. */
const UNDERLINE = /^(=+|-+)\s*$/;

function headings(doc: Text, withUnderlines: boolean): DocSymbol[] {
  const out: DocSymbol[] = [];
  const open: { level: number; name: string }[] = [];
  let fence: string | null = null;
  let previous = "";
  let n = 0;
  let frontMatter = false;
  const expired = deadline();
  const add = (level: number, name: string, line: number, col: number) => {
    while (open.length && open[open.length - 1].level >= level) open.pop();
    out.push({ name, kind: `h${level}`, line, col, length: name.length, container: open[open.length - 1]?.name });
    open.push({ level, name });
  };
  for (const text of doc.iterLines()) {
    if (++n > MAX_LINES || out.length >= MAX_SYMBOLS || expired()) break;
    // A metadata block between "---" lines at the very top is not content.
    if (n === 1 && /^---\s*$/.test(text)) {
      frontMatter = true;
      continue;
    }
    if (frontMatter) {
      if (/^(---|\.\.\.)\s*$/.test(text)) frontMatter = false;
      continue;
    }
    if (text.length > MAX_LINE_LENGTH) {
      previous = "";
      continue;
    }
    const f = FENCE.exec(text);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      previous = "";
      continue;
    }
    if (fence) continue;
    const m = HEADING.exec(text);
    if (m) {
      add(m[1].length, m[2], n, text.indexOf(m[2], m[1].length));
    } else if (withUnderlines && previous.trim() && !/^\s*[-*+>|]/.test(previous)) {
      const u = UNDERLINE.exec(text);
      if (u && u[1].length >= 3) add(u[1][0] === "=" ? 1 : 2, previous.trim(), n - 1, previous.indexOf(previous.trim()));
    }
    previous = text;
  }
  return out;
}

function indentWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ch === " ") width++;
    else if (ch === "\t") width += 4;
    else break;
  }
  return width;
}

function scan(doc: Text, rules: Rule[]): DocSymbol[] {
  const out: DocSymbol[] = [];
  // Symbols that later lines may be nested in, by indentation.
  const open: { indent: number; name: string }[] = [];
  let n = 0;
  const expired = deadline();
  for (const text of doc.iterLines()) {
    if (++n > MAX_LINES || out.length >= MAX_SYMBOLS || expired()) break;
    if (text.length > MAX_LINE_LENGTH || !text.trim()) continue;
    for (const rule of rules) {
      const m = withIndices(rule.re).exec(text);
      if (!m) continue;
      const group = rule.group ?? 1;
      const captured = m[group] ?? "";
      const raw = captured.trim();
      const name = rule.clean ? rule.clean(raw).trim() : raw;
      if (!name) continue;
      if (rule.loose) {
        // "return foo(x)" and "if (x) {" look like definitions to these patterns.
        const first = /^[ \t]*([A-Za-z_]\w*)/.exec(text)?.[1];
        if (NOT_A_NAME.has(name) || (first && NOT_A_NAME.has(first))) continue;
      }
      const indent = indentWidth(text);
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

/** The symbols of a document, in document order. `language` is the language mode's name. */
export function findSymbols(doc: Text, language: string): DocSymbol[] {
  if (language === "Markdown") return headings(doc, true);
  const rules = RULES[language];
  if (rules) return scan(doc, rules);
  // Unknown or plain text: headings if the file has any, otherwise common keywords.
  const found = headings(doc, false);
  return found.length ? found : scan(doc, genericRules);
}

/** Index of the last symbol at or before `line`, or -1. */
export function symbolAt(symbols: readonly { line: number }[], line: number): number {
  let index = -1;
  for (let i = 0; i < symbols.length; i++) {
    if (symbols[i].line <= line) index = i;
    else break;
  }
  return index;
}
