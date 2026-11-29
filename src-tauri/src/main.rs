// TextLite native backend: file I/O, encoding handling, directory walking and
// project-wide search. Everything heavy runs off the UI thread.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod search;
mod text;

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::UNIX_EPOCH,
};

use serde::Serialize;
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Emitter, Manager, State,
};

/// Files above this size are refused: a JS string cannot hold them anyway.
const MAX_FILE_SIZE: u64 = 400 * 1024 * 1024;

#[derive(Default)]
pub struct AppState {
    /// Paths requested on the command line (or by the OS) before the UI was ready.
    pending_paths: Mutex<Vec<String>>,
    frontend_ready: AtomicBool,
    /// Bumped to cancel a running search.
    pub search_generation: Arc<AtomicU64>,
}

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn mtime_ms(meta: &fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

// ---------------------------------------------------------------------------
// Reading and writing documents
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileMeta {
    encoding: String,
    bom: bool,
    eol: &'static str,
    mtime: f64,
    size: u64,
    readonly: bool,
    binary: bool,
    lossy: bool,
}

/// Returns `[u32 LE header length][JSON FileMeta][UTF-8 text]` as a raw payload,
/// which avoids JSON-escaping the whole document.
#[tauri::command]
async fn read_file(path: String, encoding: Option<String>) -> CmdResult<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        let meta = fs::metadata(p).map_err(err)?;
        if meta.is_dir() {
            return Err("This path is a folder, not a file.".to_string());
        }
        if meta.len() > MAX_FILE_SIZE {
            return Err(format!(
                "File is too large to open ({} MB; the limit is {} MB).",
                meta.len() / 1024 / 1024,
                MAX_FILE_SIZE / 1024 / 1024
            ));
        }
        let bytes = fs::read(p).map_err(err)?;
        let size = bytes.len() as u64;
        let decoded = text::decode(bytes, encoding.as_deref())?;
        let header = serde_json::to_vec(&FileMeta {
            encoding: decoded.encoding.to_string(),
            bom: decoded.bom,
            eol: text::detect_eol(&decoded.text),
            mtime: mtime_ms(&meta),
            size,
            readonly: meta.permissions().readonly(),
            binary: decoded.binary,
            lossy: decoded.lossy,
        })
        .map_err(err)?;
        let mut out = Vec::with_capacity(4 + header.len() + decoded.text.len());
        out.extend_from_slice(&(header.len() as u32).to_le_bytes());
        out.extend_from_slice(&header);
        out.extend_from_slice(decoded.text.as_bytes());
        Ok(Response::new(out))
    })
    .await
    .map_err(err)?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileStat {
    mtime: f64,
    size: u64,
    readonly: bool,
}

fn stat(path: &Path) -> Option<FileStat> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some(FileStat {
        mtime: mtime_ms(&meta),
        size: meta.len(),
        readonly: meta.permissions().readonly(),
    })
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Writes atomically where possible: temp file in the same folder, then rename.
/// A failed write never touches the existing file.
pub fn atomic_write(path: &Path, chunks: &[&[u8]]) -> std::io::Result<()> {
    // Resolve symlinks so we replace the real file, not the link.
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let existing = fs::metadata(&target).ok();
    if let Some(meta) = &existing {
        if meta.permissions().readonly() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "The file is read-only.",
            ));
        }
    }
    let write_all = |file: &mut fs::File| -> std::io::Result<()> {
        for chunk in chunks {
            file.write_all(chunk)?;
        }
        file.sync_all()
    };

    let dir = target.parent().map(Path::to_path_buf).unwrap_or_default();
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    // Unique per call: concurrent writes to one target must not share a temp file.
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let tmp = dir.join(format!(
        ".{name}.{}-{}.tltmp",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));

    let mut file = match fs::File::create(&tmp) {
        Ok(file) => file,
        // The folder does not allow new files, but the file itself may still
        // be writable: this is the one case where writing in place is right.
        Err(_) => return write_all(&mut fs::File::create(&target)?),
    };
    if let Err(e) = write_all(&mut file) {
        // Out of space or similar. The original is untouched; keep it that way.
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    drop(file);
    if let Some(meta) = &existing {
        let _ = fs::set_permissions(&tmp, meta.permissions());
    }
    if fs::rename(&tmp, &target).is_ok() {
        return Ok(());
    }
    // The target could not be replaced (typically another program holds it
    // open). The new content is safely in the temp file, so try in place, and
    // if that fails too, leave the temp file behind rather than lose it.
    match fs::File::create(&target).and_then(|mut f| write_all(&mut f)) {
        Ok(()) => {
            let _ = fs::remove_file(&tmp);
            Ok(())
        }
        Err(e) => Err(std::io::Error::new(
            e.kind(),
            format!("{e} (your content was kept in {})", tmp.display()),
        )),
    }
}

