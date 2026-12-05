//! The scan slot: a scan that starts while another one runs answers at once.

use std::sync::atomic::{AtomicBool, Ordering};

use super::{detect_game_guarded, list_running_programs_guarded, ScanRefused};

#[test]
fn overlapping_scans_answer_at_once_while_one_is_running() {
    let busy = AtomicBool::new(true);
    assert_eq!(detect_game_guarded(&busy, None), Err(ScanRefused::Busy));
    assert!(list_running_programs_guarded(&busy).is_empty());
    assert!(
        busy.load(Ordering::SeqCst),
        "a refused scan leaves the flag held"
    );

    let idle = AtomicBool::new(false);
    let _ = list_running_programs_guarded(&idle);
    assert!(detect_game_guarded(&idle, None).is_ok());
    assert!(
        !idle.load(Ordering::SeqCst),
        "the flag is released after a scan"
    );
}

#[test]
fn a_refused_scan_reaches_the_webview_as_busy() {
    assert_eq!(
        serde_json::to_value(ScanRefused::Busy).ok(),
        Some(serde_json::json!("busy"))
    );
}
