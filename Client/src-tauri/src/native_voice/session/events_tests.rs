//! `forward_events` driven over a channel of fake room events: what reaches
//! the observers and the webview, and what is withdrawn, released or
//! unpublished, for each kind of event the loop routes.
use super::events::{
    forward_events, permission_event, track_info, Republished, RoutedEvent, Subscribed,
};
use super::tests::{permission, sid};
use super::*;
use livekit_protocol as proto;

/// What `forward_events` did to the fake events' publications and observers,
/// in order.
#[derive(Clone, Default)]
struct Calls(Arc<Mutex<Vec<String>>>);

impl Calls {
    fn push(&self, call: String) {
        lock(&self.0).push(call);
    }
    fn all(&self) -> Vec<String> {
        lock(&self.0).clone()
    }
}

struct FakeRepublish {
    previous: &'static str,
    sid: &'static str,
    source: TrackSource,
    name: &'static str,
    encrypted: bool,
}

/// The room events `forward_events` routes, without a room: the SDK keeps its
/// publication and participant constructors private.
enum FakeEvent {
    Republish(FakeRepublish, Calls),
    Subscribed {
        sid: &'static str,
        encrypted: bool,
        calls: Calls,
    },
    LocalPermission(proto::ParticipantPermission),
}

impl FakeEvent {
    fn label(&self) -> String {
        match self {
            FakeEvent::Republish(r, _) => format!("republish {}", r.sid),
            FakeEvent::Subscribed { sid, .. } => format!("subscribed {sid}"),
            FakeEvent::LocalPermission(_) => "permission".into(),
        }
    }
}

struct RepublishView<'a>(&'a FakeRepublish, &'a Calls, TrackSid);

impl Republished for RepublishView<'_> {
    fn previous_sid(&self) -> &TrackSid {
        &self.2
    }
    fn source(&self) -> TrackSource {
        self.0.source
    }
    fn name(&self) -> String {
        self.0.name.to_string()
    }
    fn sid(&self) -> TrackSid {
        sid(self.0.sid)
    }
    fn encrypted(&self) -> bool {
        self.0.encrypted
    }
    fn identity(&self) -> String {
        "me:device".into()
    }
    fn spawn_unpublish(&self, sid: TrackSid) {
        self.1.push(format!("unpublish {sid}"));
    }
    fn watch_stereo(&self) {
        self.1.push(format!("watch stereo {}", self.0.sid));
    }
    // The real one disables the track and unpublishes it; that is SDK work,
    // so the fake only records the request.
    async fn withdraw(&self) {
        self.1.push(format!("withdraw {}", self.0.sid));
    }
}

struct SubscriptionView<'a>(&'a str, bool, &'a Calls);

impl Subscribed for SubscriptionView<'_> {
    fn encrypted(&self) -> bool {
        self.1
    }
    fn identity(&self) -> String {
        "peer:device".into()
    }
    fn unsubscribe(&self) {
        self.2.push(format!("set_subscribed(false) {}", self.0));
    }
}

impl RoutedEvent for FakeEvent {
    type Republish<'a> = RepublishView<'a>;
    type Subscription<'a> = SubscriptionView<'a>;
    type Observers = Calls;

    fn republish(&self) -> Option<RepublishView<'_>> {
        match self {
            FakeEvent::Republish(r, calls) => Some(RepublishView(r, calls, sid(r.previous))),
            _ => None,
        }
    }
    fn subscription(&self) -> Option<SubscriptionView<'_>> {
        match self {
            FakeEvent::Subscribed {
                sid,
                encrypted,
                calls,
            } => Some(SubscriptionView(sid, *encrypted, calls)),
            _ => None,
        }
    }
    fn local_permission(&self) -> Option<&proto::ParticipantPermission> {
        match self {
            FakeEvent::LocalPermission(p) => Some(p),
            _ => None,
        }
    }
    fn observe(&self, observers: &Calls) {
        observers.push(format!("observe {}", self.label()));
    }
    // As `map_event`: a local republish is never forwarded as such.
    fn into_event(self) -> Option<Event> {
        match self {
            FakeEvent::Republish(..) => None,
            FakeEvent::Subscribed { sid, encrypted, .. } => Some(Event::TrackSubscribed {
                identity: "peer:device".into(),
                track: track_info(
                    sid.into(),
                    TrackKind::Video,
                    TrackSource::Camera,
                    String::new(),
                    false,
                    if encrypted {
                        EncryptionType::Gcm
                    } else {
                        EncryptionType::None
                    },
                ),
            }),
            FakeEvent::LocalPermission(p) => Some(permission_event(&p)),
        }
    }
}

