<div align="center">

<img src="app-icon.svg" width="112" height="112" alt="TextLite logo">

# TextLite

**A light-weight, fast text and code editor for the desktop.**

A 4.5 MB installer, a window in under a second, and the editing features you reach for every day.

[![Release](https://img.shields.io/github/v/release/amemiya02/TextLite?style=flat-square&color=5B5FEA&label=release)](https://github.com/amemiya02/TextLite/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/amemiya02/TextLite/total?style=flat-square&color=5B5FEA)](https://github.com/amemiya02/TextLite/releases)
[![Stars](https://img.shields.io/github/stars/amemiya02/TextLite?style=flat-square&color=FFB02E)](https://github.com/amemiya02/TextLite/stargazers)
[![Installers](https://img.shields.io/badge/installers-Windows%20%7C%20macOS-0078D4?style=flat-square)](#install)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-backend-B7410E?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-UI-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![CodeMirror](https://img.shields.io/badge/CodeMirror-6-D30707?style=flat-square)](https://codemirror.net)
[![License](https://img.shields.io/badge/license-MIT-5B5FEA?style=flat-square)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

[Install](#install) · [Features](#features) · [Comparison](#how-it-compares) · [Shortcuts](#keyboard-shortcuts) · [Build from source](#build-from-source) · [Roadmap](#roadmap)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png">
  <img src="docs/screenshot-dark.png" width="880" alt="TextLite editing a Rust file, with the folder explorer and minimap visible">
</picture>

</div>

## Why TextLite

TextLite is a native desktop app: a Rust backend ([Tauri 2](https://tauri.app)) that uses the
operating system's own webview, with [CodeMirror 6](https://codemirror.net) as the editing
surface. No browser engine is bundled, so the download stays small, and everything heavy (file
I/O, encoding conversion, project-wide search) runs in Rust, off the UI thread.

| | |
| --- | --- |
| Installer | 4.5 MB (setup `.exe`) · 6.1 MB (`.msi`) |
| Installed executable | about 16 MB |
| Cold start to a usable window | 0.6–0.8 s |
| Opening a 60 MB, 800,000-line log | about 0.7 s |

<sub>Measured with v0.1.1 on one Windows 11 laptop. Your numbers will differ.</sub>

## Install

Download the latest installer from the
[**Releases page**](https://github.com/amemiya02/TextLite/releases/latest).

| Platform | Package | Status |
| --- | --- | --- |
| Windows 10 / 11 (x64) | `TextLite_x.y.z_x64-setup.exe` or `TextLite_x.y.z_x64_en-US.msi` | Built and tested |
| macOS (Apple Silicon and Intel) | `TextLite_x.y.z_universal.dmg` | Built on GitHub's macOS runners; only checked to start there |
| Linux | [build from source](#build-from-source) | Not tested yet |

Notes for Windows:

- The installers are not code-signed yet, so SmartScreen shows a warning the first time you run
  one. Choose **More info → Run anyway**.
- TextLite uses the WebView2 runtime. It is part of Windows 11; on Windows 10 the setup program
  downloads it if it is missing.

Notes for macOS:

- Open the `.dmg` and drag TextLite to Applications.
- The app is not notarized by Apple, so macOS blocks the first launch. Open **System Settings →
  Privacy & Security** and choose **Open Anyway**, or run
  `xattr -dr com.apple.quarantine /Applications/TextLite.app` once.
- In-app updates are Windows-only for now. On macOS, get new versions from the Releases page.

## Features

### Editing

- Syntax highlighting for 140+ languages. Grammars load on demand, so you only pay for what you open.
- Multiple cursors: `Ctrl+D`, `Ctrl+Shift+L`, `Ctrl+Alt+↑/↓`, and `Alt`+drag for column selection.
- Find and replace with regex, whole-word and case options, and a live match count. Limit a
  search or a replace to the selected text, or list every match in the file and jump to one.
- **Split editor.** Work in two files side by side or one above the other, or see two places of
  the same file at once; both sides share its text and undo history.
- **Macros.** Record what you type and do (`Ctrl+Shift+R`), then replay it once, a number of times,
  or until the end of the file. One undo takes the whole run back.
- Bookmarks: mark lines, cycle through them, and find them still there after a restart.
- Code folding, bracket matching, auto-closing brackets, indent guides, and a minimap.
- Format or minify JSON without changing how its numbers and strings are written.
- Word completion, comment toggling, and line operations: move, duplicate, join, sort, remove
  duplicates, change case.
- Indentation is detected per file, and can be converted between tabs and spaces.
- **EditorConfig.** `.editorconfig` files set indentation, trailing whitespace and the final
  newline; new files also take their encoding and line endings from them. Existing files are never
  converted. Turn it off with `"editorConfig": false`.

### Files

- Encoding detection for UTF-8, UTF-16, GBK, Shift JIS, Windows-125x and more. Reopen or save a
  file in another encoding from the status bar.
- Line endings (LF, CRLF, CR) are preserved and can be switched from the status bar, which also
  says so if a file mixes them.
- Saves are atomic, and on Windows keep the attributes, permissions and alternate streams of the
  file. A save that would lose characters in the target encoding is refused instead of corrupting
  the file.
- Files changed by another program reload automatically, or ask first if you have unsaved changes.
  Only the part that changed is replaced, and with the cursor at the end the view follows a
  growing log.
- Large files open in a reduced mode (no highlighting) and stay responsive.

### Workflow

- **Hot exit.** Quit at any time; unsaved text comes back on the next launch, even if the session
  file was lost.
- **Session restore** loads tabs lazily, so startup time does not grow with the number of tabs.
- **Go to File** (`Ctrl+P`) with fuzzy matching and `file:line` jumps.
- **Go to Symbol** (`Ctrl+R`, or `@` in the palette): functions, classes, headings and sections
  of the current file, for about 60 languages, with a live preview as you move through the list.
- **Back and Forward** (`Alt+←/→`, or the side buttons of the mouse) return to the places you
  came from, across files.
- **Markdown preview** (`Ctrl+Shift+V`) beside the editor: updates as you type, scrolls along, and
  shows tables, task lists, highlighted code and local pictures. It runs no scripts and loads
  nothing from the network. Double-click a paragraph to jump to its source.
- **Find in Files** and **Replace in Files**: multi-threaded, `.gitignore`-aware, streamed
  results, include and exclude globs.
- **Command palette** (`Ctrl+Shift+P`) for every action.
- Folder explorer with create, rename and delete (to the trash). The sidebar collapses to a slim
  icon rail with one click or `Ctrl+B`.
- File-type icons in the explorer, tabs, Go to File and search results, for about 790 file
  extensions and 920 well-known file names.
- Tabs with drag reordering, and reopen closed tab.
- Fourteen colour themes: TextLite Dark and Light, Monokai, Nord, Dracula, One Dark, Tokyo Night,
  Catppuccin Mocha and Latte, Gruvbox Dark, GitHub Dark and Light, Solarized Light and Rosé Pine
  Dawn, plus an Auto mode that follows the system.
- Built-in updates: TextLite checks for a new version at startup, then downloads it, verifies its
  signature and installs it when you say so. Turn the check off with `"checkForUpdates": false`.
- Single instance: opening a file from the shell reuses the running window.
- Settings (`Ctrl+,`) in a searchable dialog that applies changes at once, or as a JSON file with
  **Preferences: Edit Settings as JSON**.
- Everything works from the keyboard, including the menus (`Alt` or `F10`), the tabs and the search
  results.
- Custom shortcuts: **Preferences: Keyboard Shortcuts** records a new key combination for any
  command, or edit `"keybindings"` in the settings file.

<div align="center">
<img src="docs/screenshot-palette.png" width="720" alt="The command palette open over the editor">
</div>

## How it compares

TextLite is not trying to replace an IDE, and it is younger than every editor below.

| | TextLite | Sublime Text | Notepad++ | VS Code |
| --- | --- | --- | --- | --- |
| Price | Free | US$99 personal licence | Free | Free |
| Licence | MIT | Proprietary | GPL | MIT source; Microsoft licence for the official build |
| Platforms | Windows, macOS (Linux from source) | Windows, macOS, Linux | Windows only | Windows, macOS, Linux |
| Windows x64 installer | 4.5 MB | about 22 MB | about 7 MB | about 289 MB |
| Command palette | Yes | Yes | No | Yes |
| Built on | Rust + the system webview | Native, closed source | C++ / Win32 / Scintilla | Electron |

<sub>Installer sizes measured on 2026-11-29: Sublime Text build 4215, Notepad++ 8.9.9.1, VS Code
1.148.0 (system installer).</sub>

## Keyboard shortcuts

The table shows the Windows and Linux bindings. On macOS, `Cmd` generally takes the place of
`Ctrl` (replace is `Cmd+Alt+F`); the macOS bindings have not been tested yet.

| Action | Shortcut |
| --- | --- |
| Command palette | `Ctrl+Shift+P` or `F1` |
| Go to file / symbol / line | `Ctrl+P` / `Ctrl+R` / `Ctrl+G` |
| New / open / open folder | `Ctrl+N` / `Ctrl+O` / `Ctrl+Shift+O` |
| Save / save as | `Ctrl+S` / `Ctrl+Shift+S` |
| Close tab / reopen closed tab | `Ctrl+W` / `Ctrl+Shift+T` |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Split editor / focus other pane | `Ctrl+\` / `F6` |
| Back / forward | `Alt+←` / `Alt+→` |
| Markdown preview | `Ctrl+Shift+V` |
| Record or stop a macro / play it | `Ctrl+Shift+R` / `Ctrl+Shift+M` |
| Jump to tab 1–9 | `Alt+1` … `Alt+9` |
| Find / replace | `Ctrl+F` / `Ctrl+H` |
| Find in selection / list all matches (in the find bar) | `Alt+L` / `Alt+A` |
| Find in files | `Ctrl+Shift+F` |
| Toggle bookmark / next / previous | `Ctrl+F2` / `F2` / `Shift+F2` |
| Add next occurrence / select all occurrences | `Ctrl+D` / `Ctrl+Shift+L` |
| Add cursor above / below | `Ctrl+Alt+↑` / `Ctrl+Alt+↓` |
| Toggle comment | `Ctrl+/` |
| Move line / duplicate line | `Alt+↑/↓` / `Ctrl+Shift+D` |
| Delete line / join lines | `Ctrl+Shift+K` / `Ctrl+J` |
| Toggle sidebar / word wrap | `Ctrl+B` / `Alt+Z` |
| Zoom | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| Menu bar | `Alt` or `F10` |
| Settings | `Ctrl+,` |

These are the defaults. To change one, run **Preferences: Keyboard Shortcuts** from the command
palette, or add it to the settings file:

```json
"keybindings": {
  "edit.duplicateLine": "Ctrl+D",
  "selection.nextOccurrence": ""
}
```

An empty string removes a shortcut. The editor's built-in keys (undo, move line, and so on)
keep working next to a shortcut you add for the same command.

## Build from source

Requirements: [Rust](https://rustup.rs), [Node.js](https://nodejs.org) 20.19+, and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for your platform
(WebView2 on Windows, WebKitGTK on Linux; nothing extra on macOS).

```sh
git clone https://github.com/amemiya02/TextLite.git
cd TextLite
npm install
npm run app:dev      # run the desktop app with hot reload
npm run app:build    # optimised build + installers in src-tauri/target/release/bundle
```

`npx tauri build --no-bundle` produces just the executable (`src-tauri/target/release/textlite`).

`npm run app:release` also produces the signed packages the built-in updater installs. It needs
the private signing key in `TAURI_SIGNING_PRIVATE_KEY`, which is not in this repository. If you
publish your own builds, generate a key with `npx tauri signer generate` and replace `pubkey`
and `endpoints` in `src-tauri/tauri.conf.json`. `node scripts/make-latest-json.mjs` then writes the
`latest.json` manifest that is uploaded with each release.

The macOS disk image is built by the **macOS build** workflow in `.github/workflows/macos.yml`.

### Tests

```sh
npm test                            # editor, workspace and interface tests
cd src-tauri && cargo test          # encoding, search and file unit tests
node scripts/smoke-native.mjs       # Windows: end-to-end test of the built app
node scripts/bench-ui.mjs           # timings of the built interface (after npm run build)
```

The smoke test launches the real executable and drives it through file I/O, encodings, search,
replace, split editing, macros, the Markdown preview, hot exit and session restore. It resets the
saved session of the app it tests. To leave an installed TextLite alone, build with another
identifier (`npx tauri build --no-bundle --config <file>`, where the file holds
`{"identifier": "dev.textlite.editor.test"}`) and set `TEXTLITE_APP_ID` to the same value.

`npm run dev` serves the UI alone in a browser with an in-memory file system, which is handy for
working on the interface.

`npm run icons` rebuilds `src/ui/fileIcons.data.ts`; the list of icons to include is at the top of
`scripts/gen-file-icons.mjs`.

## Project layout

```
src/                 UI (TypeScript, no framework)
  core/              backend bridge, commands, settings, state files, paths, fuzzy matching,
                     languages, EditorConfig, back/forward history
  ui/                building blocks: elements, menus, dialogs, pickers, virtual list, file icons
  editor/            CodeMirror setup, find bar, minimap, bookmarks, symbols, macros, Markdown
                     renderer, text commands
  workspace/         open documents, panes, session, backups, project files
  views/             the window: menu bar, tabs, explorer, search, editor area, palette, settings,
                     status bar
  app/               every command, the menus, the updater
  styles/            tokens and components (app.css), colour themes (themes.css)
src-tauri/src/       Rust backend
  main.rs            file I/O, atomic writes, state store, single instance, launch arguments
  text.rs            encoding detection, decoding and encoding
  search.rs          file index, find in files, replace in files
```

The folders of `src/` are layers, from the bottom up: a module imports only from its own layer and
the ones before it. `tests/architecture.test.ts` checks this, and `tests/styles.test.ts` checks
the contrast of every theme.

## Roadmap

Not there yet:

- A plugin system
- Language-server features (go to definition, diagnostics)
- Packaged Linux builds; in-app updates on macOS; code-signed and notarized installers

Known trade-off: TextLite runs on a system webview, so its memory use (a few hundred MB on
Windows) is higher than that of Notepad++ or Sublime Text.

## Contributing

Bug reports and pull requests are welcome. Please open an
[issue](https://github.com/amemiya02/TextLite/issues) first for anything larger than a small
fix, and run `npx tsc --noEmit`, `npm test`, `cargo clippy` and `cargo test` before sending a change.

## Acknowledgements

TextLite stands on [Tauri](https://tauri.app), [CodeMirror](https://codemirror.net),
[encoding_rs](https://github.com/hsivonen/encoding_rs) and
[chardetng](https://github.com/hsivonen/chardetng) for encodings, and the
[ignore](https://github.com/BurntSushi/ripgrep/tree/master/crates/ignore) and
[regex](https://github.com/rust-lang/regex) crates for search. The file-type icons come from
[Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

TextLite is released under the [MIT License](LICENSE).
