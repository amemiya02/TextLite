# Changelog

All notable changes to TextLite are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [0.2.1] - 2026-11-29

### Added

- **File-type icons** in the explorer, tabs, Go to File, Open Recent, search results and the
  welcome screen, for about 790 file extensions and 920 well-known file names. The icons are from
  Material Icon Theme, whose licence is shown from **Help > About TextLite > Third-Party
  Notices**. **View > File Icons** or the `fileIcons` setting hides them.

## [0.2.0] - 2026-11-29

### Added

- **Go to Symbol** (`Ctrl+R`, or `@` in the palette): the functions, classes, headings and
  sections of the current file, for about 60 languages. The editor previews each symbol as you
  move through the list.
- **Bookmarks**: toggle with `Ctrl+F2`, jump with `F2` / `Shift+F2`, list or clear them from the
  Go menu. They follow the text as you edit and are restored with the session.
- **Find in selection** (`Alt+L` in the find bar): searching and replacing stay inside the text
  that was selected.
- **List all matches** (`Alt+A` in the find bar): every match in the file in one list, with a
  preview of each.
- **Custom keyboard shortcuts**: **Preferences: Keyboard Shortcuts** records a new key combination
  for any command, and the `keybindings` setting holds the result.

### Fixed

- Browser shortcuts such as reload no longer get through while a dialog is open.

## [0.1.2] - 2026-11-29

### Added

- macOS: a universal disk image for Apple Silicon and Intel, built on GitHub Actions.
- The sidebar collapses to a slim icon rail: click the open view's icon or the new toggle
  button, or press `Ctrl+B`. Click an icon on the rail to open that view again. Opening a folder
  expands a collapsed sidebar.

### Changed

- **Help > Check for Updates** on macOS and Linux now points to the releases page; in-app
  updates are Windows-only for now.
- README: the comparison with other editors is now just the fact table.

## [0.1.1] - 2026-11-29

### Added

- Built-in updates: TextLite checks for a new version at startup and from
  **Help > Check for Updates**, then downloads it, verifies its signature and installs it.
  The automatic check can be turned off with the `checkForUpdates` setting.
- Nine colour themes: Dracula, One Dark, Tokyo Night, Catppuccin Mocha, Catppuccin Latte,
  Gruvbox Dark, GitHub Dark, GitHub Light and Rosé Pine Dawn.

### Fixed

- The executable, and so the desktop and Start menu shortcuts, showed the old placeholder icon
  instead of the TextLite logo.

### Changed

- Encoding detection now uses chardetng 1.0.

## [0.1.0] - 2026-11-29

First public release.

### Added

- Editor built on CodeMirror 6: syntax highlighting for 140+ languages (loaded on demand),
  multiple cursors, column selection, code folding, bracket matching, indent guides, minimap,
  word completion.
- Find and replace with regex, whole-word and case options.
- Find in Files and Replace in Files: multi-threaded, `.gitignore`-aware, streamed results,
  include / exclude globs.
- Encoding detection and conversion (UTF-8, UTF-16, GBK, Shift JIS, Windows-125x and more);
  line endings preserved and switchable.
- Atomic saves, and detection of files changed on disk by other programs.
- Hot exit and lazy session restore.
- Tabs, folder explorer, Go to File, command palette, five colour themes.
- Reduced mode for large files.
- Single-instance behaviour and file associations for common text formats.
- Windows x64 installers (NSIS setup program and MSI).

[0.2.1]: https://github.com/amemiya02/TextLite/releases/tag/v0.2.1
[0.2.0]: https://github.com/amemiya02/TextLite/releases/tag/v0.2.0
[0.1.2]: https://github.com/amemiya02/TextLite/releases/tag/v0.1.2
[0.1.1]: https://github.com/amemiya02/TextLite/releases/tag/v0.1.1
[0.1.0]: https://github.com/amemiya02/TextLite/releases/tag/v0.1.0