/// Everything one run of the real event loop produced.
struct Forwarded {
    events: Vec<Event>,
    observed: Vec<String>,
}

/// Run `forward_events` over `events` until the channel closes.
async fn forward(
    events: Vec<FakeEvent>,
    published: [VideoSlot; 4],
    mic_withdrawn: MicWithdrawn,
) -> Forwarded {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    for ev in events {
        tx.send(ev)
            .unwrap_or_else(|_| panic!("the loop's receiver is open"));
    }
    drop(tx);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let observers = Calls::default();
    forward_events(
        rx,
        Arc::new(move |event| lock(&sink).push(event)),
        observers.clone(),
        published,
        mic_withdrawn,
    )
    .await;
    let events = lock(&seen).clone();
    Forwarded {
        events,
        observed: observers.all(),
    }
}

fn slots() -> [VideoSlot; 4] {
    Default::default()
}

fn republish(
    previous: &'static str,
    sid: &'static str,
    source: TrackSource,
    encrypted: bool,
    calls: &Calls,
) -> FakeEvent {
    let name = match source {
        TrackSource::ScreenshareAudio => "screen_share_audio",
        _ => "",
    };
    republish_named(previous, sid, source, name, encrypted, calls)
}

fn republish_named(
    previous: &'static str,
    sid: &'static str,
    source: TrackSource,
    name: &'static str,
    encrypted: bool,
    calls: &Calls,
) -> FakeEvent {
    FakeEvent::Republish(
        FakeRepublish {
            previous,
            sid,
            source,
            name,
            encrypted,
        },
        calls.clone(),
    )
}

#[tokio::test]
async fn an_unencrypted_remote_track_is_unsubscribed_and_reaches_no_one() {
    let calls = Calls::default();
    let out = forward(
        vec![
            FakeEvent::Subscribed {
                sid: "TR_plain",
                encrypted: false,
                calls: calls.clone(),
            },
            FakeEvent::Subscribed {
                sid: "TR_sealed",
                encrypted: true,
                calls: calls.clone(),
            },
        ],
        slots(),
        MicWithdrawn::default(),
    )
    .await;
    assert_eq!(calls.all(), vec!["set_subscribed(false) TR_plain"]);
    // The encrypted track behind it shows the loop does deliver: only it
    // reaches the frame and playout observers and the webview.
    assert_eq!(out.observed, vec!["observe subscribed TR_sealed"]);
    assert_eq!(out.events.len(), 1);
    assert!(matches!(
        &out.events[0],
        Event::TrackSubscribed { track, .. } if track.sid == "TR_sealed" && track.encrypted
    ));
}

#[tokio::test]
async fn an_unencrypted_camera_republish_asks_to_withdraw_it_and_ends_the_camera() {
    let calls = Calls::default();
    let published = slots();
    *lock(&published[0]) = Some(VideoPublication::of_capture(sid("TR_cam1"), Some(7)));
    let out = forward(
        vec![republish(
            "TR_cam1",
            "TR_cam2",
            TrackSource::Camera,
            false,
            &calls,
        )],
        published.clone(),
        MicWithdrawn::default(),
    )
    .await;
    assert_eq!(calls.all(), vec!["withdraw TR_cam2"]);
    assert!(lock(&published[0]).is_none(), "the camera slot is released");
    assert!(
        out.observed.is_empty(),
        "no observer sees the withdrawn track"
    );
    assert_eq!(out.events.len(), 2);
    assert!(matches!(
        out.events[0],
        Event::CameraCaptureEnded { capture: 7 }
    ));
    assert!(matches!(
        &out.events[1],
        Event::EncryptionStatus { identity, encrypted: false } if identity == "me:device"
    ));
}

