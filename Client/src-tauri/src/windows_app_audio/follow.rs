//! Following a shared window's sound to the process that plays it.
//!
//! A capture hears a process and its direct children (see the parent module).
//! An app that shows web pages through WebView2 plays their sound one level
//! deeper: app -> WebView2's browser process -> its audio service. The audio
//! service only starts with the first sound, often after the share, so a
//! watcher looks again every second for as long as the share runs.
//!
//! One process is captured at a time: capturing the app and its web pages
//! together would double the web sound on a Windows build that counts the
//! whole tree. So a capture that hears sound stays where it is, and a silent
//! one moves only to a process that makes sound at that moment. Where Windows
//! counts the whole tree the app's own capture already hears its web pages.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use super::{Shared, STOP_POLL};

/// How often the watcher looks at what plays.
const LOOK_EVERY: Duration = Duration::from_secs(1);
/// WebView2's program, the browser process and its audio service alike.
const WEBVIEW_EXE: &str = "msedgewebview2.exe";
/// After a move that failed, this many looks pass before the next try: a try
/// holds the capture up for as long as Windows takes to refuse it.
const LOOKS_AFTER_FAILURE: u32 = 30;
/// A sample or peak at or below this (-80 dB) is silence.
pub(super) const SILENCE: f32 = 0.0001;

/// What the watcher needs to know about the running processes.
pub struct Processes<'a, E, C> {
    pub parent_of: &'a HashMap<u32, u32>,
    /// A process's lowercased program name, `None` when unreadable.
    pub exe_of: E,
    /// A process's creation time, `None` when unreadable.
    pub created: C,
    /// OwnCord's own process tree: never captured.
    pub own: &'a HashSet<u32>,
}

impl<E, C> Processes<'_, E, C>
where
    E: Fn(u32) -> Option<String>,
    C: Fn(u32) -> Option<u64>,
{
    fn is_child(&self, child: u32, parent: u32) -> bool {
        child != parent && self.parent_of.get(&child) == Some(&parent)
    }

    /// Whether `pid` is a WebView2 process that `parent` started. Both creation
    /// times must be readable, so a reused parent id never counts.
    fn is_webview_child(&self, pid: u32, parent: u32) -> bool {
        let in_order = match ((self.created)(parent), (self.created)(pid)) {
            (Some(parent_at), Some(at)) => parent_at <= at,
            _ => false,
        };
        self.is_child(pid, parent)
            && !self.own.contains(&pid)
            && (self.exe_of)(pid).as_deref() == Some(WEBVIEW_EXE)
            && in_order
    }

    /// The WebView2 browser process of the app `owner` whose child `pid` is.
    fn browser_of(&self, pid: u32, owner: u32) -> Option<u32> {
        let browser = *self.parent_of.get(&pid)?;
        (self.is_webview_child(pid, browser) && self.is_webview_child(browser, owner))
            .then_some(browser)
    }

    /// The process to capture for a window whose app is `owner`, while
    /// `current` (`owner` or an earlier answer) is captured, `hears` says
    /// whether that capture brought sound since the last look, and the
    /// processes in `playing` make sound right now.
    ///
    /// The answer is always `owner` or a WebView2 browser process it started,
    /// so an app that somebody started from the shared one is never picked.
    pub fn sound_target(&self, owner: u32, current: u32, hears: bool, playing: &[u32]) -> u32 {
        // A web engine that is gone, its id perhaps reused, is left at once.
        let gone = current != owner && !self.is_webview_child(current, owner);
        let current = if gone { owner } else { current };
        let plays = |target: u32| {
            playing
                .iter()
                .any(|&pid| pid == target || self.is_child(pid, target))
        };
        if (hears && !gone) || plays(current) {
            return current;
        }
        if plays(owner) {
            return owner;
        }
        playing
            .iter()
            .find_map(|&pid| self.browser_of(pid, owner))
            .unwrap_or(current)
    }
}

/// What the capture thread and its watcher share: the watcher asks for a move
/// and the capture thread makes it, so only one of them has a turn at a time.
pub(super) struct Followed {
    captured: AtomicU32,
    wanted: AtomicU32,
    heard: AtomicBool,
    /// Looks to skip after a failed move.
    rest: AtomicU32,
}

impl Followed {
    pub fn new(owner: u32) -> Self {
        Self {
            captured: AtomicU32::new(owner),
            wanted: AtomicU32::new(owner),
            heard: AtomicBool::new(false),
            rest: AtomicU32::new(0),
        }
    }

    /// The capture brought these samples.
    pub fn hear(&self, samples: &[f32]) {
        if samples.iter().any(|sample| sample.abs() > SILENCE) {
            self.heard.store(true, Ordering::Release);
        }
    }

    /// The process the capture thread should move to, if any.
    pub fn wanted(&self) -> Option<u32> {
        let wanted = self.wanted.load(Ordering::Acquire);
        (wanted != self.captured.load(Ordering::Acquire)).then_some(wanted)
    }

