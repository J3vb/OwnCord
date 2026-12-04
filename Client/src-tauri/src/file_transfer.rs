//! Files dragged in or copied from a Linux file manager.
//!
//! WebKitGTK hands the page only the file manager's `text/uri-list`, never
//! `File` objects, so a drop or a Ctrl+V of copied files attached nothing.
//! On Linux the main window runs with the native drop handler on, and the
//! host reads the files itself: a drop or a clipboard read stages the regular
//! files it names, the page gets their names and sizes, and reads each one
//! once by its token. The page can never name a path of its own.
//!
//! The Android app stages the files another app shared the same way
//! (`share_in.rs`), so only the drop and clipboard halves are Linux-only.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
#[cfg(target_os = "linux")]
use std::time::Duration;

use serde::Serialize;
use tauri::State;
#[cfg(target_os = "linux")]
use tauri::{AppHandle, DragDropEvent, Emitter, Manager};

use crate::sync::lock;

#[cfg(target_os = "linux")]
/// The event the page listens on for drags from the file manager.
pub const DRAG_EVENT: &str = "native-file-drag";

/// No file this large is read into memory; the page's own upload limit is
/// far below it.
const MAX_READ_BYTES: u64 = 1024 * 1024 * 1024;

#[cfg(target_os = "linux")]
/// How long a clipboard read may take before the paste falls back to text.
const CLIPBOARD_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedFile {
    pub token: u64,
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StagedEntry {
    pub(crate) path: PathBuf,
    pub(crate) temp_copy: bool,
}

#[derive(Default)]
struct Staged {
    next: u64,
    files: HashMap<u64, StagedEntry>,
}

impl Drop for Staged {
    fn drop(&mut self) {
        for (_, entry) in self.files.drain() {
            if entry.temp_copy {
                let _ = std::fs::remove_file(entry.path);
            }
        }
    }
}

/// The files of the latest drop or paste, each readable once.
#[derive(Default)]
pub struct StagedFiles {
    inner: Mutex<Staged>,
}

impl StagedFiles {
    pub fn new() -> Self {
        Self::default()
    }

    /// Replace what is staged with the regular files among `paths`.
    /// Folders, missing files and anything that is not a plain file are left out.
    #[cfg_attr(target_os = "android", allow(dead_code))]
    pub fn stage(&self, paths: impl IntoIterator<Item = PathBuf>) -> Vec<StagedFile> {
        self.stage_with_cleanup(paths, false)
    }

    /// Like `stage`, marking staged paths as private temporary copies that
    /// are deleted best-effort once read, replaced, or dropped.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub fn stage_temp(&self, paths: impl IntoIterator<Item = PathBuf>) -> Vec<StagedFile> {
        self.stage_with_cleanup(paths, true)
    }

    fn stage_with_cleanup(
        &self,
        paths: impl IntoIterator<Item = PathBuf>,
        temp_copy: bool,
    ) -> Vec<StagedFile> {
        let mut out = Vec::new();
        let mut accepted = Vec::new();
        for path in paths {
            let Ok(meta) = std::fs::metadata(&path) else {
                if temp_copy {
                    let _ = std::fs::remove_file(&path);
                }
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
                if temp_copy {
                    let _ = std::fs::remove_file(&path);
                }
                continue;
            };
            accepted.push((path, name, meta.len()));
        }
        let retired_temp: Vec<PathBuf> = {
            let mut staged = lock(&self.inner);
            let retired = staged
                .files
                .drain()
                .filter_map(|(_, entry)| entry.temp_copy.then_some(entry.path))
                .collect();
            for (path, name, size) in accepted {
                staged.next += 1;
                let token = staged.next;
                staged.files.insert(token, StagedEntry { path, temp_copy });
                out.push(StagedFile { token, name, size });
            }
            retired
        };
        for path in retired_temp {
            let _ = std::fs::remove_file(path);
        }
        out
    }

    /// The entry behind `token`, removed so it can be read only once.
    pub(crate) fn take_entry(&self, token: u64) -> Option<StagedEntry> {
        let mut staged = lock(&self.inner);
        staged.files.remove(&token)
    }

    /// The path behind `token`, removed so it can be read only once.
    #[cfg(test)]
    pub fn take(&self, token: u64) -> Option<PathBuf> {
        self.take_entry(token).map(|entry| entry.path)
    }
}

