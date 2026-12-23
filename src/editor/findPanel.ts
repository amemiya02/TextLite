// The find and replace bar, and the list of all matches.

import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, selectMatches, setSearchQuery } from "@codemirror/search";
import type { Text } from "@codemirror/state";
import type { Command, DecorationSet, EditorView, Panel, ViewUpdate } from "@codemirror/view";
import { debounce, isMac } from "../core/util";
import { toast } from "../ui/dialogs";
import { h, icon, iconButton, isPressed, toggleButton } from "../ui/dom";
import { pickLocation, type LocationItem } from "./locations";
import { COUNT_LIMIT, findMatches, hasScope, makeQuery, matchNumber, searchScope, setScope, type Matches } from "./matches";

const LIST_LIMIT = 2000;
const SNIPPET_LENGTH = 160;

interface Counted extends Matches {
  doc: Text;
  scope: DecorationSet | undefined;
}

let showReplace = false;

export const closeFind: Command = (view) => {
  if (hasScope(view.state)) {
    view.dispatch({ effects: [setScope.of(null), setSearchQuery.of(makeQuery(getSearchQuery(view.state), false))] });
  }
  return closeSearchPanel(view);
};

export function listMatches(view: EditorView): void {
  const { state } = view;
  const query = getSearchQuery(state);
  if (!query.search || !query.valid) return openFind(view, false);
  const { froms, tos, capped } = findMatches(state, query);
  if (froms.length === 0) {
    toast(`No matches for “${query.search}”.`);
    return;
  }
  const here = state.selection.main.from;
  const items: LocationItem[] = [];
  let initial = -1;
  const shownCount = Math.min(froms.length, LIST_LIMIT);
  for (let idx = 0; idx < shownCount; idx++) {
    const from = froms[idx];
    const to = tos[idx];
    if (initial < 0 && from >= here) initial = idx;
    const line = state.doc.lineAt(from);
    const col = from - line.from;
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
  const count = capped ? `${COUNT_LIMIT.toLocaleString()}+` : froms.length.toLocaleString();
  const shown = froms.length > items.length ? `First ${items.length.toLocaleString()} of ${count}` : count;
  pickLocation(view, {
    placeholder: `${shown} ${froms.length === 1 ? "match" : "matches"} for “${query.search}”. Type to filter.`,
    items,
    initial: Math.max(0, initial),
    maxItems: LIST_LIMIT,
  });
}

// ---- the bar ----------------------------------------------------------------------

/** A textarea, because a selection to search for may have several lines. It grows with them. */
const textField = (label: string, extra: Record<string, string>): HTMLTextAreaElement =>
  h("textarea", { class: "find-input", rows: 1, wrap: "off", placeholder: label, "aria-label": label, spellcheck: false, autocomplete: "off", ...extra });

export function createFindPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);
  let counted: Counted | null = null;
  const alt = isMac ? "⌥" : "Alt+";

  const findInput = textField("Find", { "main-field": "true" });
  const replaceInput = textField("Replace", { title: "Shift+Enter starts a new line" });
  const count = h("span", { class: "find-count", "aria-live": "polite" });

  const onToggle = () => {
    commit();
    findInput.focus();
  };
  const toggles = {
    caseSensitive: toggleButton("Aa", `Match Case (${alt}C)`, false, onToggle),
    wholeWord: toggleButton("ab", `Match Whole Word (${alt}W)`, false, onToggle, "word"),
    regexp: toggleButton(".*", `Use Regular Expression (${alt}R)`, false, onToggle),
  };

  const scopeButton = h(
    "button",
    { class: "icon-button", type: "button", title: `Find in Selection (${alt}L)`, "aria-label": `Find in Selection (${alt}L)`, "aria-pressed": "false", onClick: toggleScope },
    icon("inSelection"),
  );

  const fromInputs = (scoped: boolean) =>
    makeQuery(
      {
        search: findInput.value,
        replace: replaceInput.value,
        caseSensitive: isPressed(toggles.caseSensitive),
        wholeWord: isPressed(toggles.wholeWord),
        regexp: isPressed(toggles.regexp),
      },
      scoped,
    );

  function commit(): void {
    const next = fromInputs(hasScope(view.state));
    if (!next.eq(query)) {
      query = next;
      counted = null;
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
    counted = null;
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

  function renderCount(): void {
    const invalid = query.search !== "" && !query.valid;
    findInput.classList.toggle("invalid", invalid);
    if (!query.search || invalid) {
      count.textContent = invalid ? "Invalid pattern" : "";
      count.classList.toggle("none", invalid);
      counted = null;
      return;
    }
    const { state } = view;
    const scope = state.field(searchScope, false);
    if (counted?.doc !== state.doc || counted.scope !== scope) counted = { doc: state.doc, scope, ...findMatches(state, query) };
    const { from, to } = state.selection.main;
    const total = counted.froms.length;
    const current = matchNumber(counted, from, to);
    const totalLabel = counted.capped ? `${COUNT_LIMIT}+` : String(total);
    const where = hasScope(state) ? " in selection" : "";
    count.textContent = total === 0 ? `No results${where}` : current ? `${current} of ${totalLabel}` : `${totalLabel} found${where}`;
    count.classList.toggle("none", total === 0);
  }

  const updateCount = debounce(renderCount, 40);

  const close = () => {
    closeFind(view);
    view.focus();
  };

  const replaceRow = h(
    "div",
    { class: "find-row find-replace-row" },
    h("div", { class: "find-field" }, replaceInput),
    iconButton("replace", "Replace (Enter)", () => replaceNext(view)),
    iconButton("replaceAll", `Replace All (${isMac ? "⌘" : "Ctrl+"}Enter)`, () => replaceAll(view)),
  );

  const expand = iconButton("chevron", "Toggle Replace", () => setReplaceVisible(!showReplace), "find-expand");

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
      ),
      replaceRow,
    ),
    // Outside of the row, which wraps in a narrow pane.
    iconButton("close", "Close (Escape)", close),
  );

  findInput.addEventListener("input", commit);
  replaceInput.addEventListener("input", commit);
  dom.addEventListener("keydown", (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Enter" && e.shiftKey && e.target === replaceInput) {
      return;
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

  let destroyed = false;
  const reconcileScope = () => {
    if (!destroyed && !!query.test !== hasScope(view.state)) commit();
  };

  return {
    dom,
    top: true,
    mount() {
      renderCount();
    },
    update(update: ViewUpdate) {
      let changed = false;
      for (const tr of update.transactions) {
        for (const effect of tr.effects) {
          if (effect.is(setSearchQuery) && !effect.value.eq(query)) {
            query = effect.value;
            counted = null;
            changed = true;
          }
        }
      }
      if (changed) syncFromQuery();
      const scoped = hasScope(update.state);
      scopeButton.setAttribute("aria-pressed", String(scoped));
      if (!!query.test !== scoped) queueMicrotask(reconcileScope);
      // Stepping from match to match needs no counting.
      if (update.selectionSet && counted?.doc === update.state.doc && counted.scope === update.state.field(searchScope, false)) {
        renderCount();
      } else if (changed || update.docChanged || update.selectionSet) {
        updateCount();
      }
    },
    destroy() {
      destroyed = true;
      updateCount.cancel();
    },
  };
}

export function openFind(view: EditorView, withReplace: boolean): void {
  showReplace = withReplace;
  openSearchPanel(view);
  const panel = view.dom.querySelector<HTMLElement>(".find-panel");
  if (!panel) return;
  panel.classList.toggle("with-replace", withReplace);
  panel.querySelector(".find-expand")?.setAttribute("aria-expanded", String(withReplace));
  const input = panel.querySelector<HTMLTextAreaElement>("[main-field]");
  input?.focus();
  input?.select();
}
