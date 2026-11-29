//! Project file listing, find-in-files and replace-in-files.
//! Walks respect .gitignore and run on all cores; results stream to the UI.

use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    time::Instant,
};

use ignore::{overrides::OverrideBuilder, WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, State};

use crate::{atomic_write, text, AppState};

const SKIP_NAMES: &[&str] = &[".git", ".hg", ".svn", "node_modules", ".DS_Store"];
const MAX_SEARCH_FILE: u64 = 64 * 1024 * 1024;
const MAX_MATCHES_PER_FILE: usize = 2000;
const DEFAULT_MAX_RESULTS: usize = 10_000;
const PREVIEW_BYTES: usize = 240;
const PREVIEW_LEAD: usize = 48;

fn walker(root: &str, include: &[String], exclude: &[String]) -> Result<WalkBuilder, String> {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .require_git(false)
        .git_global(false)
        .filter_entry(|e| !SKIP_NAMES.iter().any(|s| e.file_name() == *s));
    let globs: Vec<String> = include
        .iter()
        .map(|g| g.trim().to_string())
        .chain(exclude.iter().map(|g| format!("!{}", g.trim())))
        .filter(|g| !g.is_empty() && g != "!")
        .collect();
    if !globs.is_empty() {
        let mut overrides = OverrideBuilder::new(root);
        for glob in &globs {
            overrides
                .add(glob)
                .map_err(|e| format!("Invalid file pattern \"{glob}\": {e}"))?;
        }
        builder.overrides(overrides.build().map_err(|e| e.to_string())?);
    }
    Ok(builder)
}

fn relative(path: &Path, root: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileList {
    files: Vec<String>,
    truncated: bool,
}

/// Lists project files (relative, forward-slashed) for quick-open.
#[tauri::command(async)]
pub fn list_files(root: String, limit: Option<usize>) -> Result<FileList, String> {
    let limit = limit.unwrap_or(100_000);
    let root_path = Path::new(&root);
    let mut files = Vec::new();
    let mut truncated = false;
    for entry in walker(&root, &[], &[])?.build().flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if files.len() >= limit {
            truncated = true;
            break;
        }
        files.push(relative(entry.path(), root_path));
    }
    Ok(FileList { files, truncated })
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    query: String,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    whole_word: bool,
    #[serde(default)]
    include: Vec<String>,
    #[serde(default)]
    exclude: Vec<String>,
    max_results: Option<usize>,
}

