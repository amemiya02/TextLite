// Markdown preview: walks the @lezer/markdown GFM tree into DOM nodes. Raw HTML tags go
// through an allowlist and are never parsed as they are; no href/src is ever emitted (the
// host acts on data-href/data-src).

import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightCode, type Highlighter } from "@lezer/highlight";
import { GFM, parser } from "@lezer/markdown";
import { h } from "../core/util";

type SyntaxNode = ReturnType<ReturnType<typeof parser.parse>["resolve"]>;

interface Ref {
  url: string;
  title: string;
}

interface Ctx {
  src: string;
  lineStarts: number[];
  refs: Map<string, Ref>;
  slugs: Map<string, number>;
  lastClose: Map<string, number>;
  padding: number;
  /** Where raw HTML tags stand: a comment node for each, with the clean element it opens or the name it closes. */
  raw: Map<Node, HTMLElement | string>;
  /** Raw tags not closed yet, separately for each table and cell they are in, and their total. */
  levels: Level[];
  nested: number;
}

interface Level {
  kind: "page" | "table" | "cell";
  open: Map<string, number>;
  nested: number;
  formatting: number;
}

// The parser's delimiter matching is quadratic, so one inline section gets a bounded number.
const MAX_PARTS = 2000;
const DELIMITERS = new Set([..."*_~[]!"].map((c) => c.charCodeAt(0)));
const runawayUrl = new WeakMap<object, boolean>();

const gfm = parser.configure([
  GFM,
  {
    parseInline: [
      {
        name: "Limit",
        before: "Escape",
        parse(cx, next, pos) {
          if (DELIMITERS.has(next)) return (cx as unknown as { parts: unknown[] }).parts.length >= MAX_PARTS ? pos + 1 : -1;
          // So is bare-URL trimming of trailing ")": skip autolinking where a huge run of them exists.
          if (next !== 104 /* h */ && next !== 119 /* w */) return -1;
          let runaway = runawayUrl.get(cx);
          if (runaway === undefined) runawayUrl.set(cx, (runaway = cx.text.includes(")".repeat(100))));
          return runaway ? pos + 1 : -1;
        },
      },
    ],
  },
]);
// Block parsing is quadratic in the number of list/quote markers on one line.
// (Spaces belong to exactly one marker here: with two ways to split them, matching is exponential.)
const RUNAWAY_NESTING = /^[ \t]*(?:(?:[-+*>]|\d{1,9}[.)])[ \t]+){200,}(?=[^-+*>\s])/m;
const MAX_DEPTH = 100;
/** Elements inside each other on the finished page. Browsers give up beyond a thousand or so. */
const MAX_DOM_DEPTH = 300;
/** Raw tags inside each other: the parser searches through them, and repeats formatting in every block that follows. */
const MAX_NESTED = 300;
const MAX_FORMATTING = 6;
/** Formatting tags that keep their own attributes, per document. */
const MAX_DISTINCT = 20;
const MAX_HIGHLIGHT = 100 * 1024;
/** Cells added to short table rows, per document. */
const MAX_PADDING = 50_000;

const MARKS = new Set([
  "HeaderMark", "QuoteMark", "ListMark", "LinkMark", "EmphasisMark", "CodeMark", "StrikethroughMark", "TableDelimiter",
  "TaskMarker",
]);
const ALLOWED = new Set(
  ("a b strong i em u s del ins code kbd pre br hr p div span sub sup small mark details summary blockquote ul ol li " +
    "dl dt dd table thead tbody tfoot tr th td caption h1 h2 h3 h4 h5 h6 img center").split(" "),
);
const DROPPED = new Set(["script", "style", "iframe", "object", "embed", "form", "svg", "math", "template"]);
const VOID = new Set(["br", "hr", "img", "input"]);
/** Raw HTML that may hold Markdown blocks. Anything else, when it is within a paragraph, ends with it. */
const CONTAINERS = new Set(
  ("details summary div center blockquote table caption thead tbody tfoot tr td th ul ol li dl dt dd p pre " +
    "h1 h2 h3 h4 h5 h6").split(" "),
);
const CELLS = new Set(["td", "th", "caption"]);
const ROWS = new Set(["tr", "thead", "tbody", "tfoot"]);
/** A second one of these closes the first, so many of them do not nest. */
const SELF_CLOSING = new Set(["li", "dt", "dd", "p"]);
/** What the HTML parser carries on in the next block when it was not closed. */
const FORMATTING = new Set("a b code em i s small strong u".split(" "));

// ---- text & URLs -----------------------------------------------------------

const entities = new Map<string, string>();

