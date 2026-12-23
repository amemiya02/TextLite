// A small picture of the document beside it. Only the rows that fit are drawn, so the
// cost of a keystroke or a scroll step does not depend on how long the document is.

import { syntaxTree, type HighlightStyle } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type PluginValue, type ViewUpdate } from "@codemirror/view";
import { highlightTree, tagHighlighter } from "@lezer/highlight";
import { h } from "../ui/dom";

const WIDTH = 92;
const MARGIN = 6;
const COLUMNS = WIDTH - MARGIN;
/** Pixels per line of text, and how much of that is ink. */
const ROW = 2;
const INK = 1.5;
/** In a narrower editor the text needs the room. */
const MIN_EDITOR_WIDTH = 460;

interface Geometry {
  visible: boolean;
  height: number;
  /** How far the picture itself is scrolled when it is taller than the editor. */
  offset: number;
  sliderTop: number;
  sliderHeight: number;
  rows: { from: number; to: number; y: number }[];
}

class Minimap implements PluginValue {
  private readonly canvas = h("canvas");
  private readonly slider = h("div", { class: "cm-minimap-slider" });
  private readonly dom = h("div", { class: "cm-minimap", "aria-hidden": "true" }, this.canvas, this.slider);
  private colors: string[] | null = null;
  private grabbedAt: number | null = null;
  private geometry: Geometry | null = null;
  private ratio = 0;
  private ratioChange: MediaQueryList | null = null;
  private readonly measure = { key: this, read: () => this.read(), write: (g: Geometry) => this.draw(g) };
  private readonly schedule = () => this.view.requestMeasure(this.measure);

  constructor(
    private readonly view: EditorView,
    private readonly style: HighlightStyle,
    private readonly highlighter: ReturnType<typeof tagHighlighter>,
  ) {
    this.dom.style.width = `${WIDTH}px`;
    this.dom.addEventListener("pointerdown", this.onPointerDown);
    this.dom.addEventListener("pointermove", this.onPointerMove);
    this.dom.addEventListener("lostpointercapture", () => (this.grabbedAt = null));
    view.scrollDOM.append(this.dom);
    view.scrollDOM.addEventListener("scroll", this.schedule, { passive: true });
    this.schedule();
  }

  update(update: ViewUpdate): void {
    const reconfigured = update.transactions.some((tr) => tr.reconfigured);
    if (reconfigured) this.colors = null;
    if (reconfigured || update.docChanged || update.geometryChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) this.schedule();
  }

  destroy(): void {
    this.ratioChange?.removeEventListener("change", this.schedule);
    this.view.scrollDOM.removeEventListener("scroll", this.schedule);
    this.dom.remove();
  }

  /** On a screen with another scale the picture has to be drawn again. */
  private watchRatio(ratio: number): void {
    this.ratio = ratio;
    this.ratioChange?.removeEventListener("change", this.schedule);
    this.ratioChange = window.matchMedia(`(resolution: ${ratio}dppx)`);
    this.ratioChange.addEventListener("change", this.schedule);
  }

  private read(): Geometry {
    const { view } = this;
    const { scrollTop, scrollHeight, clientHeight: height } = view.scrollDOM;
    const scale = ROW / view.defaultLineHeight;
    const total = view.contentHeight * scale;
    const progress = scrollHeight > height ? scrollTop / (scrollHeight - height) : 0;
    const offset = Math.max(0, total - height) * progress;
    const geometry: Geometry = {
      visible: view.dom.clientWidth >= MIN_EDITOR_WIDTH && height > 0,
      height,
      offset,
      sliderTop: scrollTop * scale - offset,
      sliderHeight: height * scale,
      rows: [],
    };
    if (!geometry.visible) return geometry;
    const { length } = view.state.doc;
    let block = view.lineBlockAtHeight(offset / scale);
    for (;;) {
      const y = block.top * scale - offset;
      if (y > height) break;
      // A block with folded lines goes on after its first line, but shows only that.
      const end = block.to - block.from > COLUMNS ? block.from + COLUMNS : block.to;
      geometry.rows.push({ from: block.from, to: Math.min(end, view.state.doc.lineAt(block.from).to), y });
      if (block.to >= length) break;
      block = view.lineBlockAt(block.to + 1);
    }
    return geometry;
  }

