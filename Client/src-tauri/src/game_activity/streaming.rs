//! Whether a streaming or recording program (OBS Studio, Streamlabs, XSplit)
//! is running, for streamer mode's "turn on while OBS is running" setting.
//!
//! Reads the same process list as the game scan and answers only yes or no:
//! no process name, path or count crosses IPC or reaches a log.

use std::sync::atomic::AtomicBool;

use super::{file_name, platform_processes, Proc};

/// Executable file names, lower-case and without `.exe`, of the programs that
/// count. OBS is `obs64`/`obs32` on Windows and `obs` on Linux (Flatpak too).
const STREAMING_PROGRAMS: &[&str] = &[
    "obs",
    "obs64",
    "obs32",
    "streamlabs obs",
    "streamlabs desktop",
    "xsplit.core",
    "xsplit.broadcaster",
];

static CHECKING: AtomicBool = AtomicBool::new(false);

/// `true` while one of [`STREAMING_PROGRAMS`] runs. `false` when none does,
/// when the OS cannot list processes, or when a check is already running.
#[tauri::command(async)]
pub async fn streaming_app_running() -> bool {
    tauri::async_runtime::spawn_blocking(|| streaming_app_running_guarded(&CHECKING))
        .await
        .unwrap_or(false)
}

pub(super) fn streaming_app_running_guarded(flag: &AtomicBool) -> bool {
    let Some(_guard) = crate::media_activity::BusyGuard::acquire(flag) else {
        return false;
    };
    platform_processes().is_some_and(|procs| any_streaming(&procs))
}

pub(super) fn any_streaming(procs: &[Proc]) -> bool {
    procs
        .iter()
        .flat_map(|p| p.paths.iter())
        .any(|path| is_streaming_program(file_name(path)))
}

/// Whether a lower-case file name is one of [`STREAMING_PROGRAMS`].
pub(super) fn is_streaming_program(file: &str) -> bool {
    let stem = file.strip_suffix(".exe").unwrap_or(file);
    STREAMING_PROGRAMS.contains(&stem)
}