function decodeEntity(entity: string): string {
  const numeric = /^&#(x?)([0-9a-f]+);$/i.exec(entity);
  if (numeric) {
    const code = parseInt(numeric[2], numeric[1] ? 16 : 10);
    const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    return valid ? String.fromCodePoint(code) : "\ufffd";
  }
  if (!/^&[a-z0-9]+;$/i.test(entity)) return entity;
  let out = entities.get(entity);
  if (out === undefined) {
    out = new DOMParser().parseFromString(`<body>${entity}`, "text/html").body.textContent || entity;
    if (entities.size < 2000) entities.set(entity, out);
  }
  return out;
}

const unescapeText = (s: string): string =>
  s.replace(/\\([!-/:-@[-`{-~])|&(?:#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (m, escaped: string | undefined) => escaped ?? decodeEntity(m));

const DRIVE_PATH = /^[a-z]:[\\/]/i;
const UNC_PATH = /^[\\/]{2}/;

/** Returns the URL if it is safe to hand to the host, otherwise null. */
function safeUrl(raw: string, image: boolean): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (image && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]*$/i.test(url)) return url;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return null;
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // A stray "%" is an ordinary file name character.
  }
  // UNC and protocol-relative targets would reach a remote host just by being opened.
  if (UNC_PATH.test(url) || UNC_PATH.test(decoded)) return null;
  if (DRIVE_PATH.test(url)) return url;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.replace(/[\s\u200b-\u200f\u2060\ufeff]/g, ""));
  if (!scheme) return url;
  return /^(?:https?|mailto):/i.test(url) ? url : null;
}

function link(url: string | null, title: string): HTMLAnchorElement {
  const a = h("a", { class: "md-link", role: "link", tabindex: "0", title: title || null });
  const safe = url === null ? null : safeUrl(url, false);
  if (safe !== null) a.setAttribute("data-href", safe);
  // The real target comes first: the text and the title are whatever the author wanted.
  if (safe) a.title = title ? `${safe}\n${title}` : safe;
  return a;
}

function image(url: string | null, alt: string, title: string): HTMLImageElement {
  const img = h("img", { class: "md-image", title: title || null });
  img.setAttribute("alt", alt);
  const safe = url === null ? null : safeUrl(url, true);
  if (safe !== null) img.setAttribute("data-src", safe);
  return img;
}

// ---- raw HTML --------------------------------------------------------------

interface Tag {
  name: string;
  closing: boolean;
  selfClosed: boolean;
  attrs: Map<string, string>;
  end: number;
}

const TAG_START = /<(\/?)([a-z][^\s/>]*)/iy;
const ATTRIBUTE = /([\s/]*)(?:(>)|([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*)))?)/y;
const decodeEntities = (s: string): string => s.replace(/&(?:#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, decodeEntity);

/** Reads the tag at `pos`. Null if there is none, "unfinished" if it never ends. */
function readTag(html: string, pos: number): Tag | "unfinished" | null {
  TAG_START.lastIndex = pos;
  const start = TAG_START.exec(html);
  if (!start) return null;
  const attrs = new Map<string, string>();
  ATTRIBUTE.lastIndex = TAG_START.lastIndex;
  for (let m = ATTRIBUTE.exec(html); m; m = ATTRIBUTE.exec(html)) {
    if (m[2]) return { name: start[2].toLowerCase(), closing: !!start[1], selfClosed: m[1].includes("/"), attrs, end: ATTRIBUTE.lastIndex };
    const key = m[3].toLowerCase();
    if (!attrs.has(key)) attrs.set(key, decodeEntities(m[4] ?? m[5] ?? m[6] ?? ""));
  }
  return "unfinished";
}

/** An allowed element with only the attributes that are safe. */
function cleanElement(name: string, attrs: Map<string, string>): HTMLElement {
  const attr = (key: string) => attrs.get(key) ?? null;
  let el: HTMLElement;
  if (name === "a") el = link(attr("href"), attr("title") ?? "");
  else if (name === "img") el = image(attr("src"), attr("alt") ?? "", attr("title") ?? "");
  else el = document.createElement(name);
  for (const key of name === "a" ? [] : ["alt", "title"]) {
    const value = attr(key);
    if (value !== null) el.setAttribute(key, value);
  }
  const anchor = attr("id") ?? (name === "a" ? attr("name") : null);
  if (anchor) el.setAttribute("data-anchor", anchor.toLowerCase());
  const align = attr("align")?.toLowerCase();
  if (align === "left" || align === "center" || align === "right") el.setAttribute("align", align);
  if (name === "details" && attr("open") !== null) el.setAttribute("open", "");
  for (const key of name === "img" ? ["colspan", "rowspan", "width", "height"] : ["colspan", "rowspan"]) {
    const value = attr(key);
    if (value !== null && /^\d{1,5}$/.test(value)) el.setAttribute(key, value);
  }
  return el;
}

function enterLevel(ctx: Ctx, kind: Level["kind"]): void {
  ctx.levels.push({ kind, open: new Map(), nested: 0, formatting: 0 });
}

function leaveLevels(ctx: Ctx, length: number): void {
  while (ctx.levels.length > length) ctx.nested -= ctx.levels.pop()!.nested;
}

/** Follows how deep raw tags nest, roughly as the HTML parser will. False if one more is too many. */
function track(ctx: Ctx, name: string, closing: boolean): boolean {
  const { levels } = ctx;
  if (CELLS.has(name) || ROWS.has(name)) {
    if (levels[levels.length - 1].kind === "cell") leaveLevels(ctx, levels.length - 1);
    if (!closing && CELLS.has(name) && levels[levels.length - 1].kind === "table") enterLevel(ctx, "cell");
    return true;
  }
  if (SELF_CLOSING.has(name)) return true;
  if (!closing && name === "table" && levels[levels.length - 1].kind === "table") {
    // Not in a cell, so it ends the table before it.
    leaveLevels(ctx, levels.length - 1);
    enterLevel(ctx, "table");
    return true;
  }
  if (closing && name === "table") {
    const inside = levels.findLastIndex((l) => l.kind === "table");
    if (inside > 0) leaveLevels(ctx, inside);
  }
  const level = levels[levels.length - 1];
  const count = level.open.get(name) ?? 0;
  const formatting = FORMATTING.has(name);
  // A link ends at the next one.
  if (closing ? !count : name === "a" && count > 0) return true;
  if (!closing && (ctx.nested >= MAX_NESTED || (formatting && level.formatting >= MAX_FORMATTING))) return false;
  const change = closing ? -1 : 1;
  level.open.set(name, count + change);
  level.nested += change;
  ctx.nested += change;
  if (formatting) level.formatting += change;
  if (!closing && name === "table") enterLevel(ctx, "table");
  return true;
}

const closingTag = (name: string): Tag => ({ name, closing: true, selfClosed: false, attrs: new Map(), end: 0 });

/** Notes a raw tag in the page. What it closes, or whether it closes anything, is for `nest` to find out. */
function rawTag(ctx: Ctx, { name, closing, attrs }: Tag, parent: Node, line = 0): boolean {
  if (!ALLOWED.has(name)) return false;
  if (VOID.has(name)) {
    if (!closing) parent.appendChild(cleanElement(name, attrs));
    return false;
  }
  if (!track(ctx, name, closing)) return false;
  let tag: HTMLElement | string = name;
  if (!closing) {
    tag = cleanElement(name, attrs);
    if (line && CONTAINERS.has(name)) tag.setAttribute("data-line", String(line));
  }
  ctx.raw.set(parent.appendChild(document.createComment("")), tag);
  return true;
}

/** Appends an HTML block: its text, and marks for its tags. `line` is where it starts, or 0. */
function htmlBlock(ctx: Ctx, html: string, parent: Node, line: number): void {
  const unclosed = new Set<string>();
  let pos = 0;
  let counted = 0;
  const skipTo = (index: number, length: number) => (pos = index < 0 ? html.length : index + length);
  const text = (end: number) => {
    if (end > pos) parent.appendChild(document.createTextNode(decodeEntities(html.slice(pos, end))));
  };
  for (let at = html.indexOf("<"); at >= 0; at = html.indexOf("<", Math.max(pos, at + 1))) {
    if (html[at + 1] === "!" || html[at + 1] === "?") {
      text(at);
      if (html.startsWith("<!--", at)) skipTo(html.indexOf("-->", at + 2), 3);
      else skipTo(html.indexOf(">", at), 1);
      continue;
    }
    const tag = readTag(html, at);
    if (tag === "unfinished") break;
    if (!tag) continue;
    text(at);
    pos = tag.end;
    if (DROPPED.has(tag.name) && !tag.closing && !tag.selfClosed && !unclosed.has(tag.name)) {
      const closing = new RegExp(`</${tag.name}(?=[\\s/>])`, "gi");
      closing.lastIndex = pos;
      const end = closing.exec(html);
      if (end) skipTo(html.indexOf(">", end.index), 1);
      // Without its end, the rest is still code. Of the others only the tag goes.
      else if (tag.name === "script" || tag.name === "style") pos = html.length;
      else unclosed.add(tag.name);
      continue;
    }
    if (line) for (; counted < at; counted++) if (html[counted] === "\n") line++;
    rawTag(ctx, tag, parent, line);
  }
  text(html.length);
}

function plainText(root: Node): string {
  let out = "";
  const stack: Node[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.nodeType === 3) out += node.nodeValue ?? "";
    for (let c = node.lastChild; c; c = c.previousSibling) stack.push(c);
  }
  return out;
}

/**
 * Raw tags may be left out, or close in a different order than they were opened. The browser's
 * own parser decides what that means: it gets the page as bare tags, each with the number of
 * the element it stands for, and the elements are then arranged the way it says.
 */
function nest(ctx: Ctx, page: DocumentFragment): DocumentFragment {
  const elements: HTMLElement[] = [];
  let html = "<!DOCTYPE html><body>";
  // The parser repeats unclosed formatting in every later block, but no more than three tags that
  // are the same. So they have to be: only a few may differ. (Of links, one is open at a time.)
  const same = new Map<string, number>();
  let distinct = 0;
  const openTag = (el: HTMLElement) => {
    const { localName } = el;
    let key = same.get(localName);
    if (!FORMATTING.has(localName) || localName === "a" || (el.attributes.length && distinct++ < MAX_DISTINCT)) {
      key = elements.push(el) - 1;
    } else if (key === undefined) {
      key = elements.push(document.createElement(localName)) - 1;
      same.set(localName, key);
    }
    html += `<${localName} k="${key}">`;
  };
  const write = (node: Node) => {
    if (node.nodeType === 3) html += node.nodeValue!.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    else if (node.nodeType === 8) {
      const tag = ctx.raw.get(node)!;
      if (typeof tag === "string") html += `</${tag}>`;
      else openTag(tag);
    } else {
      const el = node as HTMLElement;
      openTag(el);
      // Code blocks are taken over whole.
      if (el.localName !== "pre") for (let c = el.firstChild; c; c = c.nextSibling) write(c);
      if (!VOID.has(el.localName)) html += `</${el.localName}>`;
    }
  };
  for (let c = page.firstChild; c; c = c.nextSibling) write(c);

  const arrange = (from: Node, to: Node, depth: number) => {
    for (let child = from.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) to.appendChild(document.createTextNode(child.nodeValue ?? ""));
      if (child.nodeType !== 1) continue;
      const { localName } = child as Element;
      const key = (child as Element).getAttribute("k");
      // Without a number it was added by the parser, such as a table's <tbody>.
      if (key === null && !child.firstChild) continue;
      if (depth >= MAX_DOM_DEPTH && localName !== "pre") {
        to.appendChild(document.createTextNode(plainText(child)));
        continue;
      }
      const el = key === null ? document.createElement(localName) : elements[Number(key)].cloneNode(localName === "pre");
      arrange(child, to.appendChild(el), depth + 1);
    }
  };
  const out = document.createDocumentFragment();
  arrange(new DOMParser().parseFromString(html, "text/html").body, out, 0);
  return out;
}

// ---- inline ----------------------------------------------------------------

function childrenOf(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
}

/** Source of a node without the blockquote markers that continuation lines carry. */
function unquoted(ctx: Ctx, node: SyntaxNode, from = node.from, to = node.to): string {
  let out = "";
  let pos = from;
  for (const mark of node.getChildren("QuoteMark")) {
    if (mark.from < pos || mark.to > to) continue;
    out += ctx.src.slice(pos, mark.from);
    pos = ctx.src[mark.to] === " " ? mark.to + 1 : mark.to;
  }
  return out + ctx.src.slice(pos, to);
}

const normalizeLabel = (label: string): string => label.trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();

function destination(ctx: Ctx, node: SyntaxNode): string {
  let url = ctx.src.slice(node.from, node.to);
  if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1);
  // Backslashes in a Windows path are separators, not escapes.
  return DRIVE_PATH.test(url) ? url : unescapeText(url);
}

const linkTitle = (ctx: Ctx, node: SyntaxNode | null): string =>
  node ? unescapeText(unquoted(ctx, node).slice(1, -1)) : "";

/** Link target of a Link/Image node, or null when it is only bracketed text. */
function linkTarget(ctx: Ctx, node: SyntaxNode): Ref | null {
  const marks = node.getChildren("LinkMark");
  if (marks.length < 2) return null;
  // "(" after "]" makes it an inline link, even with an empty destination.
  if (marks.length > 2) {
    // A bare URL in the link text is also a URL node; the destination follows the "]".
    const url = node.getChildren("URL").find((u) => u.from >= marks[1].to);
    return { url: url ? destination(ctx, url) : "", title: linkTitle(ctx, node.getChild("LinkTitle")) };
  }
  const label = node.getChild("LinkLabel");
  const explicit = label ? ctx.src.slice(label.from + 1, label.to - 1) : "";
  return ctx.refs.get(normalizeLabel(explicit || ctx.src.slice(marks[0].to, marks[1].from))) ?? null;
}

interface Inline {
  root: Node;
  /** Raw inline tags opened here. */
  open: string[];
  /** Inside emphasis or a link, where no container begins. */
  inner: boolean;
  /** Name of a dropped element whose contents are being skipped. */
  skip: string;
  end: number;
}

function htmlTag(ctx: Ctx, node: SyntaxNode, state: Inline): void {
  const tag = readTag(unquoted(ctx, node), 0);
  if (!tag || tag === "unfinished") return;
  const { name } = tag;
  if (state.skip) {
    if (tag.closing && name === state.skip) state.skip = "";
  } else if (DROPPED.has(name)) {
    if (tag.closing || tag.selfClosed) return;
    // Without a closing tag only the tag itself goes, so prose such as "use <form> here" survives.
    let last = ctx.lastClose.get(name);
    if (last === undefined) {
      last = ctx.src.toLowerCase().lastIndexOf(`</${name}`);
      ctx.lastClose.set(name, last);
    }
    if (last >= node.to && last < state.end) state.skip = name;
  } else if (!CONTAINERS.has(name)) {
    const { open } = state;
    if (!rawTag(ctx, tag, state.root)) return;
    if (!tag.closing) open.push(name);
    else if (open.includes(name)) open.splice(open.lastIndexOf(name), 1);
  } else if (!state.inner || tag.closing) {
    rawTag(ctx, tag, state.root);
  }
}

/** Renders the inline content in [from, to) of `node` into `root`. */
function inline(ctx: Ctx, node: SyntaxNode, root: Node, depth: number, inLink: boolean, from = node.from, to = node.to): void {
  // Not \s: an ideographic space at the start of a paragraph is its indentation.
  while (from < to && /[ \t\n]/.test(ctx.src[from])) from++;
  while (to > from && /[ \t\n]/.test(ctx.src[to - 1])) to--;
  const inner = /^(?:Emphasis|Strong|Strike|Link|Image)/.test(node.name);
  const state: Inline = { root, open: [], inner, skip: "", end: node.to };
  let pos = from;
  const text = (end: number) => {
    if (end <= pos || state.skip) return;
    const value = ctx.src.slice(pos, end).replace(/\n[ \t]+/g, "\n");
    root.appendChild(document.createTextNode(value));
  };
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from < pos) continue;
    if (child.from >= to) break;
    text(child.from);
    pos = child.to;
    if (child.name === "HTMLTag") htmlTag(ctx, child, state);
    else if (child.name === "QuoteMark") {
      if (ctx.src[pos] === " ") pos++;
    } else if (!state.skip) inlineNode(ctx, child, root, depth + 1, inLink, state);
  }
  text(to);
  // A forgotten `</b>` must not reach beyond the paragraph.
  for (const name of state.open.reverse()) rawTag(ctx, closingTag(name), root);
}

function inlineNode(ctx: Ctx, node: SyntaxNode, parent: Node, depth: number, inLink: boolean, state: Inline): void {
  const raw = () => ctx.src.slice(node.from, node.to);
  const emit = (value: string) => parent.appendChild(document.createTextNode(value));
  if (depth > MAX_DEPTH) {
    emit(raw());
    return;
  }
  const wrap = (tag: "em" | "strong" | "del") => inline(ctx, node, parent.appendChild(h(tag)), depth, inLink);
  switch (node.name) {
    case "Emphasis":
      wrap("em");
      break;
    case "StrongEmphasis":
      wrap("strong");
      break;
    case "Strikethrough":
      wrap("del");
      break;
    case "InlineCode": {
      const open = node.firstChild!;
      const close = node.lastChild!;
      let code = unquoted(ctx, node, open.to, close.from).replace(/\n/g, " ");
      if (code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
      if (node.parent?.name === "TableCell") code = code.replace(/\\\|/g, "|");
      parent.appendChild(h("code", null, code));
      break;
    }
    case "Link":
    case "Image": {
      const marks = node.getChildren("LinkMark");
      const target = linkTarget(ctx, node);
      if (!target) {
        literalLink(ctx, node, parent, depth, inLink, state);
      } else if (node.name === "Image") {
        const alt = document.createDocumentFragment();
        inline(ctx, node, alt, depth, true, marks[0].to, marks[1].from);
        parent.appendChild(image(target.url, alt.textContent ?? "", target.title));
      } else {
        inline(ctx, node, parent.appendChild(link(target.url, target.title)), depth, true, marks[0].to, marks[1].from);
      }
      break;
    }
    case "Autolink":
    case "URL": {
      const urlNode = node.name === "URL" ? node : node.getChild("URL");
      const label = urlNode ? ctx.src.slice(urlNode.from, urlNode.to) : raw();
      if (inLink) {
        emit(label);
        break;
      }
      let url = label;
      if (/^www\./i.test(url)) url = `http://${url}`;
      else if (!/^[a-z][a-z0-9+.-]+:/i.test(url) && url.includes("@")) url = `mailto:${url}`;
      parent.appendChild(link(url, "")).textContent = label;
      break;
    }
    case "Escape":
      emit(ctx.src.slice(node.from + 1, node.to));
      break;
    case "Entity":
      emit(decodeEntity(raw()));
      break;
    case "HardBreak":
      parent.appendChild(h("br"));
      break;
    case "Comment":
    case "ProcessingInstruction":
      break;
    default:
      if (!MARKS.has(node.name)) emit(raw());
  }
}

/** `[text]` with no definition: keep the brackets, still format what is inside. */
function literalLink(ctx: Ctx, node: SyntaxNode, parent: Node, depth: number, inLink: boolean, state: Inline): void {
  let pos = node.from;
  const emit = (end: number) => {
    if (end > pos && !state.skip) parent.appendChild(document.createTextNode(ctx.src.slice(pos, end)));
  };
  for (const child of childrenOf(node)) {
    if (child.name === "LinkMark" || child.name === "LinkLabel") continue;
    emit(child.from);
    if (child.name === "HTMLTag") htmlTag(ctx, child, state);
    else if (child.name !== "QuoteMark" && !state.skip) inlineNode(ctx, child, parent, depth + 1, inLink, state);
    pos = child.to;
  }
  emit(node.to);
}

// ---- blocks ----------------------------------------------------------------

function lineOf(ctx: Ctx, pos: number): number {
  let low = 0;
  let high = ctx.lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (ctx.lineStarts[mid] <= pos) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/** Whether the line above the one holding `pos` is blank (ignoring quote markers). */
function blankBefore(ctx: Ctx, pos: number): boolean {
  const line = lineOf(ctx, pos) - 1;
  return line > 0 && /^[>\s]*$/.test(ctx.src.slice(ctx.lineStarts[line - 1], ctx.lineStarts[line]));
}

const blockChildren = (node: SyntaxNode): SyntaxNode[] =>
  childrenOf(node).filter((c) => c.name !== "ListMark" && c.name !== "QuoteMark");

function isLoose(ctx: Ctx, items: SyntaxNode[]): boolean {
  return items.some(
    (item, i) => (i > 0 && blankBefore(ctx, item.from)) || blockChildren(item).some((c, j) => j > 0 && blankBefore(ctx, c.from)),
  );
}

function slug(ctx: Ctx, text: string): string {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");
  let out = base;
  while (ctx.slugs.has(out)) {
    const n = ctx.slugs.get(base)! + 1;
    ctx.slugs.set(base, n);
    out = `${base}-${n}`;
  }
  ctx.slugs.set(out, 0);
  return out;
}

function codeBlock(ctx: Ctx, node: SyntaxNode): HTMLPreElement {
  const parts = node.getChildren("CodeText");
  let text = parts.map((c) => ctx.src.slice(c.from, c.to)).join("");
  const code = h("code");
  if (node.name === "FencedCode") {
    // An indented fence removes up to the same indentation from its content.
    const first = parts.find((c) => ctx.src[c.from] !== "\n");
    if (first) {
      const column = (pos: number) => pos - ctx.lineStarts[lineOf(ctx, pos) - 1];
      const indent = column(node.from) - column(first.from);
      if (indent > 0) text = text.replace(new RegExp(`^ {1,${indent}}`, "gm"), "");
    }
    const info = node.getChild("CodeInfo");
    const lang = info ? unescapeText(ctx.src.slice(info.from, info.to)).split(/[\s{,]/)[0] : "";
    if (lang) code.setAttribute("data-lang", lang);
  }
  code.textContent = text;
  return h("pre", null, code);
}

function table(ctx: Ctx, node: SyntaxNode, depth: number): HTMLTableElement {
  let aligns: string[] = [];
  let columns = 0;
  const head = h("thead");
  const body = h("tbody");
  const cellsOf = (row: SyntaxNode): (SyntaxNode | null)[] => {
    const cells: (SyntaxNode | null)[] = [];
    let cell: SyntaxNode | null = null;
    let first = true;
    for (const child of childrenOf(row)) {
      if (child.name === "TableDelimiter") {
        if (!first) cells.push(cell);
        cell = null;
      } else if (child.name === "TableCell") cell = child;
      else continue;
      first = false;
    }
    if (cell) cells.push(cell);
    return cells;
  };
  const addRow = (section: HTMLElement, tag: "th" | "td", cells: (SyntaxNode | null)[]) => {
    const tr = section.appendChild(h("tr"));
    // Bounded, so that a wide header over thousands of short rows cannot exhaust the memory.
    const count = Math.min(columns, cells.length + ctx.padding);
    ctx.padding -= Math.max(0, count - cells.length);
    for (let i = 0; i < count; i++) {
      const el = tr.appendChild(h(tag));
      if (aligns[i]) el.setAttribute("align", aligns[i]);
      const cell = cells[i];
      if (!cell) continue;
      const outside = ctx.levels.length;
      enterLevel(ctx, "cell");
      inline(ctx, cell, el, depth + 1, false);
      // A forgotten `</table>` must not reach beyond the cell.
      const tables = ctx.levels.slice(outside).filter((level) => level.kind === "table").length;
      for (let n = 0; n < tables; n++) rawTag(ctx, closingTag("table"), el);
      leaveLevels(ctx, outside);
    }
  };
  for (const child of childrenOf(node)) {
    if (child.name === "TableDelimiter") {
      const spec = ctx.src.slice(child.from, child.to).trim().replace(/^\||\|$/g, "");
      aligns = spec.split("|").map((part) => {
        const s = part.trim();
        if (!s.endsWith(":")) return s.startsWith(":") ? "left" : "";
        return s.startsWith(":") ? "center" : "right";
      });
      // The header row precedes this line, so align its cells now.
      head.querySelectorAll("th").forEach((th, i) => aligns[i] && th.setAttribute("align", aligns[i]));
    } else if (child.name === "TableHeader") {
      const cells = cellsOf(child);
      columns = cells.length;
      addRow(head, "th", cells);
    } else if (child.name === "TableRow") {
      addRow(body, "td", cellsOf(child));
    }
  }
  return h("table", null, head, body.firstChild ? body : null);
}

function list(ctx: Ctx, node: SyntaxNode, depth: number): HTMLElement {
  const items = node.getChildren("ListItem");
  const el = h(node.name === "OrderedList" ? "ol" : "ul");
  if (node.name === "OrderedList") {
    const mark = items[0]?.getChild("ListMark");
    const start = mark ? parseInt(ctx.src.slice(mark.from, mark.to), 10) : 1;
    if (start !== 1) el.setAttribute("start", String(start));
  }
  const tight = !isLoose(ctx, items);
  if (!tight) el.className = "md-loose";
  for (const item of items) {
    const li = el.appendChild(h("li"));
    li.setAttribute("data-line", String(lineOf(ctx, item.from)));
    blocks(ctx, blockChildren(item), li, depth + 1, tight);
  }
  return el;
}

/** Renders one block, returning null for nodes with no output. */
function block(ctx: Ctx, node: SyntaxNode, depth: number, tight: boolean): Node | null {
  const raw = () => ctx.src.slice(node.from, node.to);
  if (depth > MAX_DEPTH) return h("p", null, raw());
  switch (node.name) {
    case "Paragraph": {
      const out = tight ? document.createDocumentFragment() : h("p");
      inline(ctx, node, out, depth, false);
      return out;
    }
    case "Task": {
      const marker = node.firstChild!;
      const box = h("input", { type: "checkbox", class: "md-checkbox" });
      box.setAttribute("disabled", "");
      if (/x/i.test(ctx.src.slice(marker.from, marker.to))) box.setAttribute("checked", "");
      const out = tight ? document.createDocumentFragment() : h("p");
      out.append(box, " ");
      inline(ctx, node, out, depth, false, marker.to);
      return out;
    }
    case "ATXHeading1":
    case "ATXHeading2":
    case "ATXHeading3":
    case "ATXHeading4":
    case "ATXHeading5":
    case "ATXHeading6":
    case "SetextHeading1":
    case "SetextHeading2": {
      const el = h(`h${node.name.slice(-1) as "1" | "2" | "3" | "4" | "5" | "6"}`);
      const marks = node.getChildren("HeaderMark");
      if (node.name.startsWith("ATX")) {
        // An empty heading has its only mark at the start; a second one is the closing sequence.
        inline(ctx, node, el, depth, false, marks[0]?.to ?? node.from, marks[1]?.from ?? node.to);
      } else {
        inline(ctx, node, el, depth, false, node.from, marks[marks.length - 1]?.from ?? node.to);
      }
      el.setAttribute("data-anchor", slug(ctx, el.textContent ?? ""));
      return el;
    }
    case "Blockquote": {
      const el = h("blockquote");
      blocks(ctx, blockChildren(node), el, depth + 1, false);
      return el;
    }
    case "BulletList":
    case "OrderedList":
      return list(ctx, node, depth);
    case "FencedCode":
    case "CodeBlock":
      return codeBlock(ctx, node);
    case "HorizontalRule":
      return h("hr");
    case "Table":
      return table(ctx, node, depth);
    case "LinkReference":
      // "[^1]: Note" is a footnote, not a link target.
      return raw().startsWith("[^") ? h("p", null, raw()) : null;
    case "ProcessingInstructionBlock":
    case "QuoteMark":
    case "ListMark":
      return null;
    default:
      return h("p", null, raw());
  }
}

function blocks(ctx: Ctx, nodes: SyntaxNode[], root: Node, depth: number, tight: boolean, topLevel = false): void {
  for (const node of nodes) {
    const line = topLevel ? lineOf(ctx, node.from) : 0;
    if (node.name === "HTMLBlock" || node.name === "CommentBlock") {
      htmlBlock(ctx, unquoted(ctx, node), root, line);
      continue;
    }
    const out = block(ctx, node, depth, tight);
    if (!out) continue;
    // Unwrapped paragraphs of a tight item would otherwise run together.
    if (tight && node.name === "Paragraph" && root.lastChild?.nodeType === 3) root.appendChild(document.createTextNode("\n"));
    if (line) (out as HTMLElement).setAttribute("data-line", String(line));
    root.appendChild(out);
  }
}

function collectRefs(ctx: Ctx, tree: ReturnType<typeof parser.parse>): void {
  tree.iterate({
    enter: (ref) => {
      if (ref.name !== "LinkReference") return;
      const node = ref.node;
      const label = node.getChild("LinkLabel");
      const url = node.getChild("URL");
      if (!label || !url || ctx.src[label.from + 1] === "^") return false;
      const key = normalizeLabel(ctx.src.slice(label.from + 1, label.to - 1));
      if (!ctx.refs.has(key)) ctx.refs.set(key, { url: destination(ctx, url), title: linkTitle(ctx, node.getChild("LinkTitle")) });
      return false;
    },
  });
}

/** Renders GitHub-flavoured Markdown to DOM nodes. Never uses innerHTML on a live document. */
export function renderMarkdown(source: string): DocumentFragment {
  let src = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const out = document.createDocumentFragment();

  const front = /^---[ \t]*\n(?:([\s\S]*?)\n)??---[ \t]*(?:\n|$)/.exec(src);
  if (front) {
    const pre = out.appendChild(h("pre", { class: "md-frontmatter" }, front[1] ?? ""));
    pre.setAttribute("data-line", "1");
    // Blanked rather than cut, so that offsets keep mapping to source lines.
    src = front[0].replace(/[^\n]+/g, "") + src.slice(front[0].length);
  }

  const lineStarts = [0];
  for (let i = src.indexOf("\n"); i >= 0; i = src.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  const ctx: Ctx = { src, lineStarts, refs: new Map(), slugs: new Map(), lastClose: new Map(), padding: MAX_PADDING, raw: new Map(), levels: [], nested: 0 };
  enterLevel(ctx, "page");

  try {
    if (RUNAWAY_NESTING.test(src)) throw new RangeError("nesting");
    const tree = gfm.parse(src);
    collectRefs(ctx, tree);
    const page = document.createDocumentFragment();
    blocks(ctx, childrenOf(tree.topNode), page, 0, false, true);
    out.append(ctx.raw.size ? nest(ctx, page) : page);
    // What a picture in a link is called must not pass for where the link goes.
    for (const el of out.querySelectorAll("a [title]")) el.removeAttribute("title");
  } catch {
    // Pathologically nested input (the parser also recurses on it) is shown as text.
    const pre = out.appendChild(h("pre", null, src));
    pre.setAttribute("data-line", "1");
  }
  return out;
}

async function highlightBlock(code: Element, highlighter: Highlighter): Promise<void> {
  const text = code.textContent ?? "";
  if (text.length > MAX_HIGHLIGHT) return;
  const description = LanguageDescription.matchLanguageName(languages, code.getAttribute("data-lang")!, true);
  if (!description) return;
  const support = await description.load();
  const out = document.createDocumentFragment();
  highlightCode(
    text,
    support.language.parser.parse(text),
    highlighter,
    (piece, classes) => out.append(classes ? h("span", { class: classes }, piece) : piece),
    () => out.append("\n"),
  );
  code.replaceChildren(out);
}

/** Colours `pre > code[data-lang]` blocks under root, loading grammars on demand. Unknown languages are left alone. Never rejects. */
export async function highlightCodeBlocks(root: ParentNode, highlighter: Highlighter): Promise<void> {
  await Promise.allSettled([...root.querySelectorAll("pre > code[data-lang]")].map((code) => highlightBlock(code, highlighter)));
}
