// Live Markdown preview beside the editor. Follows the visible Markdown document,
// its scroll position and its edits. The renderer is loaded on first use.

import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import "../styles/markdown.css";
import { backend } from "../core/backend";
import { resolveReference } from "../core/paths";
import { clamp } from "../core/util";
import { h } from "../ui/dom";
import type { Doc } from "../workspace/doc";
import type { Pane } from "../workspace/panes";
import { workspace } from "../workspace/workspace";
import { highlightStyle } from "../editor/extensions";
import { toast } from "../ui/dialogs";
import { createSplitter, storedPercent } from "../ui/splitter";

export interface MarkdownPreview {
  /** Placed after the editor panes, in this order. */
  elements: HTMLElement[];
  toggle(): void;
  isOpen(): boolean;
  available(): boolean;
}

/** Beyond this, laying out the page takes seconds. */
const MAX_LENGTH = 1_500_000;
/** How long a new page waits for its code colours and pictures before it is shown without them. */
const PATIENCE = 150;

interface Picture {
  /** Object URL. */
  url: Promise<string | null>;
  state: "loading" | "loaded" | "slow";
}
/** A page's pictures by path. */
type Pictures = Map<string, Picture>;

const isMarkdown = (doc: Doc | null): doc is Doc => doc?.language === "Markdown" && !!doc.state && doc.state.doc.length <= MAX_LENGTH;

