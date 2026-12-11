//! Project file listing, find-in-files and replace-in-files.
//! Walks respect .gitignore and run on all cores; results stream to the UI.

use std::{
    fs::{self, File},
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};

use ignore::{overrides::OverrideBuilder, WalkBuilder, WalkState};
use memchr::memmem;
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, State};

use crate::{text, AppState};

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

/// Reads a regular file with a single open handle (half the Windows NTFS syscalls
/// of calling `fs::metadata` + `fs::read`). Returns None for empty/oversized/unreadable files.
fn read_bounded(path: &Path) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 || len > MAX_SEARCH_FILE {
        return None;
    }
    let mut buf = Vec::with_capacity(len as usize);
    file.read_to_end(&mut buf).ok()?;
    (!buf.is_empty()).then_some(buf)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileList {
    files: Vec<String>,
    truncated: bool,
}

/// Lists project files (relative, forward-slashed) in parallel for quick-open.
#[tauri::command(async)]
pub fn list_files(root: String, limit: Option<usize>) -> Result<FileList, String> {
    let limit = limit.unwrap_or(100_000);
    let builder = walker(&root, &[], &[])?;
    let root_path = Path::new(&root).to_path_buf();
    let files = Arc::new(Mutex::new(Vec::<String>::new()));
    let count = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));

    builder.build_parallel().run(|| {
        struct Flush {
            local: Vec<String>,
            out: Arc<Mutex<Vec<String>>>,
        }
        impl Drop for Flush {
            fn drop(&mut self) {
                if !self.local.is_empty() {
                    if let Ok(mut guard) = self.out.lock() {
                        guard.append(&mut self.local);
                    }
                }
            }
        }
        let mut flush = Flush {
            local: Vec::new(),
            out: files.clone(),
        };
        let (root_path, count, truncated) = (root_path.clone(), count.clone(), truncated.clone());
        Box::new(move |entry| {
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                return WalkState::Continue;
            }
            if count.fetch_add(1, Ordering::Relaxed) >= limit {
                truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }
            flush.local.push(relative(entry.path(), &root_path));
            WalkState::Continue
        })
    });

    let mut out = Arc::try_unwrap(files).unwrap().into_inner().unwrap();
    if out.len() > limit {
        out.truncate(limit);
        truncated.store(true, Ordering::Relaxed);
    }
    Ok(FileList {
        files: out,
        truncated: truncated.load(Ordering::Relaxed),
    })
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

    fn build_regex(&self) -> Result<regex::Regex, String> {
        if self.query.is_empty() {
            return Err("Enter something to search for.".into());
        }
        regex::RegexBuilder::new(&self.pattern())
            .case_insensitive(!self.case_sensitive)
            .multi_line(true)
            // `.` and `$` stop before \r\n, so a replacement never eats a carriage return.
            .crlf(true)
            .build()
            .map_err(|e| format!("Invalid search pattern: {e}"))
    }

    /// Exact-byte literal prefilter usable on raw UTF-8 files before regex matching.
    fn literal_prefilter(&self) -> Option<memmem::Finder<'static>> {
        (!self.regex && self.case_sensitive && !self.query.is_empty())
            .then(|| memmem::Finder::new(self.query.as_bytes()).into_owned())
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

/// Length in UTF-16 code units of valid UTF-8 bytes, with SIMD ASCII fast path.
#[inline]
fn utf16_len(bytes: &[u8]) -> u32 {
    if bytes.is_ascii() {
        return bytes.len() as u32;
    }
    bytes
        .iter()
        .map(|&b| ((b & 0xC0) != 0x80) as u32 + (b >= 0xF0) as u32)
        .sum()
}