/// Saves a document. The UTF-8 text is the raw request body; metadata travels
/// in headers so large documents are never JSON-encoded.
#[tauri::command(async)]
fn write_file(request: Request<'_>) -> CmdResult<FileStat> {
    let header = |name: &str| -> Option<String> {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(percent_decode)
    };
    let path = header("x-path").ok_or("Missing file path.")?;
    let encoding = header("x-encoding").unwrap_or_else(|| "UTF-8".into());
    let bom = header("x-bom").as_deref() == Some("1");
    let body: &[u8] = match request.body() {
        InvokeBody::Raw(bytes) => bytes,
        InvokeBody::Json(_) => return Err("Expected a raw request body.".into()),
    };

    let path = PathBuf::from(path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent).map_err(err)?;
        }
    }
    match text::encode(body, &encoding, bom)? {
        text::Encoded::Utf8 { bom } => atomic_write(&path, &[bom, body]),
        text::Encoded::Other(bytes) => atomic_write(&path, &[&bytes]),
    }
    .map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    stat(&path).ok_or_else(|| "The file was saved but could not be read back.".to_string())
}

#[tauri::command(async)]
fn stat_files(paths: Vec<String>) -> Vec<Option<FileStat>> {
    paths.iter().map(|p| stat(Path::new(p))).collect()
}

// ---------------------------------------------------------------------------
// File tree
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[tauri::command(async)]
fn read_dir(path: String) -> CmdResult<Vec<DirEntry>> {
    let mut entries: Vec<DirEntry> = fs::read_dir(&path)
        .map_err(err)?
        .filter_map(|e| e.ok())
        .map(|e| {
            let p = e.path();
            // Follow symlinks so linked folders can be expanded.
            let is_dir = fs::metadata(&p).map(|m| m.is_dir()).unwrap_or(false);
            DirEntry {
                name: e.file_name().to_string_lossy().into_owned(),
                path: p.to_string_lossy().into_owned(),
                is_dir,
            }
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PathInfo {
    path: String,
    exists: bool,
    is_dir: bool,
}

#[tauri::command(async)]
fn path_info(path: String) -> PathInfo {
    let meta = fs::metadata(&path).ok();
    PathInfo {
        exists: meta.is_some(),
        is_dir: meta.map(|m| m.is_dir()).unwrap_or(false),
        path,
    }
}

#[tauri::command(async)]
fn create_file(path: String) -> CmdResult<()> {
    let p = Path::new(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(p)
        .map(|_| ())
        .map_err(|e| format!("Could not create file: {e}"))
}

#[tauri::command(async)]
fn create_dir(path: String) -> CmdResult<()> {
    if Path::new(&path).exists() {
        return Err("A file or folder with that name already exists.".into());
    }
    fs::create_dir_all(&path).map_err(|e| format!("Could not create folder: {e}"))
}

#[tauri::command(async)]
fn rename_path(from: String, to: String) -> CmdResult<()> {
    if Path::new(&to).exists() {
        // Only a change of letter case on a case-insensitive file system may
        // "collide" with itself; anything else would overwrite another file.
        let same_file = matches!(
            (fs::canonicalize(&from), fs::canonicalize(&to)),
            (Ok(a), Ok(b)) if a == b
        );
        if !same_file {
            return Err("A file or folder with that name already exists.".into());
        }
    }
    fs::rename(&from, &to).map_err(|e| format!("Could not rename: {e}"))
}

/// Moves a file or folder to the system trash / recycle bin.
#[tauri::command(async)]
fn trash_path(path: String) -> CmdResult<()> {
    trash::delete(&path).map_err(|e| format!("Could not move to trash: {e}"))
}

// ---------------------------------------------------------------------------
// Small key/value store (settings, session, unsaved-buffer backups)
// ---------------------------------------------------------------------------

fn state_file(app: &AppHandle, key: &str) -> CmdResult<PathBuf> {
    let valid = !key.is_empty()
        && key.len() <= 96
        && !key.starts_with('.')
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !valid {
        return Err(format!("Invalid state key: {key}"));
    }
    let dir = app.path().app_config_dir().map_err(err)?.join("state");
    fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join(key))
}

#[tauri::command(async)]
fn load_state(app: AppHandle, key: String) -> CmdResult<Option<String>> {
    let file = state_file(&app, &key)?;
    match fs::read(&file) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(e)),
    }
}

#[tauri::command(async)]
fn save_state(app: AppHandle, key: String, value: String) -> CmdResult<()> {
    let file = state_file(&app, &key)?;
    atomic_write(&file, &[value.as_bytes()]).map_err(err)
}

#[tauri::command(async)]
fn delete_state(app: AppHandle, key: String) -> CmdResult<()> {
    let file = state_file(&app, &key)?;
    match fs::remove_file(&file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(err(e)),
    }
}

#[tauri::command(async)]
fn list_state(app: AppHandle, prefix: String) -> CmdResult<Vec<String>> {
    let dir = app.path().app_config_dir().map_err(err)?.join("state");
    let Ok(read) = fs::read_dir(dir) else {
        return Ok(vec![]);
    };
    Ok(read
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(&prefix) && !n.ends_with(".tltmp"))
        .collect())
}

