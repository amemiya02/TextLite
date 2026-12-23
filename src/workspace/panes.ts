// The editor areas. With the window split there are two, and they may show the same
// document: one of them then owns its state and undo history, the other mirrors it.

import { closeCompletion } from "@codemirror/autocomplete";
import { historyField, isolateHistory } from "@codemirror/commands";
import { Annotation, Transaction, type EditorState, type StateEffect, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isBookmarkEffect } from "../editor/bookmarks";
import { cmp, historyFrom, mirrorState } from "../editor/extensions";
import { h } from "../ui/dom";
import type { Doc } from "./doc";
import type { SplitDirection } from "./session";

export interface Pane {
  readonly el: HTMLElement;
  readonly view: EditorView;
  doc: Doc | null;
  /** True for the second view of a document: the other pane, the focused one if any, keeps its state and history. */
  mirror: boolean;
}

/** Marks a change that was copied from the other pane showing the same document. */
const fromTwin = Annotation.define<boolean>();

export class Panes {
  list: Pane[] = [];
  focused: Pane;
  direction: SplitDirection = "row";

  constructor(
    private readonly area: HTMLElement,
    private readonly emptyState: EditorState,
    private readonly onFocus: (pane: Pane) => void,
  ) {
    this.focused = this.add();
  }

  add(before = false): Pane {
    const el = h("div", { class: "editor-pane" });
    const pane: Pane = {
      el,
      doc: null,
      mirror: false,
      view: new EditorView({
        parent: el,
        state: this.emptyState,
        dispatchTransactions: (trs, view) => {
          view.update(trs);
          this.copyToTwin(pane, trs);
        },
      }),
    };
    el.addEventListener("focusin", () => this.onFocus(pane));
    if (before) {
      this.area.prepend(el);
      this.list.unshift(pane);
    } else {
      this.area.append(el);
      this.list.push(pane);
    }
    return pane;
  }

  /** Takes a pane away for good. Its document stays open. */
  remove(pane: Pane): void {
    this.clear(pane);
    this.list = this.list.filter((p) => p !== pane);
    pane.view.destroy();
    pane.el.remove();
  }

  other = (pane: Pane): Pane | undefined => this.list.find((p) => p !== pane);
  showing = (doc: Doc): Pane[] => this.list.filter((p) => p.doc === doc);
  isShown = (doc: Doc): boolean => this.list.some((p) => p.doc === doc);

  /** The other pane, if it shows the same document. */
  private twinOf(pane: Pane): Pane | null {
    return pane.doc ? (this.list.find((p) => p !== pane && p.doc === pane.doc) ?? null) : null;
  }

  private copyToTwin(pane: Pane, transactions: readonly Transaction[]): void {
    const twin = this.twinOf(pane);
    if (!twin) return;
    for (const tr of transactions) {
      const effects = tr.effects.filter(isBookmarkEffect);
      if (tr.annotation(fromTwin) || (!tr.docChanged && !effects.length)) continue;
      const annotations: Annotation<unknown>[] = [fromTwin.of(true)];
      const { length } = twin.view.state.doc;
      if (length !== tr.changes.length) {
        // Never expected, but a pane that shows something else than what is saved would lose text.
        console.error("The two panes were out of step");
        twin.view.dispatch({ changes: { from: 0, to: length, insert: pane.view.state.doc }, annotations, filter: false });
        return;
      }
      const userEvent = tr.annotation(Transaction.userEvent);
      // Nobody types in the other pane, so it must not offer completions.
      if (userEvent && !tr.isUserEvent("input.type")) annotations.push(Transaction.userEvent.of(userEvent));
      if (tr.annotation(Transaction.addToHistory) === false) annotations.push(Transaction.addToHistory.of(false));
      const isolate = tr.annotation(isolateHistory);
      if (isolate) annotations.push(isolateHistory.of(isolate));
      // Unfiltered: what reacts to typing (such as re-indenting after a brace) has already done so.
      twin.view.dispatch({ changes: tr.changes, effects, annotations, filter: false });
    }
  }

  /** Applies a change to a document that is shown. Returns false if it is not. */
  dispatch(doc: Doc, spec: TransactionSpec): boolean {
    const owner = this.list.find((p) => p.doc === doc && !p.mirror);
    if (!owner) return false;
    owner.view.dispatch(spec);
    // Text and bookmarks reach a second view on their own; its configuration does not.
    const effects = ([spec.effects ?? []] as (StateEffect<unknown> | readonly StateEffect<unknown>[])[]).flat().filter((e) => !isBookmarkEffect(e));
    if (effects.length) this.twinOf(owner)?.view.dispatch({ effects });
    return true;
  }

  /** Puts a loaded document in a pane. */
  show(pane: Pane, doc: Doc): void {
    this.clear(pane);
    const owner = this.list.find((p) => p !== pane && p.doc === doc);
    pane.doc = doc;
    pane.mirror = !!owner;
    const { view } = pane;
    view.setState(owner ? mirrorState(doc.state!) : doc.state!);
    const scroll = owner ? owner.view.scrollSnapshot() : doc.scroll;
    if (scroll) {
      view.dispatch({ effects: scroll });
    } else {
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
      const head = doc.state!.selection.main.head;
      if (head > 0) view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "center" }) });
    }
  }

  /** Takes the document out of a pane, keeping its state for the next time it is shown. */
  private clear(pane: Pane): void {
    const { doc, view } = pane;
    if (!doc) return;
    // Its timer would run into the next state otherwise.
    closeCompletion(view);
    const twin = this.twinOf(pane);
    if (twin && !pane.mirror) this.takeOver(twin);
    if (!pane.mirror) {
      doc.state = view.state;
      doc.scroll = view.scrollSnapshot();
    }
    pane.doc = null;
    pane.mirror = false;
  }

  /** Empties a pane whose document was closed. Read-only, as nothing would keep what is typed. */
  blank(pane: Pane): void {
    pane.doc = null;
    pane.mirror = false;
    closeCompletion(pane.view);
    pane.view.setState(this.emptyState);
  }

  /**
   * Makes a mirror the owner of its document by moving the undo history to it. The
   * history remembers cursors, so it has to be with the pane that is being edited.
   */
  takeOver(pane: Pane): void {
    const owner = pane.mirror && this.twinOf(pane);
    if (!owner) return;
    // Setting the selection makes the history note it, so that redo returns to the edit and not to this pane's cursor.
    const { state } = owner.view;
    const past = state.update({ selection: state.selection }).state.field(historyField, false);
    owner.mirror = true;
    owner.view.dispatch({ effects: cmp.history.reconfigure([]) });
    pane.mirror = false;
    pane.view.dispatch({ effects: cmp.history.reconfigure(historyFrom(past)) });
  }
}