/// Finds matches in valid UTF-8 text using `regex::Regex` (guaranteed UTF-8 char
/// boundaries, never splits multi-byte sequences even with `(?-u)`) and SIMD `memchr`.
fn find_matches(hay_str: &str, re: &regex::Regex, budget: usize) -> (Vec<Match>, bool) {
    let hay = hay_str.as_bytes();
    let mut out = Vec::new();
    let mut line_no: u32 = 1;
    let mut line_start = 0usize;
    let mut line_end: Option<usize> = None;
    let mut scanned = 0usize;
    let (mut col_pos, mut col) = (0usize, 0u32);

    for m in re.find_iter(hay_str) {
        if m.start() == m.end() {
            continue;
        }
        if out.len() >= budget {
            return (out, true);
        }
        let gap = &hay[scanned..m.start()];
        if let Some(last_nl) = memchr::memrchr(b'\n', gap) {
            line_no += memchr::memchr_iter(b'\n', gap).count() as u32;
            line_start = scanned + last_nl + 1;
            line_end = None;
            col_pos = line_start;
            col = 0;
        }
        scanned = m.start();

        let end_of_line = *line_end.get_or_insert_with(|| {
            let mut end = memchr::memchr(b'\n', &hay[m.start()..])
                .map_or(hay.len(), |i| m.start() + i);
            if end > line_start && hay[end - 1] == b'\r' {
                end -= 1;
            }
            end
        });
        let m_start = m.start().min(end_of_line);
        let m_end = m.end().min(end_of_line).max(m_start);

        col += utf16_len(&hay[col_pos..m_start]);
        col_pos = m_start;

        let mut from = line_start;
        if end_of_line - line_start > PREVIEW_BYTES {
            from = m_start.saturating_sub(PREVIEW_LEAD).max(line_start);
            while from < m_start && !hay_str.is_char_boundary(from) {
                from += 1;
            }
        } else {
            while from < m_start && matches!(hay[from], b' ' | b'\t') {
                from += 1;
            }
        }
        let mut to = end_of_line.min(from + PREVIEW_BYTES);
        while to > from && !hay_str.is_char_boundary(to) {
            to -= 1;
        }
        let shown_end = m_end.min(to).max(m_start.min(to));
        let start = utf16_len(&hay[from..m_start.min(to)]);

        out.push(Match {
            line: line_no,
            col,
            len: utf16_len(&hay[m_start..m_end]),
            text: hay_str[from..to].to_owned(),
            start,
            end: start + utf16_len(&hay[m_start.min(to)..shown_end]),
        });
    }
    (out, false)
}

/// Reads a file as searchable UTF-8, applying an optional literal prefilter on
/// valid UTF-8 files before falling back to full encoding detection.
fn read_text_for_search(path: &Path, prefilter: Option<&memmem::Finder<'_>>) -> Option<String> {
    let bytes = read_bounded(path)?;
    if !text::looks_binary(&bytes) {
        if let Ok(s) = String::from_utf8(bytes.clone()) {
            if let Some(finder) = prefilter {
                if finder.find(s.as_bytes()).is_none() {
                    return None;
                }
            }
            return Some(s);
        }
    }
    let decoded = text::decode(bytes, None).ok()?;
    if decoded.binary {
        return None;
    }
    if let Some(finder) = prefilter {
        if finder.find(decoded.text.as_bytes()).is_none() {
            return None;
        }
    }
    Some(decoded.text)
}

fn strip_bom_str(s: &str) -> &str {
    s.strip_prefix('\u{FEFF}').unwrap_or(s)
}

/// Atomically claims up to `wanted` slots from `total` without exceeding `max_results`.
fn reserve_budget(total: &AtomicUsize, max_results: usize, wanted: usize) -> usize {
    let mut used = total.load(Ordering::Acquire);
    loop {
        let granted = wanted.min(max_results.saturating_sub(used));
        if granted == 0 {
            return 0;
        }
        match total.compare_exchange_weak(used, used + granted, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => return granted,
            Err(actual) => used = actual,
        }
    }
}

