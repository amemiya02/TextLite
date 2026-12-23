# Changelog

All notable changes to TextLite are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [0.4.1] - 2026-12-23

### Added

- **Settings dialog** (`Ctrl+,`): every setting with a short explanation, searchable, applied at
  once, and resettable one by one. The file is still there: **Preferences: Edit Settings as JSON**.
- The menu bar works from the keyboard (`Alt` or `F10`), also while it is hidden. So do the tabs and
  the results of Find in Files.
- Tabs with the same name show the folders that tell them apart, and a button lists all tabs when
  they do not fit.
- The status bar warns about files with mixed line endings. Files with CR-only line endings keep
  them.
- New files can be created with their folders: `docs/notes.md`.

### Changed

- Seven menus instead of eight, and no command in two places. The rest is in the command palette.
- A long macro shows its progress and can be cancelled, instead of blocking the window and giving
  up after ten seconds.
- Find in Files keeps the last results on screen until the new ones are there. Its file filters are
  folded away, and count only while they are visible.
- Closing several unsaved files asks once, not once per file.
- The text of the interface, and comments in code, now have a contrast of at least 4.5:1 in every
  theme. The other syntax colours are as the themes define them.
- Find takes a selection of several lines as it is, and the fields of the find bar can hold line
  breaks (`Shift+Enter` in the replace field). In exchange, `\n` and `\t` in a plain search or
  replacement mean what they say, so `C:\new` can be found. In regular expressions they still stand
  for a line break and a tab.
- **Reset All Settings** asks first and keeps your keyboard shortcuts.
- Much faster: typing in large files, folders with thousands of files, and changing settings with
  many tabs open. Large files have a minimap too.

### Fixed

- Unsaved text is recovered when the session file is damaged or does not mention it.
- Text typed without a pause is backed up as well.
- A settings file with a mistake in it is no longer overwritten with the defaults.
- Saving, or closing with **Save**, while an automatic save was running did nothing.
- **Save All** skipped files that had never been saved.
- After a restart, saving restored text asks before it overwrites what another program has written to
  the file in the meantime.
- Saving asks before it overwrites a file that did not exist when it was opened, if another program
  has created it since.
- Backups, settings and the list of open files are left alone, instead of being replaced, if they
  cannot be read at the start because another program is using them.
- Deleting a folder in the explorer keeps open a tab whose file was already gone.
- Saving kept neither the hidden attribute nor special permissions and alternate streams (Windows).
- **Replace in Files** silently skipped files it could not read, or not completely; it now lists them.
- `Enter`, `Escape` and the arrow keys no longer act on a search field or a list while an input
  method is open.
- **Whole word** never found words that begin or end with a symbol, such as `$name`.
- The match count of the find bar could differ from what **Find Next** visits.
- Deleting a file in the explorer closes its tab, unless it has unsaved changes.
- Go to File stayed empty after switching folders quickly.

## [0.4.0] - 2026-12-22

### Added