impl SearchOptions {
    fn pattern(&self) -> String {
        let core = if self.regex {
            self.query.clone()
        } else {
            regex::escape(&self.query)
        };
        if self.whole_word {
            format!(r"\b(?:{core})\b")
        } else {
            core
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    /// 1-based line number.
    line: u32,
    /// Column and length of the match in UTF-16 units (what the editor uses).
    col: u32,
    len: u32,
    /// A window of the line around the match, and the match's range within it.
    text: String,
    start: u32,
    end: u32,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SearchEvent {
    #[serde(rename_all = "camelCase")]
    File {
        path: String,
        rel: String,
        matches: Vec<Match>,
    },
    #[serde(rename_all = "camelCase")]
    Done {
        files: usize,
        matches: usize,
        truncated: bool,
        cancelled: bool,
        elapsed_ms: u64,
    },
}

/// Length in UTF-16 code units of (assumed valid) UTF-8 bytes.
fn utf16_len(bytes: &[u8]) -> u32 {
    bytes
        .iter()
        .map(|&b| ((b & 0xC0) != 0x80) as u32 + (b >= 0xF0) as u32)
        .sum()
}

fn is_continuation(b: u8) -> bool {
    (b & 0xC0) == 0x80
}

/// Finds matches in already-decoded UTF-8 text. Cost is linear in the text
/// size even for a single enormous line with many matches. The flag is true
/// when the budget ran out before the end of the text.
fn find_matches(hay: &[u8], re: &regex::bytes::Regex, budget: usize) -> (Vec<Match>, bool) {
    let mut out = Vec::new();
    let mut line_no: u32 = 1;
    let mut line_start = 0usize;
    let mut line_end: Option<usize> = None;
    let mut scanned = 0usize;
    // Incremental UTF-16 column counter for the current line.
    let (mut col_pos, mut col) = (0usize, 0u32);

    for m in re.find_iter(hay) {
        if m.start() == m.end() {
            continue;
        }
        if out.len() >= budget {
            return (out, true);
        }
        let gap = &hay[scanned..m.start()];
        if let Some(last_nl) = gap.iter().rposition(|&b| b == b'\n') {
            line_no += gap.iter().filter(|&&b| b == b'\n').count() as u32;
            line_start = scanned + last_nl + 1;
            line_end = None;
            col_pos = line_start;
            col = 0;
        }
        scanned = m.start();

        let end_of_line = *line_end.get_or_insert_with(|| {
            let mut end = hay[m.start()..]
                .iter()
                .position(|&b| b == b'\n')
                .map_or(hay.len(), |i| m.start() + i);
            if end > line_start && hay[end - 1] == b'\r' {
                end -= 1;
            }
            end
        });
        // A match that runs past the line (multi-line regex) is shown and
        // selected up to the end of its first line.
        let m_start = m.start().min(end_of_line);
        let m_end = m.end().min(end_of_line).max(m_start);

        col += utf16_len(&hay[col_pos..m_start]);
        col_pos = m_start;

        // Preview window: skip leading indentation on short lines, otherwise
        // centre a slice of the line on the match.
        let mut from = line_start;
        if end_of_line - line_start > PREVIEW_BYTES {
            from = m_start.saturating_sub(PREVIEW_LEAD).max(line_start);
            while from < m_start && is_continuation(hay[from]) {
                from += 1;
            }
        } else {
            while from < m_start && (hay[from] == b' ' || hay[from] == b'\t') {
                from += 1;
            }
        }
        let mut to = end_of_line.min(from + PREVIEW_BYTES);
        while to > from && to < hay.len() && is_continuation(hay[to]) {
            to -= 1;
        }
        let shown_end = m_end.min(to).max(m_start.min(to));
        let start = utf16_len(&hay[from..m_start.min(to)]);

        out.push(Match {
            line: line_no,
            col,
            len: utf16_len(&hay[m_start..m_end]),
            text: String::from_utf8_lossy(&hay[from..to]).into_owned(),
            start,
            end: start + utf16_len(&hay[m_start.min(to)..shown_end]),
        });
    }
    (out, false)
}

/// Reads a file as searchable UTF-8, transcoding legacy encodings.
/// Returns None for binary, oversized or unreadable files.
fn read_text(path: &Path) -> Option<Vec<u8>> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() == 0 || meta.len() > MAX_SEARCH_FILE {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let has_nul = bytes[..bytes.len().min(8192)].contains(&0);
    if !has_nul && std::str::from_utf8(&bytes).is_ok() {
        return Some(bytes);
    }
    // Legacy encodings and UTF-16 go through full detection.
    let decoded = text::decode(bytes, None).ok()?;
    (!decoded.binary).then(|| decoded.text.into_bytes())
}

fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes)
}

#[tauri::command]
pub async fn search_in_files(
    state: State<'_, AppState>,
    root: String,
    options: SearchOptions,
    on_event: Channel<SearchEvent>,
) -> Result<(), String> {
    if options.query.is_empty() {
        return Err("Enter something to search for.".into());
    }
    let re = regex::bytes::RegexBuilder::new(&options.pattern())
        .case_insensitive(!options.case_sensitive)
        .multi_line(true)
        // `.` and `$` stop before \r\n, so a replacement never eats a carriage return.
        .crlf(true)
        .build()
        .map_err(|e| format!("Invalid search pattern: {e}"))?;
    let builder = walker(&root, &options.include, &options.exclude)?;
    let generation = state.search_generation.clone();
    let my_generation = generation.fetch_add(1, Ordering::SeqCst) + 1;
    let max_results = options.max_results.unwrap_or(DEFAULT_MAX_RESULTS);

    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let root_path = Path::new(&root).to_path_buf();
        let total = Arc::new(AtomicUsize::new(0));
        let files = Arc::new(AtomicUsize::new(0));
        let truncated = Arc::new(AtomicBool::new(false));
        let cancelled = || generation.load(Ordering::SeqCst) != my_generation;

        builder.build_parallel().run(|| {
            let (re, on_event, root_path) = (re.clone(), on_event.clone(), root_path.clone());
            let (total, files, truncated) = (total.clone(), files.clone(), truncated.clone());
            let generation = generation.clone();
            Box::new(move |entry| {
                if generation.load(Ordering::SeqCst) != my_generation {
                    return WalkState::Quit;
                }
                let used = total.load(Ordering::Relaxed);
                if used >= max_results {
                    truncated.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }
                let Ok(entry) = entry else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|t| t.is_file()) {
                    return WalkState::Continue;
                }
                let Some(bytes) = read_text(entry.path()) else {
                    return WalkState::Continue;
                };
                let budget = (max_results - used).min(MAX_MATCHES_PER_FILE);
                let (matches, cut_short) = find_matches(strip_bom(&bytes), &re, budget);
                if cut_short {
                    truncated.store(true, Ordering::Relaxed);
                }
                if matches.is_empty() {
                    return WalkState::Continue;
                }
                total.fetch_add(matches.len(), Ordering::Relaxed);
                files.fetch_add(1, Ordering::Relaxed);
                let event = SearchEvent::File {
                    path: entry.path().to_string_lossy().into_owned(),
                    rel: relative(entry.path(), &root_path),
                    matches,
                };
                if on_event.send(event).is_err() {
                    return WalkState::Quit;
                }
                WalkState::Continue
            })
        });

