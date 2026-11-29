<div align="center">

<img src="app-icon.svg" width="112" height="112" alt="TextLite logo">

# TextLite

**A light-weight, fast text and code editor for the desktop.**

A 3 MB installer, a window in well under a second, and the editing features you reach for every day.

[![Release](https://img.shields.io/github/v/release/amemiya02/TextLite?style=flat-square&color=5B5FEA&label=release)](https://github.com/amemiya02/TextLite/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/amemiya02/TextLite/total?style=flat-square&color=5B5FEA)](https://github.com/amemiya02/TextLite/releases)
[![Stars](https://img.shields.io/github/stars/amemiya02/TextLite?style=flat-square&color=FFB02E)](https://github.com/amemiya02/TextLite/stargazers)
[![Installers](https://img.shields.io/badge/installers-Windows%20x64-0078D4?style=flat-square)](#install)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-backend-B7410E?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-UI-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![CodeMirror](https://img.shields.io/badge/CodeMirror-6-D30707?style=flat-square)](https://codemirror.net)
[![License](https://img.shields.io/badge/license-MIT-5B5FEA?style=flat-square)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

[Install](#install) · [Features](#features) · [Shortcuts](#keyboard-shortcuts) · [Build from source](#build-from-source) · [Roadmap](#roadmap)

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
| Installer | 3.3 MB (setup `.exe`) · 4.6 MB (`.msi`) |
| Installed executable | about 13 MB |
| Cold start to a usable window | about 0.65 s |
| Opening a 60 MB, 800,000-line log | about 0.6 s |

<sub>Measured with v0.1.0 on one Windows 11 laptop. Your numbers will differ.</sub>

## Install

Download the latest installer from the
[**Releases page**](https://github.com/amemiya02/TextLite/releases/latest).

| Platform | Package | Status |
| --- | --- | --- |
| Windows 10 / 11 (x64) | `TextLite_x.y.z_x64-setup.exe` or `TextLite_x.y.z_x64_en-US.msi` | Built and tested |
| macOS | [build from source](#build-from-source) | Not tested yet |
| Linux | [build from source](#build-from-source) | Not tested yet |

Notes for Windows:

- The installers are not code-signed yet, so SmartScreen shows a warning the first time you run
  one. Choose **More info → Run anyway**.
- TextLite uses the WebView2 runtime. It is part of Windows 11; on Windows 10 the setup program
  downloads it if it is missing.

## Features

### Editing

- Syntax highlighting for 140+ languages. Grammars load on demand, so you only pay for what you open.
- Multiple cursors: `Ctrl+D`, `Ctrl+Shift+L`, `Ctrl+Alt+↑/↓`, and `Alt`+drag for column selection.
- Find and replace with regex, whole-word and case options, and a live match count.
- Code folding, bracket matching, auto-closing brackets, indent guides, and a minimap.
- Word completion, comment toggling, and line operations: move, duplicate, join, sort, remove
  duplicates, change case.
- Indentation is detected per file, and can be converted between tabs and spaces.

### Files

- Encoding detection for UTF-8, UTF-16, GBK, Shift JIS, Windows-125x and more. Reopen or save a
  file in another encoding from the status bar.
- Line endings (LF / CRLF) are preserved and can be switched from the status bar.
- Saves are atomic. A save that would lose characters in the target encoding is refused instead
  of corrupting the file.
- Files changed by another program reload automatically, or ask first if you have unsaved changes.
- Large files open in a reduced mode (no highlighting or minimap) and stay responsive.

### Workflow

- **Hot exit.** Quit at any time; unsaved buffers come back on the next launch.
- **Session restore** loads tabs lazily, so startup time does not grow with the number of tabs.
- **Go to File** (`Ctrl+P`) with fuzzy matching and `file:line` jumps.
- **Find in Files** and **Replace in Files**: multi-threaded, `.gitignore`-aware, streamed
  results, include and exclude globs.
- **Command palette** (`Ctrl+Shift+P`) for every action.
- Folder explorer with create, rename and delete (to the trash).
- Tabs with drag reordering, and reopen closed tab.
- Five colour themes (TextLite Dark and Light, Monokai, Nord, Solarized Light), plus an Auto mode
  that follows the system.
- Single instance: opening a file from the shell reuses the running window.
- Settings are a JSON file you edit in the editor (`Ctrl+,`).

<div align="center">
<img src="docs/screenshot-palette.png" width="720" alt="The command palette open over the editor">
</div>

## Keyboard shortcuts

The table shows the Windows and Linux bindings. On macOS, `Cmd` generally takes the place of
`Ctrl` (replace is `Cmd+Alt+F`); the macOS bindings have not been tested yet.

| Action | Shortcut |
| --- | --- |
| Command palette | `Ctrl+Shift+P` or `F1` |
| Go to file / line | `Ctrl+P` / `Ctrl+G` |
| New / open / open folder | `Ctrl+N` / `Ctrl+O` / `Ctrl+Shift+O` |
| Save / save as | `Ctrl+S` / `Ctrl+Shift+S` |
| Close tab / reopen closed tab | `Ctrl+W` / `Ctrl+Shift+T` |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Jump to tab 1–9 | `Alt+1` … `Alt+9` |
| Find / replace | `Ctrl+F` / `Ctrl+H` |
| Find in files | `Ctrl+Shift+F` |
| Add next occurrence / select all occurrences | `Ctrl+D` / `Ctrl+Shift+L` |
| Add cursor above / below | `Ctrl+Alt+↑` / `Ctrl+Alt+↓` |
| Toggle comment | `Ctrl+/` |
| Move line / duplicate line | `Alt+↑/↓` / `Ctrl+Shift+D` |
| Delete line / join lines | `Ctrl+Shift+K` / `Ctrl+J` |
| Toggle sidebar / word wrap | `Ctrl+B` / `Alt+Z` |
| Zoom | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| Settings | `Ctrl+,` |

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

### Tests

```sh
cd src-tauri && cargo test          # encoding and search unit tests
node scripts/smoke-native.mjs       # Windows: end-to-end test of the built app
```

The smoke test launches the real executable and drives it through file I/O, encodings, search,
replace, hot exit and session restore. It resets TextLite's saved session, so run it on a
development machine.

`npm run dev` serves the UI alone in a browser with an in-memory file system, which is handy for
working on the interface.

## Project layout

```
src/                 UI (TypeScript, no framework)
  core/              backend bridge, workspace (documents, session), settings, commands
  editor/            CodeMirror setup, find bar, language detection, text commands
  ui/                tabs, explorer, search view, palette, menus, dialogs, status bar
  styles/            app chrome and colour themes (CSS variables)
src-tauri/src/       Rust backend
  main.rs            file I/O, atomic writes, state store, single instance, launch arguments
  text.rs            encoding detection, decoding and encoding
  search.rs          file index, find in files, replace in files
```

## Roadmap

Not in v0.1.0:

- Split editors
- A plugin system
- Macro recording
- Language-server features (go to definition, diagnostics)
- Tested and packaged macOS and Linux builds; signed Windows installers

Known trade-off: TextLite runs on a system webview, so its memory use (a few hundred MB on
Windows) is higher than that of Notepad++ or Sublime Text.

## Contributing

Bug reports and pull requests are welcome. Please open an
[issue](https://github.com/amemiya02/TextLite/issues) first for anything larger than a small
fix, and run `npx tsc --noEmit` and `cargo test` before sending a change.

## Acknowledgements

TextLite stands on [Tauri](https://tauri.app), [CodeMirror](https://codemirror.net),
[encoding_rs](https://github.com/hsivonen/encoding_rs) and
[chardetng](https://github.com/hsivonen/chardetng) for encodings, and the
[ignore](https://github.com/BurntSushi/ripgrep/tree/master/crates/ignore) and
[regex](https://github.com/rust-lang/regex) crates for search.

## License

TextLite is released under the [MIT License](LICENSE).