#[tokio::test]
async fn an_unencrypted_microphone_republish_marks_the_microphone_withdrawn() {
    let calls = Calls::default();
    let mic_withdrawn = MicWithdrawn::default();
    let out = forward(
        vec![republish(
            "TR_mic1",
            "TR_mic2",
            TrackSource::Microphone,
            false,
            &calls,
        )],
        slots(),
        mic_withdrawn.clone(),
    )
    .await;
    assert!(mic_withdrawn.take());
    assert_eq!(calls.all(), vec!["withdraw TR_mic2"]);
    assert!(out.observed.is_empty());
    assert_eq!(out.events.len(), 1);
    assert!(matches!(
        out.events[0],
        Event::EncryptionStatus {
            encrypted: false,
            ..
        }
    ));

    // An encrypted one changes nothing and passes on as usual.
    let before = calls.all();
    let out = forward(
        vec![republish(
            "TR_mic2",
            "TR_mic3",
            TrackSource::Microphone,
            true,
            &calls,
        )],
        slots(),
        mic_withdrawn.clone(),
    )
    .await;
    assert!(!mic_withdrawn.take());
    assert_eq!(calls.all(), before, "nothing is withdrawn or unpublished");
    assert!(!out.observed.is_empty(), "the observers see it");
    assert!(out.events.is_empty());
}

/// The publications the share tests start from: the screen video in slot 1
/// and its sound in slot 2, both of capture 3, and the music in slot 3.
fn shared_slots() -> [VideoSlot; 4] {
    let published = slots();
    *lock(&published[1]) = Some(VideoPublication::of_capture(sid("TR_scr1"), Some(3)));
    *lock(&published[2]) = Some(VideoPublication::of_capture(sid("TR_snd1"), Some(3)));
    *lock(&published[3]) = Some(VideoPublication::new(sid("TR_mus1")));
    published
}

/// A share republish, the slot it empties, and whether an event is the one
/// that ends that share.
type ShareCase = (FakeEvent, usize, fn(&Event) -> bool);

#[tokio::test]
async fn an_unencrypted_share_republish_asks_to_withdraw_it_and_ends_only_its_share() {
    let cases: [ShareCase; 3] = [
        (
            republish(
                "TR_scr1",
                "TR_scr2",
                TrackSource::Screenshare,
                false,
                &Calls::default(),
            ),
            1,
            |e| matches!(e, Event::ScreenCaptureEnded { capture: 3 }),
        ),
        (
            republish(
                "TR_snd1",
                "TR_snd2",
                TrackSource::ScreenshareAudio,
                false,
                &Calls::default(),
            ),
            2,
            |e| matches!(e, Event::ScreenCaptureEnded { capture: 3 }),
        ),
        (
            republish_named(
                "TR_mus1",
                "TR_mus2",
                TrackSource::ScreenshareAudio,
                MUSIC_TRACK_NAME,
                false,
                &Calls::default(),
            ),
            3,
            |e| matches!(e, Event::MusicShareEnded),
        ),
    ];
    for (event, emptied, ends) in cases {
        let FakeEvent::Republish(ref r, ref calls) = event else {
            unreachable!("every case is a republish");
        };
        let (new_sid, calls) = (r.sid, calls.clone());
        let published = shared_slots();
        let out = forward(vec![event], published.clone(), MicWithdrawn::default()).await;
        // The republish found its own slot (a wrong one would orphan it).
        assert_eq!(calls.all(), vec![format!("withdraw {new_sid}")]);
        for (i, slot) in published.iter().enumerate().skip(1) {
            assert_eq!(
                lock(slot).is_none(),
                i == emptied,
                "{new_sid} releases slot {emptied} only, not {i}"
            );
        }
        assert!(out.observed.is_empty());
        assert_eq!(out.events.len(), 2, "{new_sid}");
        assert!(ends(&out.events[0]), "{new_sid}: {:?}", out.events[0]);
        assert!(matches!(
            out.events[1],
            Event::EncryptionStatus {
                encrypted: false,
                ..
            }
        ));
    }
}

#[tokio::test]
async fn an_unencrypted_orphan_republish_is_unpublished_and_asked_to_withdraw() {
    let calls = Calls::default();
    // The camera was stopped before its republish arrived.
    let out = forward(
        vec![republish(
            "TR_cam1",
            "TR_cam2",
            TrackSource::Camera,
            false,
            &calls,
        )],
        slots(),
        MicWithdrawn::default(),
    )
    .await;
    assert_eq!(calls.all(), vec!["unpublish TR_cam2", "withdraw TR_cam2"]);
    assert!(out.observed.is_empty());
    // No capture to end, only the encryption status.
    assert_eq!(out.events.len(), 1);
    assert!(matches!(
        out.events[0],
        Event::EncryptionStatus {
            encrypted: false,
            ..
        }
    ));
}

