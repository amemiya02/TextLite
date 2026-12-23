// The tab strip: one tab per open document, reorderable by dragging.

import { backend } from "../core/backend";
import { runCommand } from "../core/commands";
import { dirname } from "../core/paths";
import { h, icon, iconButton } from "../ui/dom";
import type { Doc } from "../workspace/doc";
import { workspace } from "../workspace/workspace";
import { fileIcon, setFileIcon } from "../ui/fileIcons";
import { closeMenu, menuOpen, openMenu } from "../ui/menu";

const DRAG_THRESHOLD = 6;

/** For tabs with the same name: as much of the end of each folder as it takes to tell them apart. */
export function tabHints(docs: readonly { name: string; path: string | null }[]): string[] {
  const folders = docs.map((d) => (d.path ? dirname(d.path).split(/[\\/]/).filter(Boolean) : []));
  const ending = (i: number, length: number) => folders[i].slice(-length).join("/");
  return docs.map((doc, i) => {
    const rivals = docs.map((_, j) => j).filter((j) => j !== i && docs[j].name === doc.name);
    if (rivals.length === 0) return "";
    let length = 1;
    while (length < folders[i].length && rivals.some((j) => ending(j, length) === ending(i, length))) length++;
    return ending(i, length);
  });
}

export function createTabs(): HTMLElement {
  const strip = h("div", { class: "tabs-strip", role: "tablist", "aria-label": "Open files" });
  const newButton = iconButton("plus", "New File", () => runCommand("file.new"));
  const all = iconButton("chevron", "Show All Tabs", listAll, "tabs-all");
  const root = h("div", { class: "tabs" }, strip, newButton, all);
  const elements = new Map<string, HTMLElement>();

  const tabTitle = (doc: Doc) => (doc.path ?? doc.name) + (doc.missing ? " (deleted on disk)" : doc.dirty ? " (unsaved)" : "");

  function build(doc: Doc): HTMLElement {
    const el = h(
      "div",
      { class: "tab", role: "tab", dataset: { id: doc.id } },
      fileIcon(doc.name, doc.language),
      h("span", { class: "tab-label" }),
      h("span", { class: "tab-hint" }),
      h("button", { class: "tab-close", type: "button", tabIndex: -1, title: "Close", "aria-label": "Close tab" }, h("span", { class: "tab-dot" }), icon("close", 14)),
    );
    el.querySelector(".tab-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void workspace.close(doc);
    });
    el.addEventListener("auxclick", (e) => {
      if (e.button === 1) {
        e.preventDefault();
        void workspace.close(doc);
      }
    });
    el.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const index = workspace.docs.indexOf(doc);
      // The menu key has no pointer position.
      const box = el.getBoundingClientRect();
      openMenu(
        [
          { label: "Close", key: "Mod+W", run: () => workspace.close(doc) },
          { label: "Close Others", run: () => workspace.closeMany(workspace.docs.filter((d) => d !== doc)), disabled: workspace.docs.length < 2 },
          { label: "Close to the Right", run: () => workspace.closeMany(workspace.docs.slice(index + 1)), disabled: index === workspace.docs.length - 1 },
          { label: "Close Saved", run: () => workspace.closeMany(workspace.docs.filter((d) => !d.dirty)) },
          "-",
          { label: "Show in Other Pane", run: () => workspace.openBeside(doc) },
          "-",
          { label: "Copy Path", run: () => backend.writeClipboard(doc.path!), disabled: !doc.path },
          { label: "Reveal in File Manager", run: () => backend.reveal(doc.path!), disabled: !doc.path || !backend.native },
        ],
        e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left, y: box.bottom },
      );
    });
    return el;
  }

  function listAll(e: MouseEvent): void {
    if (menuOpen()) return closeMenu();
    const hints = tabHints(workspace.docs);
    openMenu(
      workspace.docs.map((doc, i) => ({ label: hints[i] ? `${doc.name} (${hints[i]})` : doc.name, checked: doc === workspace.active, run: () => workspace.activate(doc) })),
      { anchor: all },
      // A click without a count came from the keyboard.
      { owner: all, selectFirst: e.detail === 0 },
    );
  }

  /** Closes a tab from the keyboard, which then goes on from the next one. */
  async function closeAt(index: number): Promise<void> {
    if (!(await workspace.close(workspace.docs[index]))) return;
    const next = strip.children[Math.min(index, strip.children.length - 1)] as HTMLElement | undefined;
    next?.focus();
  }
  const syncOverflow = () => root.classList.toggle("overflowing", strip.scrollWidth > strip.clientWidth);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      syncOverflow();
      strip.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }).observe(strip);
  }

  function render(): void {
    const hints = tabHints(workspace.docs);
    const seen = new Set<string>();
    let previous: HTMLElement | null = null;
    for (const [i, doc] of workspace.docs.entries()) {
      seen.add(doc.id);
      let el = elements.get(doc.id);
      if (!el) elements.set(doc.id, (el = build(doc)));
      setFileIcon(el.firstElementChild as HTMLElement, doc.name, doc.language);
      const label = el.children[1] as HTMLElement;
      if (label.textContent !== doc.name) label.textContent = doc.name;
      const hint = el.children[2] as HTMLElement;
      if (hint.textContent !== hints[i]) hint.textContent = hints[i];
      el.title = tabTitle(doc);
      el.classList.toggle("active", doc === workspace.active);
      el.classList.toggle("visible", doc !== workspace.active && workspace.panes.some((p) => p.doc === doc));
      el.classList.toggle("dirty", doc.dirty);
      el.classList.toggle("missing", doc.missing);
      el.setAttribute("aria-selected", String(doc === workspace.active));
      el.tabIndex = doc === workspace.active ? 0 : -1;
      const expected: Element | null = previous ? previous.nextElementSibling : strip.firstElementChild;
      if (expected !== el) strip.insertBefore(el, expected);
      previous = el;
    }
    for (const [id, el] of elements) {
      if (!seen.has(id)) {
        el.remove();
        elements.delete(id);
      }
    }
    syncOverflow();
  }

  strip.addEventListener("keydown", (e) => {
    const tabs = [...strip.children] as HTMLElement[];
    const index = tabs.indexOf(e.target as HTMLElement);
    if (index < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "ArrowRight") tabs[(index + 1) % tabs.length].focus();
    else if (e.key === "ArrowLeft") tabs[(index - 1 + tabs.length) % tabs.length].focus();
    else if (e.key === "Home") tabs[0].focus();
    else if (e.key === "End") tabs[tabs.length - 1].focus();
    else if (e.key === "Enter" || e.key === " ") void workspace.activate(workspace.docs[index]);
    else if (e.key === "Delete") void closeAt(index);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  let drag: { doc: Doc; startX: number; moved: boolean; pointerId: number } | null = null;
  strip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>(".tab");
    if (!el || (e.target as HTMLElement).closest(".tab-close")) return;
    const doc = workspace.docs.find((d) => d.id === el.dataset.id);
    if (!doc) return;
    void workspace.activate(doc);
    drag = { doc, startX: e.clientX, moved: false, pointerId: e.pointerId };
  });
  strip.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD) return;
      drag.moved = true;
      strip.setPointerCapture(e.pointerId);
      strip.classList.add("dragging");
    }
    for (let i = 0; i < workspace.docs.length; i++) {
      const rect = elements.get(workspace.docs[i].id)?.getBoundingClientRect();
      if (rect && e.clientX >= rect.left && e.clientX < rect.right) {
        const from = workspace.docs.indexOf(drag.doc);
        const middle = rect.left + rect.width / 2;
        if ((i > from && e.clientX > middle) || (i < from && e.clientX < middle)) workspace.moveDoc(drag.doc, i);
        break;
      }
    }
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.moved) strip.releasePointerCapture(e.pointerId);
    strip.classList.remove("dragging");
    drag = null;
  };
  strip.addEventListener("pointerup", endDrag);
  strip.addEventListener("pointercancel", endDrag);
  strip.addEventListener("wheel", (e) => {
    if (e.deltaY !== 0 && e.deltaX === 0) {
      strip.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  root.addEventListener("dblclick", (e) => {
    if (e.target === strip || e.target === root) void runCommand("file.new");
  });

  workspace.events.on("tabs", render);
  workspace.events.on("active", () => {
    render();
    (workspace.active && elements.get(workspace.active.id))?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  workspace.events.on("doc", render);
  workspace.events.on("panes", render);
  render();
  return root;
}
