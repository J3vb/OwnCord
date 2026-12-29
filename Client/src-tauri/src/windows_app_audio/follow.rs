//! Following a shared window's sound to the process that plays it.
//!
//! A capture hears a process and its direct children (see the parent module).
//! An app that shows web pages through WebView2 plays their sound one level
//! deeper: app -> WebView2's browser process -> its audio service. The audio
//! service only starts with the first sound, often after the share, so a
//! watcher looks again every second for as long as the share runs and tells
//! the capture which process to listen to.
//!
//! One process is captured at a time. Capturing the app and its web pages
//! together would double the web sound on a Windows build that counts the
//! whole tree, so while both play the capture stays where it is.

use std::collections::{HashMap, HashSet};
use std::sync::mpsc::Sender;
use std::time::Duration;

use super::{parent_link_holds, Shared, STOP_POLL};

/// How often the watcher looks at what plays.
const SCAN_EVERY: Duration = Duration::from_secs(1);

/// The process to capture for a window whose app is `owner`, while `current`
/// (`owner` or an earlier answer) is captured and the processes in `playing`
/// have sound.
///
/// 1. `current`, while it plays: a second source never cuts off the first.
/// 2. `owner`, when it or a direct child plays.
/// 3. A direct child of `owner` whose own child plays and runs the same
///    program: a web engine's browser process and its audio service. The same
///    program is asked for so that an app somebody started from the shared one
///    (a terminal, a launcher) stays out of the share.
/// 4. `current`, when nothing of the app plays.
///
/// `exe_of` names a process's program and `created` its creation time, both
/// `None` when unreadable. Nothing in `own` (OwnCord's own tree) is an answer.
pub fn sound_target(
    owner: u32,
    current: u32,
    playing: &[u32],
    parent_of: &HashMap<u32, u32>,
    exe_of: impl Fn(u32) -> Option<String>,
    created: impl Fn(u32) -> Option<u64>,
    own: &HashSet<u32>,
) -> u32 {
    let parent = |pid: u32| {
        parent_of
            .get(&pid)
            .copied()
            .filter(|&up| up != 0 && up != pid && parent_link_holds(pid, up, &created))
    };
    let heard_from = |target: u32| {
        playing
            .iter()
            .any(|&pid| pid == target || parent(pid) == Some(target))
    };
    if heard_from(current) {
        return current;
    }
    if heard_from(owner) {
        return owner;
    }
    let engine = |pid: u32| {
        let browser = parent(pid)?;
        let program = exe_of(pid)?;
        (parent(browser) == Some(owner)
            && !own.contains(&browser)
            && !own.contains(&pid)
            && exe_of(browser)? == program)
            .then_some(browser)
    };
    playing
        .iter()
        .find_map(|&pid| engine(pid))
        .unwrap_or(current)
}

/// Ask `pick` (given the process captured now) every [`SCAN_EVERY`] and send
/// each change, until the capture stops or no longer listens.
pub(super) fn follow(
    owner: u32,
    shared: &Shared,
    targets: &Sender<u32>,
    mut pick: impl FnMut(u32) -> u32,
) {
    let mut current = owner;
    while !shared.stopped() {
        let target = pick(current);
        if target != current {
            if targets.send(target).is_err() {
                return;
            }
            current = target;
        }
        let mut waited = Duration::ZERO;
        while waited < SCAN_EVERY && !shared.stopped() {
            std::thread::sleep(STOP_POLL);
            waited += STOP_POLL;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: u32 = 10;
    const BROWSER: u32 = 11;
    const SERVICE: u32 = 12;
    const HELPER: u32 = 13;

    /// Explorer 1 -> app 10 -> WebView2 browser 11 -> audio service 12, and a
    /// helper 13 of the app itself.
    fn tree() -> HashMap<u32, u32> {
        HashMap::from([
            (1, 0),
            (APP, 1),
            (BROWSER, APP),
            (SERVICE, BROWSER),
            (HELPER, APP),
        ])
    }

    fn exe(pid: u32) -> Option<String> {
        let name = match pid {
            BROWSER | SERVICE => "msedgewebview2.exe",
            APP => "app.exe",
            _ => return None,
        };
        Some(name.into())
    }

    fn unknown(_: u32) -> Option<u64> {
        None
    }

    fn target(current: u32, playing: &[u32]) -> u32 {
        sound_target(
            APP,
            current,
            playing,
            &tree(),
            exe,
            unknown,
            &HashSet::new(),
        )
    }

    /// What Windows captures for a target: the process and its direct children.
    fn captured(target: u32, pid: u32) -> bool {
        pid == target || tree().get(&pid) == Some(&target)
    }

    #[test]
    fn a_web_page_in_the_shared_window_is_heard() {
        assert!(captured(target(APP, &[SERVICE]), SERVICE));
    }

    #[test]
    fn sound_that_starts_after_the_share_is_found_and_kept() {
        assert_eq!(target(APP, &[]), APP);
        assert_eq!(target(APP, &[SERVICE]), BROWSER);
        assert_eq!(target(BROWSER, &[]), BROWSER);
    }

    #[test]
    fn a_second_source_does_not_cut_off_the_first() {
        for own_sound in [APP, HELPER] {
            assert_eq!(target(APP, &[SERVICE, own_sound]), APP);
            assert_eq!(target(BROWSER, &[own_sound, SERVICE]), BROWSER);
            assert_eq!(target(BROWSER, &[own_sound]), APP);
        }
    }

    #[test]
    fn another_apps_sound_is_never_picked() {
        assert_eq!(target(APP, &[1, 99]), APP);
        // A terminal 10 -> shell 11 -> music player 12.
        let started = |pid: u32| Some(format!("{pid}.exe"));
        let picked = |exe_of: &dyn Fn(u32) -> Option<String>| {
            sound_target(
                APP,
                APP,
                &[SERVICE],
                &tree(),
                exe_of,
                unknown,
                &HashSet::new(),
            )
        };
        assert_eq!(picked(&started), APP);
        assert_eq!(picked(&|_| None), APP);
    }

    #[test]
    fn a_reused_parent_id_is_not_followed() {
        // The browser 11 is older than the app 10: its real parent is gone.
        let created = |pid: u32| Some(if pid == APP { 50 } else { 20 });
        let picked = sound_target(APP, APP, &[SERVICE], &tree(), exe, created, &HashSet::new());
        assert_eq!(picked, APP);
    }

    #[test]
    fn owncords_own_processes_are_never_picked() {
        for own in [BROWSER, SERVICE] {
            let own = HashSet::from([own]);
            let picked = sound_target(APP, APP, &[SERVICE], &tree(), exe, unknown, &own);
            assert_eq!(picked, APP);
        }
    }

    #[test]
    fn the_watcher_sends_changes_only_and_ends_with_the_capture() {
        let shared = Shared::new();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut seen = Vec::new();
        follow(APP, &shared, &tx, |current| {
            seen.push(current);
            if seen.len() == 2 {
                shared.request_stop();
            }
            BROWSER
        });
        assert_eq!(seen, [APP, BROWSER]);
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [BROWSER]);
    }

    #[test]
    fn the_watcher_ends_when_the_capture_stops_listening() {
        let shared = Shared::new();
        let (tx, rx) = std::sync::mpsc::channel();
        drop(rx);
        let mut scans = 0;
        follow(APP, &shared, &tx, |_| {
            scans += 1;
            BROWSER
        });
        assert_eq!(scans, 1);
    }
}