#[tokio::test]
async fn a_grant_without_the_microphone_marks_it_withdrawn_and_still_reaches_the_webview() {
    let mic_withdrawn = MicWithdrawn::default();
    let out = forward(
        vec![FakeEvent::LocalPermission(permission(
            true,
            &[proto::TrackSource::Camera],
        ))],
        slots(),
        mic_withdrawn.clone(),
    )
    .await;
    assert!(mic_withdrawn.take());
    assert_eq!(out.observed, vec!["observe permission"]);
    assert!(matches!(
        &out.events[..],
        [Event::Permission {
            can_publish: true,
            ..
        }]
    ));

    for allowed in [
        permission(true, &[]),
        permission(true, &[proto::TrackSource::Microphone]),
    ] {
        let out = forward(
            vec![FakeEvent::LocalPermission(allowed)],
            slots(),
            mic_withdrawn.clone(),
        )
        .await;
        assert!(
            !mic_withdrawn.take(),
            "the grant still covers the microphone"
        );
        assert_eq!(out.events.len(), 1);
    }
    forward(
        vec![FakeEvent::LocalPermission(permission(false, &[]))],
        slots(),
        mic_withdrawn.clone(),
    )
    .await;
    assert!(mic_withdrawn.take(), "no publishing at all");
}

#[tokio::test]
async fn a_republish_into_an_emptied_video_slot_unpublishes_the_new_sid() {
    let calls = Calls::default();
    let published = slots();
    let out = forward(
        vec![
            republish("TR_cam1", "TR_cam2", TrackSource::Camera, true, &calls),
            republish("TR_scr1", "TR_scr2", TrackSource::Screenshare, true, &calls),
            republish(
                "TR_aud1",
                "TR_aud2",
                TrackSource::ScreenshareAudio,
                true,
                &calls,
            ),
        ],
        published.clone(),
        MicWithdrawn::default(),
    )
    .await;
    assert_eq!(
        calls.all(),
        vec![
            "unpublish TR_cam2",
            "unpublish TR_scr2",
            "unpublish TR_aud2"
        ]
    );
    assert!(published.iter().all(|slot| lock(slot).is_none()));
    // An encrypted republish still passes on to the observers.
    assert_eq!(out.observed.len(), 3);
    assert!(out.events.is_empty());
}

#[tokio::test]
async fn a_republish_continuing_a_live_slot_adopts_the_new_sid() {
    let calls = Calls::default();
    let published = slots();
    *lock(&published[1]) = Some(VideoPublication::of_capture(sid("TR_scr1"), Some(3)));
    forward(
        vec![republish(
            "TR_scr1",
            "TR_scr2",
            TrackSource::Screenshare,
            true,
            &calls,
        )],
        published.clone(),
        MicWithdrawn::default(),
    )
    .await;
    assert!(calls.all().is_empty(), "nothing is unpublished");
    let slot = lock(&published[1]);
    let live = slot.as_ref().expect("the share stays published");
    assert_eq!(live.live, sid("TR_scr2"));
    assert_eq!(live.issued, "TR_scr1");
}

#[tokio::test]
async fn a_republished_stereo_slot_is_watched_and_a_video_slot_is_not() {
    let calls = Calls::default();
    let published = slots();
    *lock(&published[1]) = Some(VideoPublication::of_capture(sid("TR_scr1"), Some(3)));
    *lock(&published[2]) = Some(VideoPublication::of_capture(sid("TR_aud1"), Some(3)));
    forward(
        vec![
            republish("TR_scr1", "TR_scr2", TrackSource::Screenshare, true, &calls),
            republish(
                "TR_aud1",
                "TR_aud2",
                TrackSource::ScreenshareAudio,
                true,
                &calls,
            ),
        ],
        published.clone(),
        MicWithdrawn::default(),
    )
    .await;
    assert_eq!(calls.all(), vec!["watch stereo TR_aud2"]);
    assert_eq!(
        lock(&published[2]).as_ref().map(|p| p.live.clone()),
        Some(sid("TR_aud2"))
    );
}

#[tokio::test]
async fn an_orphan_or_unencrypted_audio_republish_starts_no_watch() {
    let calls = Calls::default();
    forward(
        vec![
            republish(
                "TR_gone",
                "TR_new",
                TrackSource::ScreenshareAudio,
                true,
                &calls,
            ),
            republish(
                "TR_old",
                "TR_plain",
                TrackSource::ScreenshareAudio,
                false,
                &calls,
            ),
        ],
        slots(),
        MicWithdrawn::default(),
    )
    .await;
    assert!(
        calls.all().iter().all(|c| !c.starts_with("watch stereo")),
        "{:?}",
        calls.all()
    );
}
