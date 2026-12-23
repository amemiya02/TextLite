// Find and replace in all files of the folder. Results arrive while the search runs.

import { backend, type SearchMatch, type SearchOptions } from "../core/backend";
import { runCommand } from "../core/commands";
import { basename, dirname } from "../core/paths";
import { debounce, errorMessage } from "../core/util";
import { confirmDialog, toast } from "../ui/dialogs";
import { h, icon, iconButton, isPressed, textInput, toggleButton } from "../ui/dom";
import { fileIcon } from "../ui/fileIcons";
import { workspace } from "../workspace/workspace";

const MAX_RESULTS = 5000;
const MATCHES_SHOWN_PER_FILE = 200;
const LEAD_CHARS = 18;

type Saved = Partial<SearchOptions> & { replace?: string; showReplace?: boolean; showFilters?: boolean };

export interface SearchView {
  el: HTMLElement;
  focus(query?: string): void;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const globs = (v: string) => v.split(",").map((g) => g.trim()).filter(Boolean);

export function createSearchView(): SearchView {
  let generation = 0;
  let searched = "";
  let pending: HTMLElement[] = [];
  let frame = 0;
  /** The results on screen are from the previous search. They stay until there is something to put in their place. */
  let outdated = false;
  let selected: HTMLElement | null = null;
  const hits = new WeakMap<HTMLElement, { path: string; match: SearchMatch }>();
  const hidden = new WeakMap<HTMLElement, { path: string; rest: SearchMatch[] }>();

  const queryInput = textInput("Search");
  const replaceInput = textInput("Replace");
  const includeInput = textInput("Only in, e.g. *.ts, src/**");
  const excludeInput = textInput("Not in, e.g. *.min.js, dist/**");
  const toggles = {
    caseSensitive: toggleButton("Aa", "Match Case", false, () => void run()),
    wholeWord: toggleButton("ab", "Match Whole Word", false, () => void run(), "word"),
    regex: toggleButton(".*", "Use Regular Expression", false, () => void run()),
  };
  const status = h("div", { class: "search-status", role: "status" });
  const results = h("div", { class: "search-results", role: "tree", tabIndex: 0, "aria-label": "Search results" });
  const field = (...children: HTMLElement[]) => h("div", { class: "find-field" }, ...children);
  const replaceRow = h("div", { class: "search-row", hidden: true }, field(replaceInput), iconButton("replaceAll", "Replace All in Files", replaceAll));
  const filterRows = h("div", { class: "search-filters", hidden: true }, field(includeInput), field(excludeInput));
  const replaceToggle = iconButton("replace", "Replace in Files", () => reveal(replaceRow, replaceToggle, !!replaceRow.hidden, replaceInput));
  const filterToggle = iconButton("filter", "Choose Which Files to Search", () => reveal(filterRows, filterToggle, !!filterRows.hidden, includeInput));
  const empty = h(
    "div",
    { class: "pane-empty" },
    h("p", null, "Open a folder to search in all its files."),
    h("button", { class: "button primary", type: "button", onClick: () => runCommand("file.openFolder") }, "Open Folder"),
  );
  const form = h(
    "div",
    { class: "search-form" },
    h("div", { class: "search-row" }, field(queryInput, toggles.caseSensitive, toggles.wholeWord, toggles.regex), replaceToggle, filterToggle),
    replaceRow,
    filterRows,
  );
  const el = h(
    "div",
    { class: "pane search" },
    form,
    status,
    results,
    empty,
  );

  const options = (): SearchOptions => ({
    query: queryInput.value,
    regex: isPressed(toggles.regex),
    caseSensitive: isPressed(toggles.caseSensitive),
    wholeWord: isPressed(toggles.wholeWord),
    // Fields that cannot be seen do not count.
    include: filterRows.hidden ? [] : globs(includeInput.value),
    exclude: filterRows.hidden ? [] : globs(excludeInput.value),
    maxResults: MAX_RESULTS,
  });

  function reveal(row: HTMLElement, toggle: HTMLButtonElement, show: boolean, focus?: HTMLInputElement): void {
    row.hidden = !show;
    toggle.setAttribute("aria-pressed", String(show));
    if (focus) (show ? focus : queryInput).focus();
    if (focus && row === filterRows && (includeInput.value || excludeInput.value)) void run();
    else if (focus) remember();
  }

  function remember(): void {
    const saved: Saved = {
      ...options(),
      include: globs(includeInput.value),
      exclude: globs(excludeInput.value),
      replace: replaceInput.value,
      showReplace: !replaceRow.hidden,
      showFilters: !filterRows.hidden,
    };
    workspace.uiState.search = saved;
    workspace.touchSession();
  }

  function restore(): void {
    const saved = (workspace.uiState.search ?? {}) as Saved;
    queryInput.value = saved.query ?? "";
    replaceInput.value = saved.replace ?? "";
    includeInput.value = (saved.include ?? []).join(", ");
    excludeInput.value = (saved.exclude ?? []).join(", ");
    for (const key of ["caseSensitive", "wholeWord", "regex"] as const) toggles[key].setAttribute("aria-pressed", String(!!saved[key]));
    reveal(replaceRow, replaceToggle, saved.showReplace ?? !!saved.replace);
    reveal(filterRows, filterToggle, saved.showFilters ?? !!(includeInput.value || excludeInput.value));
  }

  // ---- results ----------------------------------------------------------------

  function flush(): void {
    cancelAnimationFrame(frame);
    frame = 0;
    const fragment = document.createDocumentFragment();
    fragment.append(...pending);
    pending = [];
    if (outdated) {
      results.replaceChildren(fragment);
      results.scrollTop = 0;
      select(null);
    } else {
      results.append(fragment);
    }
    outdated = false;
  }

  function matchRow(path: string, match: SearchMatch): HTMLElement {
    const lead = match.start > LEAD_CHARS + 6 ? "…" + match.text.slice(match.start - LEAD_CHARS, match.start) : match.text.slice(0, match.start);
    const row = h(
      "div",
      { class: "search-match", role: "treeitem", "aria-level": "2", title: match.text.trim() },
      h("span", { class: "search-line" }, String(match.line)),
      h("span", { class: "search-preview" }, lead, h("mark", null, match.text.slice(match.start, match.end)), match.text.slice(match.end)),
    );
    hits.set(row, { path, match });
    return row;
  }

  function addFile(path: string, rel: string, matches: SearchMatch[]): void {
    const body = h("div", { class: "search-file-matches", role: "group" }, ...matches.slice(0, MATCHES_SHOWN_PER_FILE).map((m) => matchRow(path, m)));
    const rest = matches.slice(MATCHES_SHOWN_PER_FILE);
    if (rest.length) {
      const more = h("div", { class: "search-more", role: "treeitem", "aria-level": "2" }, `Show ${rest.length} more`);
      hidden.set(more, { path, rest });
      body.append(more);
    }
    const dir = dirname(rel);
    const header = h(
      "div",
      { class: "search-file", role: "treeitem", title: path, "aria-level": "1", "aria-expanded": "true" },
      h("span", { class: "tree-twist" }, icon("chevron", 14)),
      fileIcon(basename(rel)),
      h("span", { class: "search-file-name" }, basename(rel)),
      dir ? h("span", { class: "search-file-dir" }, dir) : null,
      h("span", { class: "badge" }, String(matches.length)),
    );
    pending.push(h("div", { class: "search-group open" }, header, body));
    if (!frame) frame = requestAnimationFrame(flush);
  }

  function select(row: HTMLElement | null): void {
    selected?.classList.remove("selected");
    selected?.removeAttribute("id");
    selected = row;
    if (!row) return void results.removeAttribute("aria-activedescendant");
    row.classList.add("selected");
    row.id = "search-selected";
    results.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  }

  function fold(header: HTMLElement, open: boolean): void {
    header.parentElement!.classList.toggle("open", open);
    header.setAttribute("aria-expanded", String(open));
  }

  function activate(row: HTMLElement, focusEditor: boolean): void {
    select(row);
    const hit = hits.get(row);
    const more = hidden.get(row);
    if (hit) {
      const { line, col, len } = hit.match;
      void workspace.openPath(hit.path, { line, col, len }).then(() => !focusEditor && results.focus());
    } else if (more) {
      const rows = more.rest.map((m) => matchRow(more.path, m));
      row.replaceWith(...rows);
      select(rows[0]);
    } else {
      fold(row, row.getAttribute("aria-expanded") !== "true");
    }
  }

  // One listener for up to 5,000 rows.
  const rowOf = (target: EventTarget | null) => (target as HTMLElement).closest<HTMLElement>("[role=treeitem]");
  results.addEventListener("click", (e) => {
    const row = rowOf(e.target);
    if (row) activate(row, true);
  });
  results.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const rows = [...results.querySelectorAll<HTMLElement>(".search-file, .search-group.open [role=treeitem]:not(.search-file)")];
    const index = selected ? rows.indexOf(selected) : -1;
    const isFile = selected?.classList.contains("search-file");
    if (e.key === "ArrowDown") select(rows[Math.min(rows.length - 1, index + 1)] ?? null);
    else if (e.key === "ArrowUp" && index <= 0) queryInput.focus();
    else if (e.key === "ArrowUp") select(rows[index - 1]);
    else if (e.key === "Home") select(rows[0] ?? null);
    else if (e.key === "End") select(rows[rows.length - 1] ?? null);
    else if (e.key === "ArrowRight" && selected && isFile) fold(selected, true);
    else if (e.key === "ArrowLeft" && selected) {
      if (isFile) fold(selected, false);
      else select(selected.closest(".search-group")!.querySelector<HTMLElement>(".search-file"));
    } else if (e.key === "Enter" && selected) activate(selected, true);
    // Looks at a place without leaving the list.
    else if (e.key === " " && selected) activate(selected, false);
    else if (e.key === "Escape") queryInput.focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // ---- searching ----------------------------------------------------------------

  function clear(): void {
    pending = [];
    outdated = true;
    flush();
    status.textContent = "";
  }

  async function run(): Promise<void> {
    runSoon.cancel();
    const { folder } = workspace;
    const opts = options();
    remember();
    const id = ++generation;
    const mine = () => id === generation;
    queryInput.classList.remove("invalid");
    searched = opts.query;
    if (!folder || !opts.query) {
      clear();
      void backend.cancelSearch();
      return;
    }
    // The results on screen stay until the first new ones, so nothing that is still due may clear them.
    cancelAnimationFrame(frame);
    frame = 0;
    pending = [];
    outdated = true;
    status.textContent = "Searching…";
    try {
      await backend.searchInFiles(folder, opts, (event) => {
        if (!mine()) return;
        if (event.type === "file") return addFile(event.path, event.rel, event.matches);
        if (event.cancelled) return;
        flush();
        status.textContent = event.matches
          ? `${plural(event.matches, "result")} in ${plural(event.files, "file")}` + (event.truncated ? `. These are the first ${MAX_RESULTS.toLocaleString()}; narrow the search to see others.` : "")
          : "No results." + (opts.include.length || opts.exclude.length ? " Only some files were searched: see the filters above." : "");
      });
    } catch (e) {
      if (!mine()) return;
      clear();
      status.textContent = errorMessage(e);
      queryInput.classList.add("invalid");
    }
  }

  async function replaceAll(): Promise<void> {
    const { folder } = workspace;
    const opts = options();
    if (!folder || !opts.query) return void queryInput.focus();
    const unsaved = workspace.docs.filter((d) => d.dirty && d.path).length;
    const answer = await confirmDialog({
      title: "Replace in files?",
      message: `Replace every match of “${opts.query}” with “${replaceInput.value}” in ${basename(folder)}?`,
      detail:
        "The files are changed on disk, and TextLite cannot undo that." +
        (unsaved ? ` The unsaved changes in ${plural(unsaved, "open file")} are not included.` : ""),
      buttons: [{ id: "cancel", label: "Cancel", primary: true }, { id: "replace", label: "Replace All", danger: true }],
    });
    if (answer !== "replace") return;
    status.textContent = "Replacing…";
    try {
      const { replacements, files, errors } = await backend.replaceInFiles(folder, { ...opts, maxResults: undefined }, replaceInput.value);
      const showErrors = () =>
        confirmDialog({ title: `${plural(errors.length, "file")} not changed`, message: "These files were left as they are:", detail: errors.join("\n"), buttons: [{ id: "ok", label: "OK", primary: true }] });
      toast(`Replaced ${plural(replacements, "match", "matches")} in ${plural(files, "file")}.${errors.length ? ` ${plural(errors.length, "file")} could not be changed.` : ""}`, {
        type: errors.length ? "warning" : "success",
        actions: errors.length ? [{ label: "Show Details", run: showErrors }] : undefined,
      });
    } catch (e) {
      toast(errorMessage(e), { type: "error" });
    }
    await workspace.checkDisk();
    await run();
  }

  const runSoon = debounce(() => void run(), 220);
  for (const input of [queryInput, includeInput, excludeInput]) input.addEventListener("input", runSoon);
  form.addEventListener("keydown", (e) => {
    if (e.key === "Escape") workspace.view.focus();
    else if (e.key === "Enter" && e.target === replaceInput) {
      if (e.ctrlKey || e.metaKey) void replaceAll();
    } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) void run();
    else if (e.key === "ArrowDown" && results.firstElementChild) {
      results.focus();
      if (!selected) select(results.querySelector<HTMLElement>(".search-match"));
    } else return;
    e.preventDefault();
  });

  const syncFolder = () => {
    el.classList.toggle("no-folder", !workspace.folder);
    generation++;
    searched = "";
    clear();
  };
  workspace.events.on("folder", syncFolder);
  workspace.events.on("restored", restore);
  restore();
  syncFolder();

  return {
    el,
    focus(query) {
      if (query) queryInput.value = query;
      queryInput.focus();
      queryInput.select();
      if (query && searched !== query) void run();
    },
  };
}