#[tauri::command]
pub async fn search_in_files(
    state: State<'_, AppState>,
    root: String,
    options: SearchOptions,
    on_event: Channel<SearchEvent>,
) -> Result<(), String> {
    let re = options.build_regex()?;
    let prefilter = options.literal_prefilter().map(Arc::new);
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
            let (re, prefilter, on_event, root_path) = (
                re.clone(),
                prefilter.clone(),
                on_event.clone(),
                root_path.clone(),
            );
            let (total, files, truncated) = (total.clone(), files.clone(), truncated.clone());
            let generation = generation.clone();
            Box::new(move |entry| {
                if generation.load(Ordering::SeqCst) != my_generation {
                    return WalkState::Quit;
                }
                let used = total.load(Ordering::Acquire);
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
                let Some(text) = read_text_for_search(entry.path(), prefilter.as_deref()) else {
                    return WalkState::Continue;
                };
                let budget = (max_results - used).min(MAX_MATCHES_PER_FILE);
                let (mut matches, cut_short) = find_matches(strip_bom_str(&text), &re, budget);
                if cut_short {
                    truncated.store(true, Ordering::Relaxed);
                }
                if matches.is_empty() {
                    return WalkState::Continue;
                }
                let allowed = reserve_budget(&total, max_results, matches.len());
                if allowed == 0 {
                    truncated.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }
                if allowed < matches.len() {
                    matches.truncate(allowed);
                    truncated.store(true, Ordering::Relaxed);
                }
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

/// Replaces every match under `root` in parallel, keeping each file's encoding,
/// BOM and line endings. Files that cannot be decoded losslessly are left untouched.
#[tauri::command]
pub async fn replace_in_files(
    root: String,
    options: SearchOptions,
    replacement: String,
) -> Result<ReplaceSummary, String> {
    let re = options.build_regex()?;
    let prefilter = options.literal_prefilter().map(Arc::new);
    let builder = walker(&root, &options.include, &options.exclude)?;

    tauri::async_runtime::spawn_blocking(move || {
        let files = Arc::new(AtomicUsize::new(0));
        let replacements = Arc::new(AtomicUsize::new(0));
        let errors = Arc::new(Mutex::new(Vec::<String>::new()));
        let replacement = Arc::new(replacement);
        let expand = options.regex;

        builder.build_parallel().run(|| {
            let (re, prefilter, replacement) = (re.clone(), prefilter.clone(), replacement.clone());
            let (files, replacements, errors) = (files.clone(), replacements.clone(), errors.clone());
            Box::new(move |entry| {
                let Ok(entry) = entry else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|t| t.is_file()) {
                    return WalkState::Continue;
                }
                let path = entry.path();
                match replace_in_file(path, &re, prefilter.as_deref(), &replacement, expand) {
                    Ok(0) => {}
                    Ok(count) => {
                        files.fetch_add(1, Ordering::Relaxed);
                        replacements.fetch_add(count, Ordering::Relaxed);
                    }
                    Err(e) => {
                        if let Ok(mut errs) = errors.lock() {
                            errs.push(format!("{}: {e}", path.display()));
                        }
                    }
                }
                WalkState::Continue
            })
        });

        ReplaceSummary {
            files: files.load(Ordering::Relaxed),
            replacements: replacements.load(Ordering::Relaxed),
            errors: Arc::try_unwrap(errors).unwrap().into_inner().unwrap(),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

fn replace_in_file(
    path: &Path,
    re: &regex::Regex,
    prefilter: Option<&memmem::Finder<'_>>,
    replacement: &str,
    expand_groups: bool,
) -> Result<usize, String> {
    let Some(bytes) = read_bounded(path) else {
        return Ok(0);
    };
    // Fast skip for valid non-binary UTF-8 files that contain no match at all.
    if !text::looks_binary(&bytes) && !bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        if let Ok(s) = std::str::from_utf8(&bytes) {
            if let Some(finder) = prefilter {
                if finder.find(&bytes).is_none() {
                    return Ok(0);
                }
            } else if !re.is_match(s) {
                return Ok(0);
            }
        }
    }
    let decoded = text::decode(bytes, None)?;
    if decoded.binary || decoded.lossy || !re.is_match(&decoded.text) {
        return Ok(0);
    }
    let mut count = 0usize;
    let replaced = re.replace_all(&decoded.text, |caps: &regex::Captures| {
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
    text::write_encoded(path, replaced.as_bytes(), decoded.encoding, decoded.bom)?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn re(pattern: &str) -> regex::Regex {
        regex::RegexBuilder::new(pattern)
            .multi_line(true)
            .crlf(true)
            .build()
            .unwrap()
    }

    #[test]
    fn reports_lines_and_utf16_columns() {
        let text = "first line\n  héllo wörld 😀 needle here\r\nneedle again, needle twice\n";
        let (found, cut_short) = find_matches(text, &re("needle"), 100);
        assert_eq!(found.len(), 3);
        assert!(!cut_short);
        assert_eq!((found[0].line, found[0].col, found[0].len), (2, 17, 6));
        assert_eq!(found[0].text, "héllo wörld 😀 needle here");
        assert_eq!((found[0].start, found[0].end), (15, 21));
        assert_eq!((found[1].line, found[1].col), (3, 0));
        assert_eq!((found[2].line, found[2].col), (3, 14));
        assert_eq!((found[2].start, found[2].end), (14, 20));
    }

    #[test]
    fn counterexample_fix_regex_never_splits_utf8_and_budget_is_strict() {
        // Counterexample #1: regex::Regex rejects raw byte match (? -u)\xA9 that would split 'é'
        assert!(regex::RegexBuilder::new(r"(?-u)\xA9").build().is_err());

        // Counterexample #6: parallel reserve_budget NEVER overshoots max_results
        let total = Arc::new(AtomicUsize::new(0));
        let mut handles = Vec::new();
        for _ in 0..16 {
            let t = total.clone();
            handles.push(std::thread::spawn(move || {
                let mut sum = 0;
                for _ in 0..50 {
                    sum += reserve_budget(&t, 25, 7);
                }
                sum
            }));
        }
        let granted: usize = handles.into_iter().map(|h| h.join().unwrap()).sum();
        assert_eq!(granted, 25);
        assert_eq!(total.load(Ordering::SeqCst), 25);
    }

    #[test]
    fn property_find_matches_invariants_across_unicode_and_crlf() {
        let mut seed = 0xCAFE_BABEu64;
        let mut next = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            seed
        };
        const CHUNKS: &[&str] = &["needle", "héllo", "😀", "中文", "   ", "\t", "x", "\n", "\r\n"];
        let r = re("needle");
        for _ in 0..150 {
            let mut s = String::new();
            let pieces = (next() as usize) % 80 + 1;
            for _ in 0..pieces {
                s.push_str(CHUNKS[(next() as usize) % CHUNKS.len()]);
            }
            let budget = (next() as usize) % 15 + 1;
            let (found, cut) = find_matches(&s, &r, budget);
            assert!(found.len() <= budget);
            let lines: Vec<&str> = s.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
            for m in &found {
                let line = lines[(m.line - 1) as usize];
                let line_u16: Vec<u16> = line.encode_utf16().collect();
                let preview_u16: Vec<u16> = m.text.encode_utf16().collect();
                let slice_line = String::from_utf16(&line_u16[m.col as usize..(m.col + m.len) as usize]).unwrap();
                let slice_prev = String::from_utf16(&preview_u16[m.start as usize..m.end as usize]).unwrap();
                assert_eq!(slice_line, "needle");
                assert_eq!(slice_prev, "needle");
            }
            let total_occ = s.matches("needle").count();
            assert_eq!(cut, total_occ > budget);
        }
    }

    #[test]
    fn long_lines_get_a_window_and_stay_linear() {
        let line = format!("{}TARGET{}", "x".repeat(5000), "y".repeat(5000));
        let (found, _) = find_matches(&line, &re("TARGET"), 100);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].col, 5000);
        assert!(found[0].text.len() <= PREVIEW_BYTES);
        assert_eq!(&found[0].text[found[0].start as usize..found[0].end as usize], "TARGET");
    }

    #[test]
    fn respects_budget_skips_empty_and_whole_word() {
        let text = "a a a a a a";
        assert_eq!(find_matches(text, &re("a"), 3).1, true);
        assert_eq!(find_matches(text, &re("a"), 6), (find_matches(text, &re("a"), 6).0, false));
        assert!(find_matches(text, &re("z*"), 10).0.is_empty());

        let opts = SearchOptions {
            query: "a.b".into(),
            regex: false,
            case_sensitive: true,
            whole_word: true,
            include: vec![],
            exclude: vec![],
            max_results: None,
        };
        assert_eq!(find_matches("a.b axb xa.b a.b!", &opts.build_regex().unwrap(), 10).0.len(), 2);
    }

    #[test]
    fn replace_keeps_crlf_ignores_empty_and_leaves_no_temp_files() {
        let dir = std::env::temp_dir().join(format!("textlite-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("crlf.txt");
        fs::write(&path, b"TODO one\r\nkeep\r\nTODO two\r\n").unwrap();

        assert_eq!(replace_in_file(&path, &re("TODO.*"), None, "DONE", true).unwrap(), 2);
        assert_eq!(fs::read(&path).unwrap(), b"DONE\r\nkeep\r\nDONE\r\n");

        assert_eq!(replace_in_file(&path, &re("x*"), None, "!", true).unwrap(), 0);
        assert_eq!(fs::read(&path).unwrap(), b"DONE\r\nkeep\r\nDONE\r\n");

        assert_eq!(replace_in_file(&path, &re("(DONE)"), None, "[$1]", true).unwrap(), 2);
        assert_eq!(replace_in_file(&path, &re("keep"), None, "$0", false).unwrap(), 1);
        assert_eq!(fs::read(&path).unwrap(), b"[DONE]\r\n$0\r\n[DONE]\r\n");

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