#[cfg(target_os = "linux")]
/// Local paths in a `text/uri-list` or `x-special/gnome-copied-files` body.
/// Comment lines, the gnome "copy"/"cut" verb and non-file URIs are skipped.
pub fn paths_from_uri_list(text: &str) -> Vec<PathBuf> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(path_from_uri)
        .collect()
}

#[cfg(target_os = "linux")]
fn path_from_uri(uri: &str) -> Option<PathBuf> {
    let url = url::Url::parse(uri).ok()?;
    if url.scheme() != "file" {
        return None;
    }
    // A file URI on another host is not a local file.
    match url.host_str() {
        None | Some("") | Some("localhost") => {}
        Some(_) => return None,
    }
    url.to_file_path().ok()
}

#[cfg(target_os = "linux")]
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum DragPayload {
    Over {
        x: f64,
        y: f64,
    },
    Drop {
        x: f64,
        y: f64,
        files: Vec<StagedFile>,
    },
    Leave,
}

#[cfg(target_os = "linux")]
/// Forward the main window's native drag events to the page, staging the
/// files of a drop.
pub fn on_drag_drop(app: &AppHandle, event: &DragDropEvent) {
    let payload = match event {
        DragDropEvent::Enter { position, .. } | DragDropEvent::Over { position } => {
            DragPayload::Over {
                x: position.x,
                y: position.y,
            }
        }
        DragDropEvent::Drop { paths, position } => {
            let files = app.state::<StagedFiles>().stage(paths.iter().cloned());
            DragPayload::Drop {
                x: position.x,
                y: position.y,
                files,
            }
        }
        DragDropEvent::Leave => DragPayload::Leave,
        _ => return,
    };
    if let Err(err) = app.emit_to("main", DRAG_EVENT, payload) {
        log::warn!("file_transfer: drag event not delivered: {err}");
    }
}

fn read_capped(path: &Path) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("cannot read file: {e}"))?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    if meta.len() > MAX_READ_BYTES {
        return Err("file too large".into());
    }
    std::fs::read(path).map_err(|e| format!("cannot read file: {e}"))
}

fn read_staged_entry(entry: StagedEntry) -> Result<Vec<u8>, String> {
    let res = read_capped(&entry.path);
    if entry.temp_copy {
        let _ = std::fs::remove_file(&entry.path);
    }
    res
}

