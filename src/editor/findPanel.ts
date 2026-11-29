// Find / replace bar shown at the top of the editor (replaces CodeMirror's
// default search panel, keeps its search engine).

import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type Command, type DecorationSet, type Panel, type ViewUpdate } from "@codemirror/view";
import { debounce, h, icon, isMac } from "../core/util";
import { toast } from "../ui/dialogs";
import { pickLocation, type LocationItem } from "../ui/locations";

const COUNT_LIMIT = 9999;
const LIST_LIMIT = 2000;
const SNIPPET_LENGTH = 160;

/** Whether the replace row is visible; shared by all documents. */
let showReplace = false;

// ---- search in selection --------------------------------------------------------

/** Limits the search to these ranges; null or an empty list searches the whole document. */
const setScope = StateEffect.define<readonly { from: number; to: number }[] | null>();
const scopeMark = Decoration.mark({ class: "cm-searchScope" });

/** The part of the document "Find in Selection" searches. It follows edits. */
export const searchScope = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setScope)) {
        const ranges = (effect.value ?? []).filter((r) => r.to > r.from);
        value = ranges.length ? Decoration.set(ranges.map((r) => scopeMark.range(r.from, r.to)), true) : Decoration.none;
      }
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const hasScope = (state: EditorState) => (state.field(searchScope, false)?.size ?? 0) > 0;

/** Match filter used while a scope is set: the match must lie inside one of its ranges. */
function scopeTest(_match: string, state: EditorState, from: number, to: number): boolean {
  const scope = state.field(searchScope, false);
  if (!scope || scope.size === 0) return true;
  let inside = false;
  scope.between(from, to, (start, end) => {
    if (start <= from && end >= to) inside = true;
  });
  return inside;
}

/**
 * Every match of `query`. With a scope set, only the scoped ranges are read:
 * filtering a whole-document search would scan a large file on each call.
 * Each range is read to the end of its last line, so "$" and ".*" see the
 * same text as Find Next does; the query's own filter then drops anything
 * that reaches past the scope.
 */
function* allMatches(state: EditorState, query: SearchQuery): Generator<{ from: number; to: number }> {
  const scope = state.field(searchScope, false);
  if (!scope || scope.size === 0) {
    const cursor = query.getCursor(state);
    for (let r = cursor.next(); !r.done; r = cursor.next()) yield r.value;
    return;
  }
  for (const range = scope.iter(); range.value; range.next()) {
    const cursor = query.getCursor(state, range.from, state.doc.lineAt(range.to).to);
    for (let r = cursor.next(); !r.done; r = cursor.next()) yield r.value;
  }
}

function withScope(query: SearchQuery, scoped: boolean): SearchQuery {
  return new SearchQuery({
    search: query.search,
    replace: query.replace,
    caseSensitive: query.caseSensitive,
    literal: query.literal,
    regexp: query.regexp,
    wholeWord: query.wholeWord,
    test: scoped ? scopeTest : undefined,
  });
}

/** Closes the find bar. The selection scope ends with it, so F3 searches everywhere again. */
export const closeFind: Command = (view) => {
  if (hasScope(view.state)) {
    view.dispatch({ effects: [setScope.of(null), setSearchQuery.of(withScope(getSearchQuery(view.state), false))] });
  }
  return closeSearchPanel(view);
};

// ---- list of matches ------------------------------------------------------------

/** Opens a list of every match of the current search in this document. */
export function listMatches(view: EditorView): void {
  const { state } = view;
  const query = getSearchQuery(state);
  if (!query.search || !query.valid) {
    openFind(view, false);
    return;
  }
  const here = state.selection.main.from;
  const items: LocationItem[] = [];
  let total = 0;
  let initial = -1;
  for (const { from, to } of allMatches(state, query)) {
    total++;
    if (total > COUNT_LIMIT) break;
    if (items.length >= LIST_LIMIT) continue;
    if (initial < 0 && from >= here) initial = items.length;
    const line = state.doc.lineAt(from);
    const col = from - line.from;
    // Long lines show a window around the match; indentation is dropped.
    const indent = line.text.length - line.text.trimStart().length;
    const start = Math.max(Math.min(indent, col), line.text.length > SNIPPET_LENGTH ? col - 40 : 0);
    const text = line.text.slice(start, start + SNIPPET_LENGTH).replace(/\t/g, " ");
    const prefix = start > indent ? "…" : "";
    const first = prefix.length + col - start;
    const length = Math.max(1, Math.min(to, line.to) - from);
    const positions: number[] = [];
    for (let i = first; i < Math.min(first + length, prefix.length + text.length); i++) positions.push(i);
    items.push({ label: prefix + text, hint: `${line.number}:${col + 1}`, positions, from, to });
  }
  if (total === 0) {
    toast(`No matches for “${query.search}”.`);
    return;
  }
  const count = total > COUNT_LIMIT ? `${COUNT_LIMIT.toLocaleString()}+` : total.toLocaleString();
  const shown = total > items.length ? `First ${items.length.toLocaleString()} of ${count}` : count;
  pickLocation(view, {
    placeholder: `${shown} ${total === 1 ? "match" : "matches"} for “${query.search}”. Type to filter.`,
    items,
    initial: Math.max(0, initial),
    maxItems: LIST_LIMIT,
  });
}