- **Split editor**: **View > Split Side by Side** (`Ctrl+\`) and **Split Top and Bottom** show two
  files, or two places of one file with shared text and undo. `F6` moves between the panes, a tab's
  context menu has **Show in Other Pane**, and the layout comes back after a restart.
- **Macros** (**Tools** menu): record typing, keys and commands with `Ctrl+Shift+R`, replay with
  `Ctrl+Shift+M`, a number of times or until the end of the file. One undo reverts a whole run, and
  the last macro is kept between sessions.
- **Markdown preview** (`Ctrl+Shift+V`) that updates as you type and scrolls with the editor, with
  GitHub-style tables, task lists, highlighted code, local pictures and links between files. It
  runs no scripts and loads nothing from the network.
- **Back and Forward** (`Alt+←` / `Alt+→`, mouse side buttons) through the places you visited.
- **EditorConfig support**: indentation, trailing whitespace and final newline for every file;
  encoding and line endings for new files. `"editorConfig": false` turns it off.
- **Format JSON** and **Minify JSON**, which keep numbers and strings exactly as written.

### Changed

- A file changed by another program is updated in place: only the differing part is replaced, so
  the cursor, folds and bookmarks elsewhere stay put. With the cursor at the end, the view follows
  a growing log.

### Fixed

- Copy, Cut and Paste in the menus treat whole lines and several cursors like the shortcuts do.

## [0.3.1] - 2026-12-13

### Changed

- **Redesigned app icon (Split-Caret TL)**:
  - Replaced the rounded pill-stroke gradient icon with a crisp flat geometric `TL` monogram featuring a 45° negative-space light slice between the `T` stem and the angled amber caret (`#4F56E5` continuous-curvature squircle tile, `#FFFFFF` `T`, `#FFB42E` caret).
  - Eliminated gradients, radial highlight glow, fake drop shadow, and the anti-aliased edge bleed from overlapping rectangles so the mark reads cleanly in monochrome and at 16 px.
  - Added a dedicated small-size optimized browser favicon in `public/icon.svg` and regenerated all Windows, macOS, and Store icon assets under `src-tauri/icons/`.

## [0.3.0] - 2026-12-12

### Added

- **Optimal Smith-Waterman fuzzy alignment** for Go to File, Command Palette and pickers: prefers
  consecutive word-boundary runs over scattered matches while staying sub-3 ms on 100k paths via
  bitmask prefiltering, bounded Top-K heap and prefix narrowing.
- **Automated property-based test suite** (`npm test` with Vitest + `fast-check`, plus expanded
  Rust property tests in `cargo test`) covering historical regressions, encodings, bookmarks,
  find/replace, symbol parsing, keybindings and workspace persistence.

### Changed

- **Performance overhaul across editor and native backend**:
  - Large-file find count updates on cursor movement cached with binary search (>100x faster
    scanning and instant cursor tracking); bookmark mapping over multi-range edits reduced from
    `O(B×C)` to `O(B+C)`; symbol outline cached per document with binary-search lookup.
  - Native Windows folder listing (`read_dir`) avoids redundant per-entry `metadata` syscalls
    (~69x faster); file search and Replace in Files use `memchr`/`memmem` SIMD scanning, parallel
    directory traversal and single-handle `File::open` metadata checks.
  - File-type icon SVGs (~123 kB) are now lazy-loaded in a separate async chunk, cutting the
    initial main JavaScript bundle by ~18%.
- **Refined UI/UX craft and 60fps interaction polish**:
  - Sculpted active tabs with top accent indicator, unified `<kbd>` shortcut keycaps, tabular
    numeric counters, subtle elevation surfaces and `color-mix()` derived theme tokens across all
    14 themes.
  - Native top-layer `<dialog>` modals with `closedby="any"` light-dismiss and `@starting-style`
    transitions, CSS layout/paint containment, `content-visibility: auto` on search result groups,
    delegated list/menu event handling and instant switching between open menubar dropdowns.

### Fixed

- Path prefix helpers (`relativeTo`, folder renames and explorer expansion state) and fuzzy
  highlights now handle trailing slashes and length-changing Unicode case-folding (such as
  Turkish `İ`) without corrupting paths or misaligning highlights.
- Find in selection no longer double-counts matches when multiple selections sit on the same line.
- Markdown symbol extraction handles horizontal rules (`---`) without swallowing subsequent
  headings and respects CommonMark code-fence lengths (4+ backticks enclosing 3-backtick blocks).
- Shortcut parsing now accepts `Ctrl++` and rejects out-of-range function keys (`F0`, `F99`);
  settings sanitization strips prototype-pollution keys and never shares mutable defaults.
- Length-changing Unicode case transforms (`İ`, `ß`) keep cursor positions valid; async save no
  longer drops crash-recovery backups if edits occurred mid-save; pristine untitled tabs with
  bookmarks are no longer overwritten on file open.
- Native Rust backend fixes: regex search operates on UTF-8 strings (never splitting multi-byte
  characters), parallel search strictly enforces `max_results`, `detect_eol` handles `\r\n` across
  the 256 KB sample boundary, UTF-8 encoding rejects invalid byte sequences, binary sniffing
  distinguishes UTF-8 BOM + NUL and numeric UTF-16 payloads, and state file keys reject Windows
  reserved device names (`CON`, `NUL`, `COM1`, etc.).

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

[0.4.1]: https://github.com/amemiya02/TextLite/releases/tag/v0.4.1
[0.4.0]: https://github.com/amemiya02/TextLite/releases/tag/v0.4.0
[0.3.1]: https://github.com/amemiya02/TextLite/releases/tag/v0.3.1
[0.3.0]: https://github.com/amemiya02/TextLite/releases/tag/v0.3.0
[0.2.1]: https://github.com/amemiya02/TextLite/releases/tag/v0.2.1
[0.2.0]: https://github.com/amemiya02/TextLite/releases/tag/v0.2.0
[0.1.2]: https://github.com/amemiya02/TextLite/releases/tag/v0.1.2
[0.1.1]: https://github.com/amemiya02/TextLite/releases/tag/v0.1.1
[0.1.0]: https://github.com/amemiya02/TextLite/releases/tag/v0.1.0