        let _ = on_event.send(SearchEvent::Done {
            files: files.load(Ordering::Relaxed),
            matches: total.load(Ordering::Relaxed),
            truncated: truncated.load(Ordering::Relaxed),
            cancelled: cancelled(),
            elapsed_ms: started.elapsed().as_millis() as u64,
        });
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn cancel_search(state: State<'_, AppState>) {
    state.search_generation.fetch_add(1, Ordering::SeqCst);
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceSummary {
    files: usize,
    replacements: usize,
    errors: Vec<String>,
}

/// Replaces every match under `root`, keeping each file's encoding, BOM and
/// line endings. Files that cannot be decoded losslessly are left untouched.
#[tauri::command]
pub async fn replace_in_files(
    root: String,
    options: SearchOptions,
    replacement: String,
) -> Result<ReplaceSummary, String> {
    if options.query.is_empty() {
        return Err("Enter something to search for.".into());
    }
    let re = regex::RegexBuilder::new(&options.pattern())
        .case_insensitive(!options.case_sensitive)
        .multi_line(true)
        // `.` and `$` stop before \r\n, so a replacement never eats a carriage return.
        .crlf(true)
        .build()
        .map_err(|e| format!("Invalid search pattern: {e}"))?;
    let builder = walker(&root, &options.include, &options.exclude)?;

    tauri::async_runtime::spawn_blocking(move || {
        let mut summary = ReplaceSummary::default();
        for entry in builder.build().flatten() {
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let path = entry.path();
            match replace_in_file(path, &re, &replacement, options.regex) {
                Ok(0) => {}
                Ok(count) => {
                    summary.files += 1;
                    summary.replacements += count;
                }
                Err(e) => summary.errors.push(format!("{}: {e}", path.display())),
            }
        }
        summary
    })
    .await
    .map_err(|e| e.to_string())
}

fn replace_in_file(
    path: &Path,
    re: &regex::Regex,
    replacement: &str,
    expand_groups: bool,
) -> Result<usize, String> {
    let Ok(meta) = fs::metadata(path) else {
        return Ok(0);
    };
    if meta.len() == 0 || meta.len() > MAX_SEARCH_FILE {
        return Ok(0);
    }
    let Ok(bytes) = fs::read(path) else {
        return Ok(0);
    };
    let decoded = text::decode(bytes, None)?;
    if decoded.binary || decoded.lossy || !re.is_match(&decoded.text) {
        return Ok(0);
    }
    let mut count = 0usize;
    let replaced = re.replace_all(&decoded.text, |caps: &regex::Captures| {
        // Empty matches are not shown by the search, so they are not replaced either.
        if caps.get(0).is_some_and(|m| m.is_empty()) {
            return String::new();
        }
        count += 1;
        if expand_groups {
            let mut out = String::new();
            caps.expand(replacement, &mut out);
            out
        } else {
            replacement.to_string()
        }
    });
    if count == 0 {
        return Ok(0);
    }
    match text::encode(replaced.as_bytes(), decoded.encoding, decoded.bom)? {
        text::Encoded::Utf8 { bom } => atomic_write(path, &[bom, replaced.as_bytes()]),
        text::Encoded::Other(bytes) => atomic_write(path, &[&bytes]),
    }
    .map_err(|e| e.to_string())?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn re(pattern: &str) -> regex::bytes::Regex {
        regex::bytes::RegexBuilder::new(pattern)
            .multi_line(true)
            .build()
            .unwrap()
    }

    #[test]
    fn reports_lines_and_utf16_columns() {
        let text = "first line\n  héllo wörld 😀 needle here\r\nneedle again, needle twice\n";
        let (found, cut_short) = find_matches(text.as_bytes(), &re("needle"), 100);
        assert_eq!(found.len(), 3);
        assert!(!cut_short);

        // "  héllo wörld 😀 " is 17 UTF-16 units (the emoji counts as two).
        assert_eq!((found[0].line, found[0].col, found[0].len), (2, 17, 6));
        assert_eq!(found[0].text, "héllo wörld 😀 needle here");
        assert_eq!((found[0].start, found[0].end), (15, 21));

        assert_eq!((found[1].line, found[1].col), (3, 0));
        assert_eq!((found[2].line, found[2].col), (3, 14));
        assert_eq!((found[2].start, found[2].end), (14, 20));
    }

    #[test]
    fn long_lines_get_a_window_and_stay_linear() {
        let mut line = "x".repeat(5000);
        line.push_str("TARGET");
        line.push_str(&"y".repeat(5000));
        let (found, _) = find_matches(line.as_bytes(), &re("TARGET"), 100);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].col, 5000);
        assert!(found[0].text.len() <= PREVIEW_BYTES);
        let (s, e) = (found[0].start as usize, found[0].end as usize);
        assert_eq!(&found[0].text[s..e], "TARGET");
    }

