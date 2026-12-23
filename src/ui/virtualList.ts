// Draws only the rows of a long list that can be seen. All rows have the same height.

import { h } from "./dom";

const OVERSCAN = 8;

export interface VirtualList {
  /** Draws again, for a list of this many rows. */
  update(count: number): void;
  /** Scrolls as little as needed to show a row. */
  reveal(index: number): void;
}

export function virtualList(container: HTMLElement, rowHeight: number, renderRow: (index: number) => HTMLElement): VirtualList {
  const sizer = h("div", { class: "virtual-rows", role: "presentation" });
  // Positions are measured from the container.
  container.style.position = "relative";
  container.append(sizer);
  let count = 0;
  let first = 0;
  let last = 0;

  function draw(force: boolean): void {
    // Without a layout yet (hidden, or a test) a screenful is assumed.
    const height = container.clientHeight || 900;
    // After the list got shorter the container may still be scrolled to where it used to go on.
    const top = Math.max(0, Math.min(container.scrollTop - sizer.offsetTop, count * rowHeight - height));
    const from = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN);
    const to = Math.min(count, Math.ceil((top + height) / rowHeight) + OVERSCAN);
    if (!force && from >= first && to <= last && to > from) return;
    first = Math.max(0, from - OVERSCAN);
    last = Math.min(count, to + OVERSCAN);
    const rows = document.createDocumentFragment();
    for (let i = first; i < last; i++) rows.append(renderRow(i));
    sizer.style.paddingTop = `${first * rowHeight}px`;
    sizer.style.height = `${count * rowHeight}px`;
    sizer.replaceChildren(rows);
  }

  container.addEventListener("scroll", () => draw(false), { passive: true });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => draw(false)).observe(container);

  return {
    update(next) {
      count = next;
      draw(true);
    },
    reveal(index) {
      if (index < 0 || index >= count) return;
      const top = sizer.offsetTop + index * rowHeight;
      if (top < container.scrollTop) container.scrollTop = top;
      else if (top + rowHeight > container.scrollTop + container.clientHeight) container.scrollTop = top + rowHeight - container.clientHeight;
      draw(false);
    },
  };
}