  private draw(geometry: Geometry): void {
    this.geometry = geometry;
    const { visible, height, rows, sliderTop, sliderHeight } = geometry;
    this.dom.classList.toggle("hidden", !visible);
    if (!visible) return;
    this.dom.style.height = `${height}px`;
    this.slider.style.transform = `translateY(${sliderTop}px)`;
    this.slider.style.height = `${sliderHeight}px`;
    const ratio = window.devicePixelRatio || 1;
    if (ratio !== this.ratio) this.watchRatio(ratio);
    const [w, tall] = [Math.round(WIDTH * ratio), Math.round(height * ratio)];
    if (this.canvas.width !== w || this.canvas.height !== tall) {
      Object.assign(this.canvas, { width: w, height: tall });
      this.canvas.style.height = `${height}px`;
    }
    const ink = this.canvas.getContext("2d");
    if (!ink || rows.length === 0) return;
    ink.setTransform(ratio, 0, 0, ratio, 0, 0);
    ink.clearRect(0, 0, WIDTH, height);

    this.colors ??= this.readColors();
    const [plain, ...tints] = this.colors;
    const { state } = this.view;
    const { tabSize } = state;
    const tokens: { from: number; to: number; color: string }[] = [];
    const collect = (from: number, to: number, cls: string) => tokens.push({ from, to, color: tints[Number(cls.split(" ").pop())] || plain });
    // Neighbouring rows in one go, but without what lies between them where lines are long or folded.
    for (let first = 0, i = 1; i <= rows.length; i++) {
      if (i < rows.length && rows[i].from - rows[i - 1].to <= COLUMNS) continue;
      highlightTree(syntaxTree(state), this.highlighter, collect, rows[first].from, rows[i - 1].to);
      first = i;
    }

    let next = 0;
    for (const { from, to, y } of rows) {
      const text = state.sliceDoc(from, to);
      while (next < tokens.length && tokens[next].to <= from) next++;
      let token = next;
      let column = 0;
      // Neighbouring characters of one colour are one stroke.
      let start = -1;
      let color = plain;
      const stroke = () => {
        if (start < 0) return;
        ink.fillStyle = color;
        ink.fillRect(MARGIN + start, y, column - start, INK);
        start = -1;
      };
      for (let i = 0; i < text.length && column < COLUMNS; i++) {
        const code = text.charCodeAt(i);
        if (code === 32 || code === 9) {
          stroke();
          column += code === 9 ? tabSize - (column % tabSize) : 1;
          continue;
        }
        const pos = from + i;
        while (token < tokens.length && tokens[token].to <= pos) token++;
        const wanted = token < tokens.length && tokens[token].from <= pos ? tokens[token].color : plain;
        if (wanted !== color) {
          stroke();
          color = wanted;
        }
        if (start < 0) start = column;
        column++;
      }
      stroke();
    }
  }

  /** The colour of plain text, then one for each rule of the highlight style. A canvas cannot use CSS variables. */
  private readColors(): string[] {
    const css = getComputedStyle(this.view.dom);
    const resolve = (value: unknown) => {
      const variable = /^var\((.+)\)$/.exec(String(value ?? ""));
      return variable ? css.getPropertyValue(variable[1]).trim() : "";
    };
    return [css.color, ...this.style.specs.map((spec) => resolve(spec.color))];
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !this.geometry) return;
    e.preventDefault();
    const { sliderTop, sliderHeight } = this.geometry;
    const y = e.clientY - this.dom.getBoundingClientRect().top;
    // Taken beside the slider, the slider jumps under the pointer first.
    this.grabbedAt = y >= sliderTop && y <= sliderTop + sliderHeight ? y - sliderTop : sliderHeight / 2;
    this.dom.setPointerCapture(e.pointerId);
    this.onPointerMove(e);
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.grabbedAt == null || !this.geometry) return;
    const { scrollDOM, contentHeight, defaultLineHeight } = this.view;
    const { height, sliderHeight } = this.geometry;
    const travel = Math.min((contentHeight * ROW) / defaultLineHeight, height) - sliderHeight;
    const top = e.clientY - this.dom.getBoundingClientRect().top - this.grabbedAt;
    if (travel > 0) scrollDOM.scrollTop = (top / travel) * (scrollDOM.scrollHeight - scrollDOM.clientHeight);
  };
}

const theme = EditorView.baseTheme({
  ".cm-minimap": { position: "sticky", top: 0, right: 0, flex: "none", alignSelf: "flex-start", zIndex: 1, backgroundColor: "var(--ed-bg)", cursor: "default", userSelect: "none", touchAction: "none" },
  ".cm-minimap.hidden": { display: "none" },
  ".cm-minimap canvas": { display: "block", width: "100%", opacity: 0.55 },
  ".cm-minimap-slider": { position: "absolute", top: 0, left: 0, right: 0, minHeight: "12px", backgroundColor: "var(--hover)", opacity: 0, transition: "opacity var(--fast)" },
  ".cm-minimap:hover .cm-minimap-slider": { opacity: 1 },
  ".cm-minimap:active .cm-minimap-slider": { opacity: 1, backgroundColor: "var(--active)" },
});

export function minimap(style: HighlightStyle): Extension {
  const highlighter = tagHighlighter(style.specs.map((spec, i) => ({ tag: spec.tag, class: String(i) })));
  return [ViewPlugin.define((view) => new Minimap(view, style, highlighter)), theme];
}
