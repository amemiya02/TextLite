// A draggable divider between two areas. Positions are percentages of the container.

import { clamp } from "../core/util";
import { h } from "./dom";

export interface SplitterOptions {
  label: string;
  /** "row": the areas are side by side. */
  direction(): "row" | "column";
  /** Position of the divider when double-clicked. */
  initial: number;
  get(): number;
  set(percent: number): void;
  /** Called when a move is finished. */
  done(): void;
}

const MIN = 15;
const MAX = 85;

export function createSplitter(options: SplitterOptions): HTMLElement {
  const el = h("div", { class: "splitter", role: "separator", tabindex: "0", "aria-label": options.label, "aria-valuemin": String(MIN), "aria-valuemax": String(MAX) });
  const announce = () => el.setAttribute("aria-valuenow", String(Math.round(options.get())));
  const move = (percent: number) => {
    options.set(clamp(percent, MIN, MAX));
    announce();
  };
  announce();

  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add("active");
    const onMove = (ev: PointerEvent) => {
      const box = el.parentElement!.getBoundingClientRect();
      const row = options.direction() === "row";
      move(row ? ((ev.clientX - box.left) / box.width) * 100 : ((ev.clientY - box.top) / box.height) * 100);
    };
    const finish = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", finish);
      el.removeEventListener("pointercancel", finish);
      el.classList.remove("active");
      options.done();
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", finish);
  });
  el.addEventListener("dblclick", () => {
    move(options.initial);
    options.done();
  });
  el.addEventListener("keydown", (e) => {
    const row = options.direction() === "row";
    const step = e.key === (row ? "ArrowLeft" : "ArrowUp") ? -2 : e.key === (row ? "ArrowRight" : "ArrowDown") ? 2 : 0;
    if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    move(options.get() + step);
    options.done();
  });
  return el;
}

/** Reads a percentage kept in the session's interface state. */
export const storedPercent = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? clamp(value, MIN, MAX) : fallback;
