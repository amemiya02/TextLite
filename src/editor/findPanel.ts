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
import type { EditorView, Panel, ViewUpdate } from "@codemirror/view";
import { debounce, h, icon, isMac } from "../core/util";

const COUNT_LIMIT = 9999;

/** Whether the replace row is visible; shared by all documents. */
let showReplace = false;

function iconButton(name: string, title: string, onClick: () => void): HTMLButtonElement {
  return h("button", { class: "icon-button", type: "button", title, "aria-label": title, onClick }, icon(name));
}

export function createFindPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);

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
    caseSensitive: toggle("Aa", `Match Case (${isMac ? "⌥C" : "Alt+C"})`),
    wholeWord: toggle("ab", `Match Whole Word (${isMac ? "⌥W" : "Alt+W"})`, "word"),
    regexp: toggle(".*", `Use Regular Expression (${isMac ? "⌥R" : "Alt+R"})`),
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

  function commit(): void {
    const next = new SearchQuery({
      search: findInput.value,
      replace: replaceInput.value,
      caseSensitive: pressed(toggles.caseSensitive),
      wholeWord: pressed(toggles.wholeWord),
      regexp: pressed(toggles.regexp),
    });
    if (!next.eq(query)) {
      query = next;
      view.dispatch({ effects: setSearchQuery.of(next) });
    }
    updateCount();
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
    const cursor = query.getCursor(view.state);
    let total = 0;
    let current = 0;
    for (let r = cursor.next(); !r.done; r = cursor.next()) {
      total++;
      if (r.value.from === selection.from && r.value.to === selection.to) current = total;
      if (total >= COUNT_LIMIT) break;
    }
    const totalLabel = total >= COUNT_LIMIT ? `${COUNT_LIMIT}+` : String(total);
    count.textContent = total === 0 ? "No results" : current ? `${current} of ${totalLabel}` : `${totalLabel} found`;
    count.classList.toggle("none", total === 0);
  }, 60);

  const close = () => {
    closeSearchPanel(view);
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
        iconButton("selectAll", `Select All Matches (${isMac ? "⌥" : "Alt+"}Enter)`, () => {
          selectMatches(view);
          close();
        }),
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
    } else if (e.altKey && !mod && /^Key[CWR]$/.test(e.code)) {
      e.preventDefault();
      ({ KeyC: toggles.caseSensitive, KeyW: toggles.wholeWord, KeyR: toggles.regexp })[
        e.code as "KeyC" | "KeyW" | "KeyR"
      ].click();
    }
  });

  syncFromQuery();
  setReplaceVisible(showReplace);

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
      if (changed || update.docChanged || update.selectionSet) updateCount();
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
