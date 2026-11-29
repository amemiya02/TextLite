// The tab strip: one tab per open document, reorderable by dragging.

import { runCommand } from "../core/commands";
import { backend } from "../core/backend";
import { h, icon } from "../core/util";
import { workspace, type Doc } from "../core/workspace";
import { fileIcon, setFileIcon } from "./fileIcons";
import { openMenu } from "./menu";

const DRAG_THRESHOLD = 6;

export function createTabs(): HTMLElement {
  const strip = h("div", { class: "tabs-strip", role: "tablist" });
  const newButton = h(
    "button",
    { class: "icon-button tabs-new", type: "button", title: "New File", "aria-label": "New File", onClick: () => runCommand("file.new") },
    icon("plus"),
  );
  const root = h("div", { class: "tabs" }, strip, newButton);
  const elements = new Map<string, HTMLElement>();

  function tabTitle(doc: Doc): string {
    const state = doc.missing ? " (deleted on disk)" : doc.dirty ? " (unsaved)" : "";
    return (doc.path ?? doc.name) + state;
  }

  function build(doc: Doc): HTMLElement {
    const el = h(
      "div",
      { class: "tab", role: "tab", dataset: { id: doc.id } },
      fileIcon(doc.name, doc.language),
      h("span", { class: "tab-label" }),
      h(
        "button",
        { class: "tab-close", type: "button", tabIndex: -1, title: "Close", "aria-label": "Close tab" },
        h("span", { class: "tab-dot" }),
        icon("close", 14),
      ),
    );
    el.querySelector(".tab-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void workspace.close(doc);
    });
    // Middle click closes.
    el.addEventListener("auxclick", (e) => {
      if (e.button === 1) {
        e.preventDefault();
        void workspace.close(doc);
      }
    });
    el.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault(); // no autoscroll cursor
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const index = workspace.docs.indexOf(doc);
      openMenu(
        [
          { label: "Close", key: "Mod+W", run: () => workspace.close(doc) },
          { label: "Close Others", run: () => workspace.closeMany(workspace.docs.filter((d) => d !== doc)), disabled: workspace.docs.length < 2 },
          { label: "Close to the Right", run: () => workspace.closeMany(workspace.docs.slice(index + 1)), disabled: index === workspace.docs.length - 1 },
          { label: "Close Saved", run: () => workspace.closeMany(workspace.docs.filter((d) => !d.dirty)) },
          "separator",
          { label: "Copy Path", run: () => backend.writeClipboard(doc.path!), disabled: !doc.path },
          { label: "Reveal in File Manager", run: () => backend.reveal(doc.path!), disabled: !doc.path || !backend.native },
        ],
        { x: e.clientX, y: e.clientY },
      );
    });
    return el;
  }

  function render(): void {
    const seen = new Set<string>();
    let previous: HTMLElement | null = null;
    for (const doc of workspace.docs) {
      seen.add(doc.id);
      let el = elements.get(doc.id);
      if (!el) {
        el = build(doc);
        elements.set(doc.id, el);
      }
      // A rename or a new language can change the icon.
      setFileIcon(el.firstElementChild as HTMLElement, doc.name, doc.language);
      const label = el.children[1] as HTMLElement;
      if (label.textContent !== doc.name) label.textContent = doc.name;
      el.title = tabTitle(doc);
      el.classList.toggle("active", doc === workspace.active);
      el.classList.toggle("dirty", doc.dirty);
      el.classList.toggle("missing", doc.missing);
      el.setAttribute("aria-selected", String(doc === workspace.active));
      // Keep DOM order in sync without recreating nodes (preserves drag capture).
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
    root.classList.toggle("empty", workspace.docs.length === 0);
  }

  function revealActive(): void {
    const el = workspace.active && elements.get(workspace.active.id);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // Pointer-based reordering (HTML5 drag and drop is unavailable while the
  // native file-drop handler is active).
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
        // Swap only once the pointer passes the neighbour's midpoint, to avoid flicker.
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

  strip.addEventListener(
    "wheel",
    (e) => {
      if (e.deltaY !== 0 && e.deltaX === 0) {
        strip.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false },
  );
  root.addEventListener("dblclick", (e) => {
    if (e.target === strip || e.target === root) void runCommand("file.new");
  });

  workspace.events.on("tabs", render);
  workspace.events.on("active", () => {
    render();
    revealActive();
  });
  workspace.events.on("doc", render);
  render();
  return root;
}