    /// The capture thread moved to `pid`.
    pub fn moved(&self, pid: u32) {
        self.heard.store(false, Ordering::Release);
        self.captured.store(pid, Ordering::Release);
    }

    /// The wanted process could not be captured: the capture stays, and a look
    /// after [`LOOKS_AFTER_FAILURE`] may ask again.
    pub fn stayed(&self) {
        self.rest.store(LOOKS_AFTER_FAILURE, Ordering::Release);
        let captured = self.captured.load(Ordering::Acquire);
        self.wanted.store(captured, Ordering::Release);
    }

    /// One look: `pick` gets the captured process and whether it brought sound
    /// since the last look, and answers which process to capture.
    fn look(&self, pick: impl FnOnce(u32, bool) -> u32) {
        if self.wanted().is_some() {
            return;
        }
        let rest = self.rest.load(Ordering::Acquire);
        if rest > 0 {
            self.rest.store(rest - 1, Ordering::Release);
            return;
        }
        let current = self.captured.load(Ordering::Acquire);
        let target = pick(current, self.heard.swap(false, Ordering::AcqRel));
        self.wanted.store(target, Ordering::Release);
    }
}

/// Look every [`LOOK_EVERY`] until the capture stops. The first look waits
/// too, so the capture had the time to bring sound.
pub(super) fn watch(followed: &Followed, shared: &Shared, mut pick: impl FnMut(u32, bool) -> u32) {
    loop {
        let mut waited = Duration::ZERO;
        while waited < LOOK_EVERY {
            if shared.stopped() {
                return;
            }
            std::thread::sleep(STOP_POLL);
            waited += STOP_POLL;
        }
        followed.look(&mut pick);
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
    /// helper 13 of the app itself. A parent has a lower id than its child, so
    /// the id doubles as the creation time.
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
        Some(if pid == BROWSER || pid == SERVICE {
            WEBVIEW_EXE.into()
        } else {
            format!("app{pid}.exe")
        })
    }

    fn born(pid: u32) -> Option<u64> {
        Some(pid.into())
    }

    fn target(current: u32, hears: bool, playing: &[u32]) -> u32 {
        Processes {
            parent_of: &tree(),
            exe_of: exe,
            created: born,
            own: &HashSet::new(),
        }
        .sound_target(APP, current, hears, playing)
    }

    #[test]
    fn a_web_page_in_the_shared_window_is_heard() {
        // What Windows captures: the process and its direct children.
        let captured = target(APP, false, &[SERVICE]);
        assert!(captured == SERVICE || tree().get(&SERVICE) == Some(&captured));
    }

    #[test]
    fn sound_that_starts_after_the_share_is_found_and_kept() {
        assert_eq!(target(APP, false, &[]), APP);
        assert_eq!(target(APP, false, &[SERVICE]), BROWSER);
        assert_eq!(target(BROWSER, true, &[SERVICE]), BROWSER);
        assert_eq!(target(BROWSER, false, &[]), BROWSER);
    }

    #[test]
    fn a_capture_that_hears_sound_stays() {
        for own_sound in [APP, HELPER] {
            assert_eq!(target(APP, true, &[own_sound, SERVICE]), APP);
            assert_eq!(target(BROWSER, true, &[own_sound, SERVICE]), BROWSER);
        }
        // Where Windows counts the whole tree the app's capture hears the page.
        assert_eq!(target(APP, true, &[SERVICE]), APP);
    }

    #[test]
    fn sound_that_starts_in_the_captured_process_is_not_left() {
        for own_sound in [APP, HELPER] {
            assert_eq!(target(APP, false, &[own_sound, SERVICE]), APP);
            assert_eq!(target(BROWSER, false, &[own_sound, SERVICE]), BROWSER);
        }
    }

    #[test]
    fn a_silent_web_page_gives_way_to_the_app_itself() {
        for own_sound in [APP, HELPER] {
            assert_eq!(target(BROWSER, false, &[own_sound]), APP);
        }
    }

    #[test]
    fn the_audible_one_of_several_web_engines_is_picked() {
        // The app has web engines 20 -> 21 and 30 -> 31.
        let parents = HashMap::from([(20, APP), (21, 20), (30, APP), (31, 30)]);
        let web = |pid: u32| (pid != APP).then(|| WEBVIEW_EXE.to_string());
        let processes = Processes {
            parent_of: &parents,
            exe_of: web,
            created: born,
            own: &HashSet::new(),
        };
        assert_eq!(processes.sound_target(APP, 20, false, &[31]), 30);
        assert_eq!(processes.sound_target(APP, 30, false, &[21]), 20);
    }

    #[test]
    fn another_apps_sound_is_never_picked() {
        assert_eq!(target(APP, false, &[1, 99]), APP);
        // Explorer 10 -> Chrome 11 -> Chrome's audio service 12, a Chrome that
        // opened a WebView2 page, and a process whose program is unreadable.
        let programs: [[Option<&str>; 2]; 4] = [
            [Some("chrome.exe"), Some("chrome.exe")],
            [Some("chrome.exe"), Some(WEBVIEW_EXE)],
            [Some(WEBVIEW_EXE), Some("player.exe")],
            [None, Some(WEBVIEW_EXE)],
        ];
        for [browser, service] in programs {
            let exe_of = |pid: u32| match pid {
                BROWSER => browser.map(String::from),
                SERVICE => service.map(String::from),
                _ => None,
            };
            let processes = Processes {
                parent_of: &tree(),
                exe_of,
                created: born,
                own: &HashSet::new(),
            };
            let picked = processes.sound_target(APP, APP, false, &[SERVICE]);
            assert_eq!(picked, APP, "{browser:?} {service:?}");
        }
    }

    #[test]
    fn a_link_that_may_be_a_reused_id_is_not_followed() {
        // The browser is older than the app, or a time cannot be read.
        for browser_born in [Some(1), None] {
            let created = |pid: u32| match pid {
                BROWSER => browser_born,
                _ => born(pid),
            };
            let processes = Processes {
                parent_of: &tree(),
                exe_of: exe,
                created,
                own: &HashSet::new(),
            };
            assert_eq!(processes.sound_target(APP, APP, false, &[SERVICE]), APP);
        }
    }

    #[test]
    fn owncords_own_processes_are_never_picked() {
        for own in [BROWSER, SERVICE] {
            let processes = Processes {
                parent_of: &tree(),
                exe_of: exe,
                created: born,
                own: &HashSet::from([own]),
            };
            assert_eq!(processes.sound_target(APP, APP, false, &[SERVICE]), APP);
        }
    }

    #[test]
    fn a_web_engine_that_went_away_is_left_even_with_sound() {
        // Browser 11's id now names OwnCord's own process, or one of another
        // app; the app's new web engine is 21 -> 22.
        let web = |pid: u32| (pid != APP).then(|| WEBVIEW_EXE.to_string());
        for (parent, own) in [(APP, HashSet::from([BROWSER])), (99, HashSet::new())] {
            let parents = HashMap::from([(APP, 1), (BROWSER, parent), (21, APP), (22, 21)]);
            let processes = Processes {
                parent_of: &parents,
                exe_of: web,
                created: born,
                own: &own,
            };
            let picked = |playing: &[u32]| processes.sound_target(APP, BROWSER, true, playing);
            assert_eq!(picked(&[22]), 21);
            assert_eq!(picked(&[BROWSER]), APP);
            assert_eq!(picked(&[]), APP);
            // As a child of the app it would be heard with the app itself.
            if parent != APP {
                assert_eq!(picked(&[BROWSER, 22]), 21);
            }
        }
    }

    #[test]
    fn a_move_is_asked_for_once_and_reported_back() {
        let followed = Followed::new(APP);
        assert_eq!(followed.wanted(), None);
        followed.look(|current, heard| {
            assert_eq!((current, heard), (APP, false));
            BROWSER
        });
        assert_eq!(followed.wanted(), Some(BROWSER));
        followed.look(|_, _| panic!("looked while a move is under way"));
        followed.moved(BROWSER);
        assert_eq!(followed.wanted(), None);
        followed.look(|current, _| {
            assert_eq!(current, BROWSER);
            current
        });
        assert_eq!(followed.wanted(), None);
    }

    #[test]
    fn a_failed_move_is_tried_again_later() {
        let followed = Followed::new(APP);
        followed.look(|_, _| BROWSER);
        followed.stayed();
        assert_eq!(followed.wanted(), None);
        for _ in 0..LOOKS_AFTER_FAILURE {
            followed.look(|_, _| panic!("looked too soon after a failure"));
        }
        followed.look(|current, _| {
            assert_eq!(current, APP);
            BROWSER
        });
        assert_eq!(followed.wanted(), Some(BROWSER));
    }

    #[test]
    fn hearing_counts_real_sound_since_the_last_look() {
        let followed = Followed::new(APP);
        let heard = || {
            let mut result = false;
            followed.look(|current, heard| {
                result = heard;
                current
            });
            result
        };
        followed.hear(&[0.0, 0.00005, -0.00005]);
        assert!(!heard());
        followed.hear(&[0.0, -0.2]);
        followed.hear(&[0.0, 0.0]);
        assert!(heard());
        assert!(!heard());
        // Sound from before a move says nothing about the new process.
        followed.look(|_, _| BROWSER);
        followed.hear(&[0.5]);
        followed.moved(BROWSER);
        assert!(!heard());
    }

    #[test]
    fn the_watcher_ends_with_the_capture() {
        let shared = Shared::new();
        let mut looks = 0;
        watch(&Followed::new(APP), &shared, |current, _| {
            looks += 1;
            shared.request_stop();
            current
        });
        assert_eq!(looks, 1);
    }
}