export function createMarkdownPreview(): MarkdownPreview {
  const body = h("div", { class: "md-body" });
  const el = h("div", { class: "md-preview", role: "document", "aria-label": "Markdown preview", tabindex: "0", hidden: true }, body);
  const size = () => storedPercent(workspace.uiState.previewSize, 55);
  const applySize = () => (el.style.flexBasis = `${100 - size()}%`);
  const splitter = createSplitter({
    label: "Resize Markdown preview",
    direction: () => "row",
    initial: 55,
    get: size,
    set(percent) {
      workspace.uiState.previewSize = percent;
      applySize();
    },
    done: () => workspace.touchSession(),
  });
  splitter.setAttribute("aria-orientation", "vertical");
  splitter.hidden = true;

  /** What is on the page, and what will be once the running render is done. */
  let shown: { doc: Doc; text: Text } | null = null;
  let target: { doc: Doc; text: Text } | null = null;
  let pictures: Pictures = new Map();
  let anchors: { line: number; el: HTMLElement }[] = [];
  let run = 0;
  let delay = 80;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let followed: EditorView | null = null;
  let frame = 0;

  const isOpen = () => workspace.uiState.markdownPreview === true;
  const source = (): Pane | null =>
    [workspace.focusedPane, ...workspace.panes].find((p) => isMarkdown(p.doc) && (p.doc !== workspace.active || p === workspace.focusedPane)) ?? null;

  // ---- pictures ---------------------------------------------------------------

  function release(cache: Pictures): void {
    for (const { url } of cache.values()) void url.then((u) => u && URL.revokeObjectURL(u));
    cache.clear();
  }

  function loadPicture(path: string, cache: Pictures): Picture {
    let picture = cache.get(path);
    if (!picture) {
      const url = backend.readImage(path).then((blob) => (blob ? URL.createObjectURL(blob) : null), () => null);
      const loading: Picture = (picture = { url, state: "loading" });
      cache.set(path, loading);
      void url.then((u) => {
        loading.state = "loaded";
        // A missing picture may be there next time.
        if (!u) cache.delete(path);
      });
    }
    return picture;
  }

  async function fillPictures(root: ParentNode, doc: Doc, cache: Pictures): Promise<void> {
    await Promise.all(
      [...root.querySelectorAll<HTMLImageElement>("img[data-src]")].map(async (img) => {
        const ref = img.dataset.src!;
        if (ref.startsWith("data:")) {
          img.src = ref;
          return;
        }
        const path = resolveReference(ref, doc.path, workspace.folder);
        const picture = path && loadPicture(path, cache);
        if (!picture) return;
        const filled = picture.url.then((url) => {
          if (url) img.src = url;
        });
        // The page has already waited for a slow one.
        if (picture.state !== "slow") await filled;
      }),
    );
  }

  // ---- rendering --------------------------------------------------------------

  async function render(doc: Doc): Promise<void> {
    const id = ++run;
    const text = doc.state!.doc;
    target = { doc, text };
    const { renderMarkdown, highlightCodeBlocks } = await import("../editor/markdown");
    if (id !== run) return;
    let started = performance.now();
    const content = renderMarkdown(text.toString());
    let busy = performance.now() - started;
    const cache: Pictures = shown?.doc === doc ? pictures : new Map();
    // Usually coloured and illustrated before it is shown, so that typing does not make it flicker.
    const extras = Promise.all([highlightCodeBlocks(content, highlightStyle), fillPictures(content, doc, cache)]);
    await Promise.race([extras, new Promise((resolve) => setTimeout(resolve, PATIENCE))]);
    for (const picture of cache.values()) if (picture.state === "loading") picture.state = "slow";
    if (id !== run) {
      if (cache !== pictures) release(cache);
      return;
    }
    started = performance.now();
    const top = shown?.doc === doc ? el.scrollTop : 0;
    body.replaceChildren(content);
    if (cache !== pictures) release(pictures);
    pictures = cache;
    shown = target;
    anchors = [...body.querySelectorAll<HTMLElement>("[data-line]")].map((a) => ({ line: Number(a.dataset.line), el: a }));
    el.scrollTop = top;
    syncScroll();
    // Long documents update less often, so that typing stays smooth.
    busy += performance.now() - started;
    delay = clamp(busy * 3, 80, 1500);
  }

  function clear(): void {
    run++;
    target = shown = null;
    anchors = [];
    body.replaceChildren();
    release(pictures);
  }

  function update(): void {
    const pane = isOpen() ? source() : null;
    const visible = pane != null;
    if (el.hidden === visible) {
      el.hidden = splitter.hidden = !visible;
      applySize();
    }
    follow(pane?.view ?? null);
    clearTimeout(timer);
    const doc = pane?.doc;
    if (doc && target?.doc === doc) {
      if (target.text !== doc.state!.doc) timer = setTimeout(() => void render(doc), delay);
      return;
    }
    // Whatever is being rendered is no longer wanted; the page may still be right.
    run++;
    target = shown;
    if (doc) {
      if (shown?.doc === doc) update();
      else void render(doc);
    } else if (!isOpen() || !shown || !workspace.docs.includes(shown.doc)) clear();
  }

  // ---- scrolling --------------------------------------------------------------

  const onScroll = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      syncScroll();
    });
  };

  function follow(view: EditorView | null): void {
    if (view === followed) return;
    followed?.scrollDOM.removeEventListener("scroll", onScroll);
    followed = view;
    followed?.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
  }

  /** Shows the part of the page that belongs to the first line visible in the editor. */
  function syncScroll(): void {
    if (!followed || !shown || el.hidden || anchors.length === 0) return;
    const scroller = followed.scrollDOM;
    if (scroller.scrollTop <= 0) {
      el.scrollTop = 0;
      return;
    }
    const height = scroller.getBoundingClientRect().top - followed.documentTop;
    const block = followed.lineBlockAtHeight(height);
    const { doc } = followed.state;
    const line = doc.lineAt(block.from).number + clamp((height - block.top) / Math.max(1, block.height), 0, 1);
    let next = anchors.findIndex((a) => a.line > line);
    if (next < 0) next = anchors.length;
    const base = body.getBoundingClientRect().top;
    const topOf = (i: number) => anchors[i].el.getBoundingClientRect().top - base;
    const fromLine = next > 0 ? anchors[next - 1].line : 1;
    const from = next > 0 ? topOf(next - 1) : 0;
    const toLine = next < anchors.length ? anchors[next].line : doc.lines + 1;
    const to = next < anchors.length ? topOf(next) : body.scrollHeight;
    el.scrollTop = from + (to - from) * clamp((line - fromLine) / Math.max(1, toLine - fromLine), 0, 1);
  }

  // ---- links ------------------------------------------------------------------

  async function openLink(ref: string): Promise<void> {
    if (/^(https?|mailto):/i.test(ref)) return backend.openExternal(ref);
    const hash = ref.indexOf("#");
    const target = hash < 0 ? ref : ref.slice(0, hash);
    if (!target) {
      const name = decode(ref.slice(1)).toLowerCase();
      const heading = [...body.querySelectorAll<HTMLElement>("[data-anchor]")].find((a) => a.dataset.anchor === name);
      heading?.scrollIntoView({ block: "start" });
      return;
    }
    const path = resolveReference(target, shown?.doc.path ?? null, workspace.folder);
    const info = path ? await backend.pathInfo(path).catch(() => null) : null;
    if (path && info?.exists && !info.isDir) await workspace.openPath(path);
    else toast(`The link target was not found: ${target}`, { type: "warning" });
  }

  const linkAt = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>("[data-href]");
  const onActivate = (e: Event) => {
    const link = linkAt(e);
    if (!link) return;
    e.preventDefault();
    openLink(link.dataset.href!).catch((error) => toast(`Could not open the link: ${String(error)}`, { type: "error" }));
  };
  el.addEventListener("click", onActivate);
  // Pictures that arrive late move what is below them.
  body.addEventListener("load", onScroll, true);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") onActivate(e);
  });
  el.addEventListener("dblclick", (e) => {
    const block = (e.target as HTMLElement).closest<HTMLElement>("[data-line]");
    if (!block || linkAt(e) || !shown) return;
    const { doc } = shown;
    void workspace.activate(doc).then(() => workspace.reveal(doc, { line: Number(block.dataset.line) }));
  });

  workspace.events.on("active", update);
  workspace.events.on("panes", update);
  workspace.events.on("doc", update);
  workspace.events.on("text", (doc) => {
    if (doc === target?.doc) update();
  });
  workspace.events.on("restored", update);
  workspace.events.on("tabs", () => {
    if (el.hidden && shown && !workspace.docs.includes(shown.doc)) clear();
  });

  return {
    elements: [splitter, el],
    isOpen,
    available: () => isMarkdown(workspace.active) || (isOpen() && !el.hidden),
    toggle() {
      workspace.uiState.markdownPreview = !isOpen();
      update();
      workspace.touchSession();
    },
  };
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
