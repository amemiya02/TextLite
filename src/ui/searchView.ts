// Find in Files: streams results from the backend as they are found.

import { backend, type SearchMatch, type SearchOptions } from "../core/backend";
import { runCommand } from "../core/commands";
import { basename, debounce, dirname, errorMessage, h, icon } from "../core/util";
import { workspace } from "../core/workspace";
import { confirmDialog, toast } from "./dialogs";
import { fileIcon } from "./fileIcons";

const MAX_RESULTS = 5000;
const MATCHES_SHOWN_PER_FILE = 200;
const LEAD_CHARS = 18;

export interface SearchView {
  el: HTMLElement;
  /** Focuses the search box, optionally seeding it. */
  focus(query?: string): void;
}

export function createSearchView(): SearchView {
  const saved = (workspace.uiState.search ?? {}) as Partial<SearchOptions> & { replace?: string };
  let generation = 0;
  let lastRun: SearchOptions | null = null;

  const queryInput = textInput("Search", saved.query ?? "");
  const replaceInput = textInput("Replace", saved.replace ?? "");
  const includeInput = textInput("Files to include, e.g. *.ts, src/**", (saved.include ?? []).join(", "));
  const excludeInput = textInput("Files to exclude, e.g. *.min.js, dist/**", (saved.exclude ?? []).join(", "));
  const toggles = {
    caseSensitive: toggle("Aa", "Match Case", !!saved.caseSensitive),
    wholeWord: toggle("ab", "Match Whole Word", !!saved.wholeWord, "word"),
    regex: toggle(".*", "Use Regular Expression", !!saved.regex),
  };
  const status = h("div", { class: "search-status", "aria-live": "polite" });
  const results = h("div", { class: "search-results" });
  const replaceButton = h(
    "button",
    { class: "icon-button", type: "button", title: "Replace All in Files", "aria-label": "Replace All in Files", onClick: replaceAll },
    icon("replaceAll"),
  );
  const empty = h(
    "div",
    { class: "pane-empty" },
    h("p", null, "Open a folder to search across its files."),
    h("button", { class: "button primary", type: "button", onClick: () => runCommand("file.openFolder") }, "Open Folder"),
  );
  const form = h(
    "div",
    { class: "search-form" },
    h("div", { class: "find-field" }, queryInput, toggles.caseSensitive, toggles.wholeWord, toggles.regex),
    h("div", { class: "search-replace" }, h("div", { class: "find-field" }, replaceInput), replaceButton),
    h("div", { class: "find-field" }, includeInput),
    h("div", { class: "find-field" }, excludeInput),
  );
  const el = h(
    "div",
    { class: "pane search" },
    h("div", { class: "pane-header" }, h("span", { class: "pane-title" }, "Search")),
    form,
    status,
    results,
    empty,
  );

  function textInput(placeholder: string, value: string): HTMLInputElement {
    return h("input", {
      class: "find-input",
      type: "text",
      placeholder,
      value,
      spellcheck: false,
      autocomplete: "off",
      "aria-label": placeholder,
    });
  }

  function toggle(label: string, title: string, on: boolean, extraClass = ""): HTMLButtonElement {
    const button = h(
      "button",
      { class: `toggle-button ${extraClass}`, type: "button", title, "aria-label": title, "aria-pressed": String(on) },
      label,
    );
    button.addEventListener("click", () => {
      button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
      run();
    });
    return button;
  }

  const pressed = (b: HTMLButtonElement) => b.getAttribute("aria-pressed") === "true";
  const globs = (value: string) =>
    value
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean);

  function options(): SearchOptions {
    return {
      query: queryInput.value,
      regex: pressed(toggles.regex),
      caseSensitive: pressed(toggles.caseSensitive),
      wholeWord: pressed(toggles.wholeWord),
      include: globs(includeInput.value),
      exclude: globs(excludeInput.value),
      maxResults: MAX_RESULTS,
    };
  }

  function matchRow(path: string, match: SearchMatch): HTMLElement {
    // The sidebar is narrow: drop most of a long lead-in so the match stays visible.
    const lead =
      match.start > LEAD_CHARS + 6 ? "…" + match.text.slice(match.start - LEAD_CHARS, match.start) : match.text.slice(0, match.start);
    const row = h(
      "div",
      { class: "search-match", role: "button", tabIndex: -1, title: match.text.trim() },
      h("span", { class: "search-line" }, String(match.line)),
      h(
        "span",
        { class: "search-preview" },
        lead,
        h("mark", null, match.text.slice(match.start, match.end)),
        match.text.slice(match.end),
      ),
    );
    row.addEventListener("click", () => {
      results.querySelector(".search-match.selected")?.classList.remove("selected");
      row.classList.add("selected");
      void workspace.openPath(path, { line: match.line, col: match.col, len: match.len });
    });
    return row;
  }

  function addFile(path: string, rel: string, matches: SearchMatch[]): void {
    const body = h("div", { class: "search-file-matches" });
    const shown = matches.slice(0, MATCHES_SHOWN_PER_FILE);
    body.append(...shown.map((m) => matchRow(path, m)));
    if (matches.length > shown.length) {
      const more = h("button", { class: "search-more", type: "button" }, `Show ${matches.length - shown.length} more`);
      more.addEventListener("click", () => {
        more.replaceWith(...matches.slice(MATCHES_SHOWN_PER_FILE).map((m) => matchRow(path, m)));
      });
      body.append(more);
    }
    const dir = dirname(rel);
    const header = h(
      "button",
      { class: "search-file", type: "button", title: path, "aria-expanded": "true" },
      h("span", { class: "tree-twist" }, icon("chevron", 14)),
      fileIcon(basename(rel)),
      h("span", { class: "search-file-name" }, basename(rel)),
      dir ? h("span", { class: "search-file-dir" }, dir) : null,
      h("span", { class: "badge" }, String(matches.length)),
    );
    const group = h("div", { class: "search-group open" }, header, body);
    header.addEventListener("click", () => {
      const open = group.classList.toggle("open");
      header.setAttribute("aria-expanded", String(open));
    });
    results.append(group);
  }

  async function run(): Promise<void> {
    const folder = workspace.folder;
    const opts = options();
    workspace.uiState.search = { ...opts, replace: replaceInput.value };
    workspace.touchSession();
    const id = ++generation;
    results.replaceChildren();
    queryInput.classList.remove("invalid");
    if (!folder) return;
    if (!opts.query) {
      status.textContent = "";
      lastRun = null;
      void backend.cancelSearch();
      return;
    }
    status.textContent = "Searching…";
    lastRun = opts;
    try {
      await backend.searchInFiles(folder, opts, (event) => {
        if (id !== generation) return;
        if (event.type === "file") {
          addFile(event.path, event.rel, event.matches);
        } else if (!event.cancelled) {
          if (event.matches === 0) {
            status.textContent = "No results found.";
          } else {
            const results = `${event.matches.toLocaleString()} result${event.matches === 1 ? "" : "s"}`;
            const files = `${event.files.toLocaleString()} file${event.files === 1 ? "" : "s"}`;
            status.textContent =
              `${results} in ${files} · ${event.elapsedMs} ms` +
              (event.truncated ? ` · showing the first ${MAX_RESULTS.toLocaleString()}; narrow your search` : "");
          }
        }
      });
    } catch (e) {
      if (id !== generation) return;
      status.textContent = errorMessage(e);
      queryInput.classList.add("invalid");
    }
  }

  async function replaceAll(): Promise<void> {
    const folder = workspace.folder;
    const opts = options();
    if (!folder || !opts.query) return;
    const unsaved = workspace.docs.filter((d) => d.dirty && d.path).length;
    const answer = await confirmDialog({
      title: "Replace in files?",
      message: `Replace every match of “${opts.query}” with “${replaceInput.value}” in ${basename(folder)}?`,
      detail:
        "Files are rewritten on disk and this cannot be undone from TextLite." +
        (unsaved ? ` ${unsaved} open file${unsaved === 1 ? " has" : "s have"} unsaved changes that will not be included.` : ""),
      buttons: [
        { id: "cancel", label: "Cancel", primary: true },
        { id: "replace", label: "Replace All", danger: true },
      ],
    });
    if (answer !== "replace") return;
    status.textContent = "Replacing…";
    try {
      const summary = await backend.replaceInFiles(folder, { ...opts, maxResults: undefined }, replaceInput.value);
      toast(
        `Replaced ${summary.replacements.toLocaleString()} occurrence${summary.replacements === 1 ? "" : "s"} in ${summary.files.toLocaleString()} file${summary.files === 1 ? "" : "s"}.` +
          (summary.errors.length ? ` ${summary.errors.length} file(s) could not be changed: ${summary.errors[0]}` : ""),
        { type: summary.errors.length ? "warning" : "success" },
      );
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
    }
    await workspace.checkDisk();
    await run();
  }

  const runSoon = debounce(() => void run(), 250);
  queryInput.addEventListener("input", runSoon);
  for (const input of [queryInput, includeInput, excludeInput]) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runSoon.cancel();
        void run();
      }
    });
  }
  replaceInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void replaceAll();
  });
  form.addEventListener("keydown", (e) => {
    if (e.key === "Escape") workspace.view.focus();
  });

  const syncFolder = () => {
    el.classList.toggle("no-folder", !workspace.folder);
    generation++;
    results.replaceChildren();
    status.textContent = "";
  };
  workspace.events.on("folder", syncFolder);
  syncFolder();

  // Bring back the previous session's search options (results are not re-run).
  workspace.events.on("restored", () => {
    const state = (workspace.uiState.search ?? {}) as Partial<SearchOptions> & { replace?: string };
    queryInput.value = state.query ?? "";
    replaceInput.value = state.replace ?? "";
    includeInput.value = (state.include ?? []).join(", ");
    excludeInput.value = (state.exclude ?? []).join(", ");
    toggles.caseSensitive.setAttribute("aria-pressed", String(!!state.caseSensitive));
    toggles.wholeWord.setAttribute("aria-pressed", String(!!state.wholeWord));
    toggles.regex.setAttribute("aria-pressed", String(!!state.regex));
  });

  return {
    el,
    focus(query) {
      if (query) queryInput.value = query;
      queryInput.focus();
      queryInput.select();
      if (query && (!lastRun || lastRun.query !== query)) void run();
    },
  };
}
