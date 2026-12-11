// Find in Files: streams results using rAF-batched fragments and event delegation.

import { backend, type SearchMatch, type SearchOptions } from "../core/backend";
import { runCommand } from "../core/commands";
import { basename, debounce, dirname, errorMessage, h, icon, iconButton, isPressed, textInput, toggleButton } from "../core/util";
import { workspace } from "../core/workspace";
import { confirmDialog, toast } from "./dialogs";
import { fileIcon } from "./fileIcons";

const MAX_RESULTS = 5000;
const MATCHES_SHOWN_PER_FILE = 200;
const LEAD_CHARS = 18;

export interface SearchView {
  el: HTMLElement;
  focus(query?: string): void;
}

export function createSearchView(): SearchView {
  const saved = (workspace.uiState.search ?? {}) as Partial<SearchOptions> & { replace?: string };
  let generation = 0;
  let lastRun: SearchOptions | null = null;
  let pendingNodes: HTMLElement[] = [];
  let flushRaf = 0;
  const hitData = new WeakMap<HTMLElement, { path: string; match: SearchMatch }>();
  const overflowData = new WeakMap<HTMLElement, { path: string; rest: SearchMatch[] }>();

  const queryInput = textInput("Search", saved.query ?? "");
  const replaceInput = textInput("Replace", saved.replace ?? "");
  const includeInput = textInput("Files to include, e.g. *.ts, src/**", (saved.include ?? []).join(", "));
  const excludeInput = textInput("Files to exclude, e.g. *.min.js, dist/**", (saved.exclude ?? []).join(", "));
  const toggles = {
    caseSensitive: toggleButton("Aa", "Match Case", !!saved.caseSensitive, () => void run()),
    wholeWord: toggleButton("ab", "Match Whole Word", !!saved.wholeWord, () => void run(), "word"),
    regex: toggleButton(".*", "Use Regular Expression", !!saved.regex, () => void run()),
  };
  const status = h("div", { class: "search-status", "aria-live": "polite" });
  const results = h("div", { class: "search-results" });
  const replaceButton = iconButton("replaceAll", "Replace All in Files", replaceAll);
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
  const el = h("div", { class: "pane search" }, h("div", { class: "pane-header" }, h("span", { class: "pane-title" }, "Search")), form, status, results, empty);

  const globs = (v: string) => v.split(",").map((g) => g.trim()).filter(Boolean);
  const options = (): SearchOptions => ({
    query: queryInput.value,
    regex: isPressed(toggles.regex),
    caseSensitive: isPressed(toggles.caseSensitive),
    wholeWord: isPressed(toggles.wholeWord),
    include: globs(includeInput.value),
    exclude: globs(excludeInput.value),
    maxResults: MAX_RESULTS,
  });

  function flushPending(): void {
    flushRaf = 0;
    if (!pendingNodes.length) return;
    const frag = document.createDocumentFragment();
    for (const node of pendingNodes) frag.append(node);
    pendingNodes = [];
    results.append(frag);
  }

  function matchRow(path: string, match: SearchMatch): HTMLElement {
    const lead =
      match.start > LEAD_CHARS + 6 ? "…" + match.text.slice(match.start - LEAD_CHARS, match.start) : match.text.slice(0, match.start);
    const row = h(
      "div",
      { class: "search-match", role: "button", tabIndex: -1, title: match.text.trim() },
      h("span", { class: "search-line" }, String(match.line)),
      h("span", { class: "search-preview" }, lead, h("mark", null, match.text.slice(match.start, match.end)), match.text.slice(match.end)),
    );
    hitData.set(row, { path, match });
    return row;
  }

  function addFile(path: string, rel: string, matches: SearchMatch[]): void {
    const body = h("div", { class: "search-file-matches" });
    const shown = matches.slice(0, MATCHES_SHOWN_PER_FILE);
    body.append(...shown.map((m) => matchRow(path, m)));
    if (matches.length > shown.length) {
      const more = h("button", { class: "search-more", type: "button" }, `Show ${matches.length - shown.length} more`);
      overflowData.set(more, { path, rest: matches.slice(MATCHES_SHOWN_PER_FILE) });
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
    pendingNodes.push(h("div", { class: "search-group open" }, header, body));
    if (!flushRaf) flushRaf = requestAnimationFrame(flushPending);
  }

  // Event delegation: 1 click listener for up to 5,000 results.
  results.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>(".search-match");
    if (row) {
      const hit = hitData.get(row);
      if (hit) {
        results.querySelector(".search-match.selected")?.classList.remove("selected");
        row.classList.add("selected");
        void workspace.openPath(hit.path, { line: hit.match.line, col: hit.match.col, len: hit.match.len });
      }
      return;
    }
    const header = target.closest<HTMLElement>(".search-file");
    if (header) {
      const group = header.parentElement!;
      header.setAttribute("aria-expanded", String(group.classList.toggle("open")));
      return;
    }
    const more = target.closest<HTMLElement>(".search-more");
    if (more) {
      const extra = overflowData.get(more);
      if (extra) more.replaceWith(...extra.rest.map((m) => matchRow(extra.path, m)));
    }
  });

  function clearResults(): void {
    if (flushRaf) cancelAnimationFrame(flushRaf);
    flushRaf = 0;
    pendingNodes = [];
    results.replaceChildren();
  }

  async function run(): Promise<void> {
    const folder = workspace.folder;
    const opts = options();
    workspace.uiState.search = { ...opts, replace: replaceInput.value };
    workspace.touchSession();
    const id = ++generation;
    clearResults();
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
          flushPending();
          status.textContent =
            event.matches === 0
              ? "No results found."
              : `${event.matches.toLocaleString()} result${event.matches === 1 ? "" : "s"} in ${event.files.toLocaleString()} file${event.files === 1 ? "" : "s"} · ${event.elapsedMs} ms` +
                (event.truncated ? ` · showing the first ${MAX_RESULTS.toLocaleString()}; narrow your search` : "");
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
      buttons: [{ id: "cancel", label: "Cancel", primary: true }, { id: "replace", label: "Replace All", danger: true }],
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

  const runSoon = debounce(() => void run(), 220);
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
    clearResults();
    status.textContent = "";
  };
  workspace.events.on("folder", syncFolder);
  syncFolder();

  workspace.events.on("restored", () => {
    const st = (workspace.uiState.search ?? {}) as Partial<SearchOptions> & { replace?: string };
    queryInput.value = st.query ?? "";
    replaceInput.value = st.replace ?? "";
    includeInput.value = (st.include ?? []).join(", ");
    excludeInput.value = (st.exclude ?? []).join(", ");
    toggles.caseSensitive.setAttribute("aria-pressed", String(!!st.caseSensitive));
    toggles.wholeWord.setAttribute("aria-pressed", String(!!st.wholeWord));
    toggles.regex.setAttribute("aria-pressed", String(!!st.regex));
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