    #[test]
    fn respects_budget_and_skips_empty_matches() {
        let text = "a a a a a a";
        let (found, cut_short) = find_matches(text.as_bytes(), &re("a"), 3);
        assert_eq!((found.len(), cut_short), (3, true));
        let (found, cut_short) = find_matches(text.as_bytes(), &re("a"), 6);
        assert_eq!((found.len(), cut_short), (6, false));
        assert!(find_matches(text.as_bytes(), &re("z*"), 10).0.is_empty());
    }

    #[test]
    fn whole_word_and_literal_escaping() {
        let opts = SearchOptions {
            query: "a.b".into(),
            regex: false,
            case_sensitive: true,
            whole_word: true,
            include: vec![],
            exclude: vec![],
            max_results: None,
        };
        let r = re(&opts.pattern());
        assert_eq!(find_matches(b"a.b axb xa.b a.b!", &r, 10).0.len(), 2);
    }

    #[test]
    fn replace_keeps_crlf_and_ignores_empty_matches() {
        let str_re = |pattern: &str| {
            regex::RegexBuilder::new(pattern)
                .multi_line(true)
                .crlf(true)
                .build()
                .unwrap()
        };
        let dir = std::env::temp_dir().join(format!("textlite-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("crlf.txt");
        fs::write(&path, b"TODO one\r\nkeep\r\nTODO two\r\n").unwrap();

        // `.*` must stop before the carriage return.
        assert_eq!(replace_in_file(&path, &str_re("TODO.*"), "DONE", true).unwrap(), 2);
        assert_eq!(fs::read(&path).unwrap(), b"DONE\r\nkeep\r\nDONE\r\n");

        // A pattern that only matches the empty string changes nothing.
        assert_eq!(replace_in_file(&path, &str_re("x*"), "!", true).unwrap(), 0);
        assert_eq!(fs::read(&path).unwrap(), b"DONE\r\nkeep\r\nDONE\r\n");

        // Capture groups expand in regex mode and stay literal otherwise.
        assert_eq!(replace_in_file(&path, &str_re("(DONE)"), "[$1]", true).unwrap(), 2);
        assert_eq!(replace_in_file(&path, &str_re("keep"), "$0", false).unwrap(), 1);
        assert_eq!(fs::read(&path).unwrap(), b"[DONE]\r\n$0\r\n[DONE]\r\n");

        // Atomic writes leave no temp files behind.
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n != "crlf.txt")
            .collect();
        assert!(leftovers.is_empty(), "unexpected files: {leftovers:?}");
        fs::remove_dir_all(&dir).unwrap();
    }
}