/// The bytes of a staged file. Each token reads once.
#[tauri::command]
pub async fn read_staged_file(
    token: u64,
    state: State<'_, StagedFiles>,
) -> Result<tauri::ipc::Response, String> {
    let entry = state
        .take_entry(token)
        .ok_or_else(|| "file is no longer available".to_string())?;
    let bytes = tauri::async_runtime::spawn_blocking(move || read_staged_entry(entry))
        .await
        .map_err(|e| format!("read task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(target_os = "linux")]
/// The files on the clipboard, copied from a file manager. Empty when the
/// clipboard holds no files, so the paste stays text.
#[tauri::command]
pub async fn clipboard_files(
    app: AppHandle,
    state: State<'_, StagedFiles>,
) -> Result<Vec<StagedFile>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    app.run_on_main_thread(move || request_clipboard_uris(tx))
        .map_err(|e| format!("clipboard unavailable: {e}"))?;
    let body = match tokio::time::timeout(CLIPBOARD_TIMEOUT, rx).await {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => String::new(),
        Err(_) => {
            log::warn!("file_transfer: clipboard read timed out");
            String::new()
        }
    };
    Ok(state.stage(paths_from_uri_list(&body)))
}

#[cfg(target_os = "linux")]
/// Ask GTK for the clipboard's file list: `text/uri-list` first, then the
/// gnome copied-files target some file managers offer alone. Runs on the GTK
/// main thread; the answer goes to `tx` as a uri-list body.
fn request_clipboard_uris(tx: tokio::sync::oneshot::Sender<String>) {
    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    clipboard.request_uris(move |clipboard, uris| {
        if !uris.is_empty() {
            let body = uris
                .iter()
                .map(|u| u.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let _ = tx.send(body);
            return;
        }
        let target = gtk::gdk::Atom::intern("x-special/gnome-copied-files");
        clipboard.request_contents(&target, move |_, data| {
            let _ = tx.send(String::from_utf8_lossy(&data.data()).into_owned());
        });
    });
}

#[cfg(test)]
#[allow(clippy::disallowed_methods)] // tests plant files directly
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "owncord-file-transfer-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn uri_list_keeps_local_files_only() {
        let body = "# comment\r\nfile:///home/me/a%20b.png\r\nhttps://example.com/x.png\r\nfile://otherhost/c.txt\r\nfile://localhost/tmp/d.txt\r\n";
        assert_eq!(
            paths_from_uri_list(body),
            vec![
                PathBuf::from("/home/me/a b.png"),
                PathBuf::from("/tmp/d.txt")
            ]
        );
    }

    #[test]
    fn gnome_copied_files_skips_the_verb() {
        let body = "copy\nfile:///tmp/one.txt\nfile:///tmp/two.txt";
        assert_eq!(
            paths_from_uri_list(body),
            vec![PathBuf::from("/tmp/one.txt"), PathBuf::from("/tmp/two.txt")]
        );
    }

    #[test]
    fn plain_text_paths_are_not_files() {
        assert!(paths_from_uri_list("/home/me/notes.txt\nhello").is_empty());
    }

    #[test]
    fn stage_keeps_regular_files_and_reads_each_once() {
        let dir = TempDir::new();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, b"hello").expect("write");
        let staged = StagedFiles::new();
        let out = staged.stage(vec![
            file.clone(),
            dir.path().to_path_buf(),
            dir.path().join("missing.txt"),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].name, "a.txt");
        assert_eq!(out[0].size, 5);
        assert_eq!(staged.take(out[0].token), Some(file));
        assert_eq!(staged.take(out[0].token), None);
    }

    #[test]
    fn a_new_drop_retires_the_old_tokens() {
        let dir = TempDir::new();
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        std::fs::write(&a, b"a").expect("write");
        std::fs::write(&b, b"b").expect("write");
        let staged = StagedFiles::new();
        let first = staged.stage(vec![a]);
        let second = staged.stage(vec![b.clone()]);
        assert_eq!(staged.take(first[0].token), None);
        assert_ne!(first[0].token, second[0].token);
        assert_eq!(staged.take(second[0].token), Some(b));
    }

    #[test]
    fn read_capped_refuses_a_folder() {
        let dir = TempDir::new();
        assert!(read_capped(dir.path()).is_err());
    }

    #[test]
    fn stage_never_deletes_user_files_on_read_or_replacement() {
        let dir = TempDir::new();
        let a = dir.path().join("user-a.txt");
        let b = dir.path().join("user-b.txt");
        std::fs::write(&a, b"alpha").expect("write a");
        std::fs::write(&b, b"beta").expect("write b");

        let staged = StagedFiles::new();
        let first = staged.stage(vec![a.clone()]);
        let entry = staged.take_entry(first[0].token).expect("entry");
        assert!(!entry.temp_copy);
        assert_eq!(read_staged_entry(entry).expect("read"), b"alpha");
        assert!(
            a.exists(),
            "desktop user file must never be deleted on read"
        );

        let _unconsumed = staged.stage(vec![a.clone()]);
        let _next = staged.stage(vec![b.clone()]);
        assert!(
            a.exists(),
            "desktop user file must never be deleted on replace"
        );
        drop(staged);
        assert!(
            b.exists(),
            "desktop user file must never be deleted on drop"
        );
    }

    #[test]
    fn stage_temp_deletes_copy_on_read_and_replacement_and_drop() {
        let dir = TempDir::new();
        let first_copy = dir.path().join("share-1.jpg");
        let second_copy = dir.path().join("share-2.jpg");
        let third_copy = dir.path().join("share-3.jpg");
        std::fs::write(&first_copy, b"one").expect("write 1");
        std::fs::write(&second_copy, b"two").expect("write 2");
        std::fs::write(&third_copy, b"three").expect("write 3");

        let staged = StagedFiles::new();
        let first = staged.stage_temp(vec![first_copy.clone()]);
        let entry = staged.take_entry(first[0].token).expect("entry");
        assert!(entry.temp_copy);
        assert_eq!(read_staged_entry(entry).expect("read"), b"one");
        assert!(!first_copy.exists(), "temp copy must be deleted after read");

        let _unconsumed = staged.stage_temp(vec![second_copy.clone()]);
        assert!(second_copy.exists());
        let _replaced = staged.stage_temp(vec![third_copy.clone()]);
        assert!(
            !second_copy.exists(),
            "unconsumed temp copy must be deleted on replace"
        );
        assert!(third_copy.exists());

        drop(staged);
        assert!(
            !third_copy.exists(),
            "unconsumed temp copy must be deleted on drop"
        );
    }
}
