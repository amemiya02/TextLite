import "./styles/themes.css";
import "./styles/app.css";

import { menuDefinitions, registerAppCommands } from "./app/commands";
import { backend, initBackend } from "./core/backend";
import { handleGlobalKeydown, runCommand, setKeyOverrides } from "./core/commands";
import { settings, type SettingKey } from "./core/settings";
import { basename } from "./core/paths";
import { errorMessage } from "./core/util";
import { workspace } from "./workspace/workspace";
import { applyTheme, onSystemThemeChange } from "./core/themes";
import { checkForUpdates } from "./app/updater";
import { modalOpen, toast } from "./ui/dialogs";
import { loadFileIcons } from "./ui/fileIcons";
import { createLayout, type Layout } from "./views/layout";
import { menuOpen } from "./ui/menu";

const INDENT_KEYS: SettingKey[] = ["tabSize", "insertSpaces", "detectIndentation"];
/** What the editors have to be set up again for. Everything else is a matter of CSS, or read when it is needed. */
const EDITOR_KEYS = new Set<SettingKey>([
  ...INDENT_KEYS, "theme", "fontFamily", "fontSize", "lineHeight", "fontLigatures", "wordWrap", "lineNumbers", "minimap", "indentGuides",
  "renderWhitespace", "highlightActiveLine", "scrollPastEnd", "autoCloseBrackets", "autocomplete",
]);

function applySettings(changed?: SettingKey[]): void {
  const s = settings.value;
  const root = document.documentElement;
  root.style.setProperty("--ed-font", s.fontFamily);
  root.style.setProperty("--ed-font-size", `${s.fontSize}px`);
  root.style.setProperty("--ed-line-height", String(s.lineHeight));
  root.style.setProperty("--ed-ligatures", s.fontLigatures ? "normal" : "none");
  root.style.setProperty("--sidebar-width", `${s.sidebarWidth}px`);
  const app = document.getElementById("app")!;
  app.classList.toggle("hide-sidebar", !s.showSidebar);
  app.classList.toggle("hide-statusbar", !s.showStatusBar);
  app.classList.toggle("hide-menubar", !s.showMenuBar);
  // On the root element: pickers live outside #app.
  root.classList.toggle("no-file-icons", !s.fileIcons);
  if (!changed || changed.includes("theme")) applyTheme(s.theme);
  if (!changed || changed.some((key) => EDITOR_KEYS.has(key))) workspace.reconfigureAll(!!changed?.some((key) => INDENT_KEYS.includes(key)));
  workspace.syncSettingsDoc();
}

function updateTitle(): void {
  const doc = workspace.active;
  const parts: string[] = [];
  if (doc) parts.push(`${doc.dirty ? "● " : ""}${doc.name}`);
  if (workspace.folder) parts.push(basename(workspace.folder));
  parts.push("TextLite");
  backend.setTitle(parts.join(" — "));
}

async function start(): Promise<void> {
  await initBackend();
  const problem = await settings.load();
  applyTheme(settings.get("theme"));

  // Commands are registered first so the UI can look them up while it builds.
  let layout: Layout;
  registerAppCommands(() => layout);
  // The user's shortcuts go in before anything shows a shortcut, and again
  // whenever they change. A bad entry is reported, never fatal.
  const applyKeybindings = (report: boolean) => {
    const problems = setKeyOverrides(settings.get("keybindings"));
    if (problems.length === 0) return;
    console.warn("keybindings:", problems);
    if (report) {
      const more = problems.length > 2 ? ` (and ${problems.length - 2} more)` : "";
      toast(`Some keyboard shortcuts in the settings were ignored: ${problems.slice(0, 2).join("; ")}${more}.`, { type: "warning" });
    }
  };
  applyKeybindings(false);
  settings.onChange((changed) => {
    if (changed.includes("keybindings")) applyKeybindings(true);
    if (changed.includes("editorConfig")) void workspace.refreshEditorConfig();
  });

  layout = createLayout(document.getElementById("app")!, menuDefinitions);
  void loadFileIcons();
  applySettings();
  settings.onChange(applySettings);
  onSystemThemeChange(() => {
    if (settings.get("theme") === "auto") applySettings();
  });

  // Capture phase, so application shortcuts win over the editor's own bindings.
  window.addEventListener(
    "keydown",
    (e) => {
      if (!menuOpen()) handleGlobalKeydown(e, modalOpen());
    },
    true,
  );
  // The native context menu only makes sense in plain text fields.
  window.addEventListener("contextmenu", (e) => {
    if (!(e.target as HTMLElement).closest?.("input, textarea")) e.preventDefault();
  });

  // The side buttons of a mouse go back and forward, as in a browser.
  window.addEventListener("mouseup", (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (!modalOpen()) void runCommand(e.button === 3 ? "go.back" : "go.forward");
  });

  workspace.events.on("active", updateTitle);
  workspace.events.on("doc", updateTitle);
  workspace.events.on("folder", updateTitle);

  await workspace.restoreSession();
  updateTitle();
  if (problem) {
    const { damaged } = problem;
    toast(
      damaged == null
        ? "The settings file could not be read, so TextLite started with the default settings. Changes to them are not kept until the next start."
        : "The settings file is damaged, so TextLite started with the default settings.",
      { type: "warning", timeout: 0, actions: damaged == null ? [] : [{ label: "Show the Damaged File", run: () => workspace.newFile(damaged) }] },
    );
  }

  // Handle for the developer console and the automated smoke test.
  Object.assign(window, { textlite: { workspace, settings, backend, runCommand, ready: true } });

  // Files from the command line, "Open with", a second launch, or drag and drop.
  // The listener goes in first: taking the pending paths tells the backend to
  // start emitting, and nothing must be emitted to nobody.
  await backend.onOpenPaths((paths) => void workspace.openPaths(paths));
  const pending = await backend.takePendingPaths();
  if (pending.length) await workspace.openPaths(pending);
  backend.onFileDrop((paths) => void workspace.openPaths(paths));
  backend.onCloseRequested(() => workspace.prepareClose());

  // Notice changes made by other programs.
  let lastTreeRefresh = 0;
  window.addEventListener("focus", () => {
    void workspace.checkDisk();
    if (Date.now() - lastTreeRefresh > 1500) {
      lastTreeRefresh = Date.now();
      void layout.explorer.refresh();
    }
  });
  window.addEventListener("blur", () => workspace.autoSaveOnBlur());
  setInterval(() => {
    if (document.hasFocus()) void workspace.checkDisk();
  }, 3000);

  // Look for a new version once the app has settled. Development builds skip it.
  if (backend.native && settings.get("checkForUpdates")) {
    setTimeout(() => {
      void backend.appInfo().then((info) => {
        if (!info.debug) void checkForUpdates(false);
      });
    }, 5000);
  }
}

start().catch((e) => {
  console.error(e);
  toast(`TextLite failed to start: ${errorMessage(e)}`, { type: "error", timeout: 0 });
});
