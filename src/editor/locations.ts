// Lists of places in the current document (symbols, search matches,
// bookmarks). Moving through a list shows each place in the editor; cancelling
// puts the view back where it was.

import { EditorSelection, type StateEffect, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { filterItems, openQuickPick, type PickItem } from "../ui/quickpick";

export interface Place {
  from: number;
  to: number;
}

export interface Preview {
  show(place: Place): void;
  /** Returns to the selection and scroll position from before the first `show`. */
  restore(): void;
  /** Stays where the last `show` left the view. */
  keep(): void;
}

export function createPreview(view: EditorView): Preview {
  let origin: { doc: Text; selection: EditorSelection; scroll: StateEffect<unknown> } | null = null;
  return {
    show(place) {
      const { state } = view;
      origin ??= { doc: state.doc, selection: state.selection, scroll: view.scrollSnapshot() };
      // The positions were computed for one version of the text.
      if (state.doc !== origin.doc) return;
      const from = Math.min(place.from, state.doc.length);
      const to = Math.min(Math.max(from, place.to), state.doc.length);
      view.dispatch({
        selection: EditorSelection.single(from, to),
        effects: EditorView.scrollIntoView(from, { y: "center" }),
      });
    },
    restore() {
      if (origin && view.state.doc === origin.doc) {
        view.dispatch({ selection: origin.selection, effects: origin.scroll });
      }
      origin = null;
    },
    keep() {
      origin = null;
    },
  };
}

/**
 * Selects a place, scrolls to it and gives the editor the focus. `doc` is the
 * text the place was computed for: if the view shows something else by now
 * (another tab, a reloaded file), nothing happens.
 */
export function jumpTo(view: EditorView, place: Place, doc: Text): void {
  if (view.state.doc !== doc) return;
  const from = Math.min(place.from, view.state.doc.length);
  const to = Math.min(Math.max(from, place.to), view.state.doc.length);
  view.dispatch({
    selection: EditorSelection.single(from, to),
    effects: EditorView.scrollIntoView(from, { y: "center" }),
    userEvent: "select",
  });
  view.focus();
}

export interface LocationItem extends Place {
  label: string;
  description?: string;
  hint?: string;
  /** Characters of the label to emphasise while nothing is typed. */
  positions?: number[];
}

export interface LocationOptions {
  placeholder: string;
  items: LocationItem[];
  /** Index of the item to start on. */
  initial?: number;
  emptyText?: string;
  maxItems?: number;
}

/** Shows a filterable list of places in `view`'s document and jumps to the chosen one. */
export function pickLocation(view: EditorView, options: LocationOptions): void {
  const preview = createPreview(view);
  const doc = view.state.doc;
  const items = options.items.map<PickItem>((item) => ({
    label: item.label,
    description: item.description,
    hint: item.hint,
    positions: item.positions,
    data: { from: item.from, to: item.to } satisfies Place,
  }));
  openQuickPick({
    placeholder: options.placeholder,
    maxItems: options.maxItems,
    provide: (query) => (query.trim() ? filterItems(items, query) : items),
    initialIndex: (_, query) => (query.trim() ? 0 : (options.initial ?? 0)),
    emptyText: (query) => (query.trim() ? "No matching results" : (options.emptyText ?? "Nothing to show")),
    onHighlight(item) {
      if (item) preview.show(item.data as Place);
    },
    onAccept(item) {
      if (!item) {
        preview.restore();
        return;
      }
      preview.keep();
      jumpTo(view, item.data as Place, doc);
    },
    onCancel: () => preview.restore(),
  });
}