// ---------------------------------------------------------------------------
// Launch arguments / "open with"
// ---------------------------------------------------------------------------

fn resolve_args<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.is_empty() && !a.starts_with('-'))
        .map(|a| {
            let p = PathBuf::from(&a);
            let abs = if p.is_absolute() { p } else { cwd.join(p) };
            abs.to_string_lossy().into_owned()
        })
        .collect()
}

fn deliver_paths(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    if state.frontend_ready.load(Ordering::SeqCst) {
        let _ = app.emit("open-paths", paths);
    } else if let Ok(mut pending) = state.pending_paths.lock() {
        pending.extend(paths);
    }
}

/// Called once by the UI when it can accept files; returns what queued up so far.
#[tauri::command]
fn take_pending_paths(state: State<'_, AppState>) -> Vec<String> {
    state.frontend_ready.store(true, Ordering::SeqCst);
    state
        .pending_paths
        .lock()
        .map(|mut p| std::mem::take(&mut *p))
        .unwrap_or_default()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    os: &'static str,
    arch: &'static str,
    debug: bool,
}

#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    AppInfo {
        // The version from tauri.conf.json: the one the updater compares against.
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        debug: cfg!(debug_assertions),
    }
}

/// Writes the window's size and position now. An update ends the process
/// without the usual close events, which is when this is normally saved.
#[tauri::command]
fn save_window_state(_app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_window_state::{AppHandleExt, StateFlags};
        _app.save_window_state(StateFlags::all()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    let mut builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        // Must be registered first: a second launch hands its files to the
        // running instance and exits.
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
                let paths = resolve_args(argv.into_iter().skip(1), Path::new(&cwd));
                deliver_paths(app, paths);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }))
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(AppState::default())
        .setup(|app| {
            let cwd = std::env::current_dir().unwrap_or_default();
            let paths = resolve_args(std::env::args().skip(1), &cwd);
            deliver_paths(app.handle(), paths);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            stat_files,
            read_dir,
            path_info,
            create_file,
            create_dir,
            rename_path,
            trash_path,
            load_state,
            save_state,
            delete_state,
            list_state,
            take_pending_paths,
            app_info,
            save_window_state,
            search::list_files,
            search::search_in_files,
            search::cancel_search,
            search::replace_in_files,
        ])
        .build(tauri::generate_context!())
        .expect("error while building TextLite");

    app.run(|_app, _event| {
        // macOS delivers "open with" requests as events instead of arguments.
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = &_event {
            let paths = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            deliver_paths(_app, paths);
        }
    });
}