// ---- the bar ----------------------------------------------------------------------

function iconButton(name: string, title: string, onClick: () => void): HTMLButtonElement {
  return h("button", { class: "icon-button", type: "button", title, "aria-label": title, onClick }, icon(name));
}

export function createFindPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);
  const alt = isMac ? "⌥" : "Alt+";

  const findInput = h("input", {
    class: "find-input",
    type: "text",
    placeholder: "Find",
    spellcheck: false,
    autocomplete: "off",
    "aria-label": "Find",
    "main-field": "true",
  });
  const replaceInput = h("input", {
    class: "find-input",
    type: "text",
    placeholder: "Replace",
    spellcheck: false,
    autocomplete: "off",
    "aria-label": "Replace",
  });
  const count = h("span", { class: "find-count", "aria-live": "polite" });

  const toggles = {
    caseSensitive: toggle("Aa", `Match Case (${alt}C)`),
    wholeWord: toggle("ab", `Match Whole Word (${alt}W)`, "word"),
    regexp: toggle(".*", `Use Regular Expression (${alt}R)`),
  };

  function toggle(label: string, title: string, extraClass = ""): HTMLButtonElement {
    const button = h(
      "button",
      { class: `toggle-button ${extraClass}`, type: "button", title, "aria-label": title, "aria-pressed": "false" },
      label,
    );
    button.addEventListener("click", () => {
      button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
      commit();
      findInput.focus();
    });
    return button;
  }

  const pressed = (b: HTMLButtonElement) => b.getAttribute("aria-pressed") === "true";

  const scopeTitle = `Find in Selection (${alt}L)`;
  const scopeButton = h(
    "button",
    { class: "icon-button find-scope", type: "button", title: scopeTitle, "aria-label": scopeTitle, "aria-pressed": "false", onClick: toggleScope },
    icon("inSelection"),
  );

  /** The query described by the inputs and toggles. */
  function fromInputs(scoped: boolean): SearchQuery {
    return new SearchQuery({
      search: findInput.value,
      replace: replaceInput.value,
      caseSensitive: pressed(toggles.caseSensitive),
      wholeWord: pressed(toggles.wholeWord),
      regexp: pressed(toggles.regexp),
      test: scoped ? scopeTest : undefined,
    });
  }

  function commit(): void {
    const next = fromInputs(hasScope(view.state));
    if (!next.eq(query)) {
      query = next;
      view.dispatch({ effects: setSearchQuery.of(next) });
    }
    updateCount();
  }

  function toggleScope(): void {
    let ranges: { from: number; to: number }[] | null = null;
    if (!hasScope(view.state)) {
      ranges = view.state.selection.ranges.filter((r) => !r.empty).map((r) => ({ from: r.from, to: r.to }));
      if (ranges.length === 0) {
        count.textContent = "Select text first";
        count.classList.add("none");
        findInput.focus();
        return;
      }
    }
    query = fromInputs(ranges != null);
    view.dispatch({ effects: [setScope.of(ranges), setSearchQuery.of(query)] });
    updateCount();
    findInput.focus();
  }

  function syncFromQuery(): void {
    if (findInput.value !== query.search) findInput.value = query.search;
    if (replaceInput.value !== query.replace) replaceInput.value = query.replace;
    toggles.caseSensitive.setAttribute("aria-pressed", String(query.caseSensitive));
    toggles.wholeWord.setAttribute("aria-pressed", String(query.wholeWord));
    toggles.regexp.setAttribute("aria-pressed", String(query.regexp));
  }

  const updateCount = debounce(() => {
    const invalid = query.search !== "" && !query.valid;
    findInput.classList.toggle("invalid", invalid);
    if (!query.search || invalid) {
      count.textContent = invalid ? "Invalid pattern" : "";
      count.classList.toggle("none", invalid);
      return;
    }
    const selection = view.state.selection.main;
    let total = 0;
    let current = 0;
    for (const match of allMatches(view.state, query)) {
      total++;
      if (match.from === selection.from && match.to === selection.to) current = total;
      if (total >= COUNT_LIMIT) break;
    }
    const totalLabel = total >= COUNT_LIMIT ? `${COUNT_LIMIT}+` : String(total);
    const where = hasScope(view.state) ? " in selection" : "";
    count.textContent = total === 0 ? `No results${where}` : current ? `${current} of ${totalLabel}` : `${totalLabel} found${where}`;
    count.classList.toggle("none", total === 0);
  }, 60);

  const close = () => {
    closeFind(view);
    view.focus();
  };

  const replaceRow = h(
    "div",
    { class: "find-row find-replace-row" },
    replaceInput,
    iconButton("replace", "Replace (Enter)", () => replaceNext(view)),
    iconButton("replaceAll", `Replace All (${isMac ? "⌘" : "Ctrl+"}Enter)`, () => replaceAll(view)),
  );

  const expand = h(
    "button",
    {
      class: "icon-button find-expand",
      type: "button",
      title: "Toggle Replace",
      "aria-label": "Toggle Replace",
      onClick: () => setReplaceVisible(!showReplace),
    },
    icon("chevron"),
  );

  function setReplaceVisible(visible: boolean): void {
    showReplace = visible;
    dom.classList.toggle("with-replace", visible);
    expand.setAttribute("aria-expanded", String(visible));
  }

  const dom = h(
    "div",
    { class: "find-panel" },
    expand,
    h(
      "div",
      { class: "find-rows" },
      h(
        "div",
        { class: "find-row" },
        h("div", { class: "find-field" }, findInput, toggles.caseSensitive, toggles.wholeWord, toggles.regexp),
        count,
        iconButton("up", "Previous Match (Shift+Enter)", () => findPrevious(view)),
        iconButton("down", "Next Match (Enter)", () => findNext(view)),
        scopeButton,
        iconButton("selectAll", `Select All Matches (${alt}Enter)`, () => {
          selectMatches(view);
          close();
        }),
        iconButton("list", `List All Matches (${alt}A)`, () => listMatches(view)),
        iconButton("close", "Close (Escape)", close),
      ),
      replaceRow,
    ),
  );

  findInput.addEventListener("input", commit);
  replaceInput.addEventListener("input", commit);

  dom.addEventListener("keydown", (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.altKey) {
        selectMatches(view);
        close();
      } else if (e.target === replaceInput) {
        if (mod) replaceAll(view);
        else replaceNext(view);
      } else if (e.shiftKey) findPrevious(view);
      else findNext(view);
    } else if (e.altKey && !mod && /^Key[CWRLA]$/.test(e.code)) {
      e.preventDefault();
      if (e.code === "KeyL") toggleScope();
      else if (e.code === "KeyA") listMatches(view);
      else ({ KeyC: toggles.caseSensitive, KeyW: toggles.wholeWord, KeyR: toggles.regexp })[e.code as "KeyC" | "KeyW" | "KeyR"].click();
    }
  });

  syncFromQuery();
  setReplaceVisible(showReplace);
  scopeButton.setAttribute("aria-pressed", String(hasScope(view.state)));

  // The view is shared by all documents: once this bar is gone, it must not touch it again.
  let destroyed = false;
  const reconcileScope = () => {
    if (!destroyed && !!query.test !== hasScope(view.state)) commit();
  };

  return {
    dom,
    top: true,
    mount() {
      updateCount();
    },
    update(update: ViewUpdate) {
      let changed = false;
      for (const tr of update.transactions) {
        for (const effect of tr.effects) {
          if (effect.is(setSearchQuery) && !effect.value.eq(query)) {
            query = effect.value;
            changed = true;
          }
        }
      }
      if (changed) syncFromQuery();
      const scoped = hasScope(update.state);
      scopeButton.setAttribute("aria-pressed", String(scoped));
      // A query set from outside (Ctrl+F on a new selection) does not carry the scope filter.
      if (!!query.test !== scoped) queueMicrotask(reconcileScope);
      if (changed || update.docChanged || update.selectionSet) updateCount();
    },
    destroy() {
      destroyed = true;
      updateCount.cancel();
    },
  };
}

/** Opens the find bar (optionally with the replace row) and focuses it. */
export function openFind(view: EditorView, withReplace: boolean): void {
  showReplace = withReplace;
  openSearchPanel(view);
  const panel = view.dom.querySelector<HTMLElement>(".find-panel");
  if (!panel) return;
  panel.classList.toggle("with-replace", withReplace);
  panel.querySelector(".find-expand")?.setAttribute("aria-expanded", String(withReplace));
  const input = panel.querySelector<HTMLInputElement>("[main-field]");
  input?.focus();
  input?.select();
}
