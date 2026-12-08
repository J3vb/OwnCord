//! Streamer mode's OBS check: which programs count, and the busy slot.

use std::sync::atomic::{AtomicBool, Ordering};

use super::streaming::{any_streaming, is_streaming_program, streaming_app_running_guarded};
use super::tests::proc_at;

#[test]
fn obs_streamlabs_and_xsplit_count_on_both_systems() {
    for file in [
        "obs64.exe",
        "obs32.exe",
        "obs",
        "streamlabs obs.exe",
        "streamlabs desktop.exe",
        "xsplit.core.exe",
        "xsplit.broadcaster.exe",
    ] {
        assert!(is_streaming_program(file), "{file} should count");
    }
}

#[test]
fn similar_names_do_not_count() {
    for file in [
        "obsidian.exe",
        "obs-browser-page.exe",
        "robs.exe",
        "obs64.dll",
        "mobs",
    ] {
        assert!(!is_streaming_program(file), "{file} should not count");
    }
}

#[test]
fn a_running_obs_is_found_among_other_programs() {
    let procs = [
        proc_at(r"C:\Games\Zed\Zed.exe", 1),
        proc_at(r"C:\Program Files\obs-studio\bin\64bit\obs64.exe", 2),
    ];
    assert!(any_streaming(&procs));
    assert!(!any_streaming(&procs[..1]));
    assert!(any_streaming(&[proc_at("/usr/bin/obs", 3)]));
}

#[test]
fn a_check_that_starts_while_one_runs_answers_no_and_keeps_the_slot() {
    let busy = AtomicBool::new(true);
    assert!(!streaming_app_running_guarded(&busy));
    assert!(busy.load(Ordering::SeqCst));

    let idle = AtomicBool::new(false);
    let _ = streaming_app_running_guarded(&idle);
    assert!(
        !idle.load(Ordering::SeqCst),
        "the slot is released after a check"
    );
}
