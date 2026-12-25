//! The room events the webview reads: their wire shapes, the mapping from the
//! SDK's `RoomEvent`, and the task that forwards them.

use super::*;
use crate::native_voice::video::Observer;
use livekit::webrtc::native::frame_cryptor::EncryptionState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackInfo {
    pub sid: String,
    pub kind: &'static str,
    pub source: &'static str,
    /// The track's name: the one thing that tells a music share from a
    /// screen share's sound, which carry the same source.
    pub name: String,
    pub muted: bool,
    /// Whether the server reports the track end-to-end encrypted. The webview
    /// never subscribes one that is not, and neither does `forward_events`.
    pub encrypted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParticipantInfo {
    pub identity: String,
    pub tracks: Vec<TrackInfo>,
}

/// Room events forwarded to the webview, in the vocabulary the TS adapter maps
/// onto livekit-client's `RoomEvent`s.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Connected {
        participants: Vec<ParticipantInfo>,
    },
    ParticipantConnected {
        identity: String,
    },
    ParticipantDisconnected {
        identity: String,
    },
    TrackPublished {
        identity: String,
        track: TrackInfo,
    },
    TrackUnpublished {
        identity: String,
        sid: String,
    },
    TrackSubscribed {
        identity: String,
        track: TrackInfo,
    },
    TrackUnsubscribed {
        identity: String,
        sid: String,
    },
    TrackMuted {
        identity: String,
        sid: String,
        muted: bool,
    },
    ActiveSpeakers {
        identities: Vec<String>,
    },
    /// The server's grant for the local participant, once right after
    /// connect and again on every change: livekit-client's
    /// `ParticipantPermission` publish fields, with `can_publish_sources` as
    /// the protocol's `TrackSource` numbers (empty means every source). The
    /// webview gates the microphone, camera and screen share on it, as the
    /// web path does with `localParticipant.permissions`.
    Permission {
        #[serde(rename = "canPublish")]
        can_publish: bool,
        #[serde(rename = "canPublishSources")]
        can_publish_sources: Vec<i32>,
    },
    /// The input-sensitivity gate opened (speech) or closed (silence). It
    /// lights the local speaking ring, as the web path's detector does.
    VoiceGate {
        open: bool,
    },
    /// A level report from the capture, every ~50 ms while it runs: the
    /// loudest ~10 ms RMS after the input volume, and whether the voice gate
    /// is open. It drives the settings meter and automatic sensitivity, as
    /// the web path's detector reports do.
    InputLevel {
        rms: f32,
        open: bool,
    },
    EncryptionStatus {
        identity: String,
        encrypted: bool,
    },
    /// Screen capture `capture` stopped on its own after it had started:
    /// the user ended it from the desktop's sharing indicator, or the shared
    /// window went away. The webview stops the share as the web path does
    /// when a browser capture track ends.
    ScreenCaptureEnded {
        capture: u64,
    },
    /// Camera capture `capture` stopped on its own after it had started: the
    /// device was unplugged or the pipeline errored. The webview turns the
    /// camera off as the web path does when a camera track ends.
    CameraCaptureEnded {
        capture: u64,
    },
    /// The published music track was withdrawn (the server did not accept
    /// its end-to-end encryption after a reconnect). The capture stays until
    /// the webview's stop, as for a screen share that ended on its own.
    MusicShareEnded,
    Reconnecting,
    Reconnected,
    Disconnected {
        reason: String,
    },
}

pub type EventSink = Arc<dyn Fn(Event) + Send + Sync>;

pub(super) fn track_info(
    sid: String,
    kind: TrackKind,
    source: TrackSource,
    name: String,
    muted: bool,
    encryption: EncryptionType,
) -> TrackInfo {
    TrackInfo {
        sid,
        name,
        kind: match kind {
            TrackKind::Audio => "audio",
            TrackKind::Video => "video",
        },
        source: match source {
            TrackSource::Microphone => "microphone",
            TrackSource::Camera => "camera",
            TrackSource::Screenshare => "screen_share",
            TrackSource::ScreenshareAudio => "screen_share_audio",
            TrackSource::Unknown => "unknown",
        },
        muted,
        encrypted: is_encrypted(encryption),
    }
}

/// Whether a publication is end-to-end encrypted, by the same test the SDK
/// uses to attach its frame cryptor.
pub(super) fn is_encrypted(encryption: EncryptionType) -> bool {
    encryption != EncryptionType::None
}

pub(super) fn remote_pub_info(p: &RemoteTrackPublication) -> TrackInfo {
    track_info(
        p.sid().to_string(),
        p.kind(),
        p.source(),
        p.name(),
        p.is_muted(),
        p.encryption_type(),
    )
}

pub(super) fn participant_info(
    p: &RemoteParticipant,
    tracks: &[RemoteTrackPublication],
) -> ParticipantInfo {
    ParticipantInfo {
        identity: p.identity().to_string(),
        tracks: tracks.iter().map(remote_pub_info).collect(),
    }
}

/// Whether a `ScreenshareAudio` track named `name` is the music share.
pub(crate) fn is_music(name: &str) -> bool {
    name == MUSIC_TRACK_NAME
}

/// Which of the published slots a local `ScreenshareAudio` track belongs in:
/// 3 for the music share, 2 for a screen share's sound.
pub(super) fn audio_slot(name: &str) -> usize {
    if is_music(name) {
        3
    } else {
        2
    }
}

/// Empty the music slot if its live publication is `sid`; whether it was.
pub(super) fn release_music_slot(slot: &mut Option<VideoPublication>, sid: &TrackSid) -> bool {
    if slot.as_ref().is_some_and(|p| p.live == *sid) {
        *slot = None;
        return true;
    }
    false
}

/// Map an SDK room event onto the webview vocabulary; `None` drops it.
pub(super) fn map_event(ev: RoomEvent) -> Option<Event> {
    Some(match ev {
        RoomEvent::Connected {
            participants_with_tracks,
        } => Event::Connected {
            participants: participants_with_tracks
                .iter()
                .map(|(p, tracks)| participant_info(p, tracks))
                .collect(),
        },
        RoomEvent::ParticipantConnected(p) => Event::ParticipantConnected {
            identity: p.identity().to_string(),
        },
        RoomEvent::ParticipantDisconnected(p) => Event::ParticipantDisconnected {
            identity: p.identity().to_string(),
        },
        RoomEvent::TrackPublished {
            publication,
            participant,
        } => Event::TrackPublished {
            identity: participant.identity().to_string(),
            track: remote_pub_info(&publication),
        },
        RoomEvent::TrackUnpublished {
            publication,
            participant,
        } => Event::TrackUnpublished {
            identity: participant.identity().to_string(),
            sid: publication.sid().to_string(),
        },
        RoomEvent::TrackSubscribed {
            publication,
            participant,
            ..
        } => Event::TrackSubscribed {
            identity: participant.identity().to_string(),
            track: remote_pub_info(&publication),
        },
        RoomEvent::TrackUnsubscribed {
            publication,
            participant,
            ..
        } => Event::TrackUnsubscribed {
            identity: participant.identity().to_string(),
            sid: publication.sid().to_string(),
        },
        RoomEvent::TrackMuted {
            participant,
            publication,
        } => Event::TrackMuted {
            identity: participant.identity().to_string(),
            sid: publication.sid().to_string(),
            muted: true,
        },
        RoomEvent::TrackUnmuted {
            participant,
            publication,
        } => Event::TrackMuted {
            identity: participant.identity().to_string(),
            sid: publication.sid().to_string(),
            muted: false,
        },
        RoomEvent::ParticipantPermissionChanged {
            participant: Participant::Local(_),
            permission: Some(permission),
        } => permission_event(&permission),
        RoomEvent::ActiveSpeakersChanged { speakers } => Event::ActiveSpeakers {
            identities: speakers.iter().map(|s| s.identity().to_string()).collect(),
        },
        // Frame E2EE state per participant (`ParticipantEncryptionStatusChanged`
        // is the data-track flag, not this). `KeyRatcheted` never occurs with
        // a ratchet window of 0; anything but `Ok` means frames are not
        // protected or not readable.
        RoomEvent::E2eeStateChanged { participant, state } => Event::EncryptionStatus {
            identity: participant.identity().to_string(),
            encrypted: state == EncryptionState::Ok,
        },
        RoomEvent::Reconnecting => Event::Reconnecting,
        RoomEvent::Reconnected => Event::Reconnected,
        RoomEvent::Disconnected { reason } => Event::Disconnected {
            reason: format!("{reason:?}"),
        },
        _ => return None,
    })
}

/// What `forward_events` reads from, and does with, a room event. The SDK's
/// `RoomEvent` is the only production implementation: its views borrow the
/// event in place. Tests drive the same loop with events of their own, since
/// the SDK keeps its publication and participant constructors to itself.
pub(super) trait RoutedEvent: Send + Sized + 'static {
    type Republish<'a>: Republished
    where
        Self: 'a;
    type Subscription<'a>: Subscribed
    where
        Self: 'a;
    /// What sees every forwarded event before the webview does.
    type Observers: Send;

    /// The local track the SDK published again after a full reconnect.
    fn republish(&self) -> Option<Self::Republish<'_>>;
    /// A remote track this participant just subscribed to.
    fn subscription(&self) -> Option<Self::Subscription<'_>>;
    /// The server's new grant for the local participant.
    fn local_permission(&self) -> Option<&livekit_protocol::ParticipantPermission>;
    fn observe(&self, observers: &Self::Observers);
    fn into_event(self) -> Option<Event>;
}

/// A `LocalTrackRepublished` event's publication and participant.
pub(super) trait Republished {
    fn previous_sid(&self) -> &TrackSid;
    fn source(&self) -> TrackSource;
    fn name(&self) -> String;
    fn sid(&self) -> TrackSid;
    fn encrypted(&self) -> bool;
    fn identity(&self) -> String;
    /// Unpublish `sid` in a task of its own.
    fn spawn_unpublish(&self, sid: TrackSid);
    /// Watch the republished stereo audio track until its answer reads
    /// stereo (`stereo_watch.rs`), in a task of its own.
    fn watch_stereo(&self);
    /// Stop and unpublish the republished track.
    fn withdraw(&self) -> impl std::future::Future<Output = ()> + Send;
}

/// A `TrackSubscribed` event's publication and participant.
pub(super) trait Subscribed {
    fn encrypted(&self) -> bool;
    fn identity(&self) -> String;
    fn unsubscribe(&self);
}

// No test runs the SDK side of the seam (`SdkRepublish`, `SdkSubscription`
// and `RoutedEvent for RoomEvent`): the SDK keeps its event, publication and
// participant constructors private. Keep every method here a single
// forwarding call or one pattern match, so each stays checkable by eye.
pub(super) struct SdkRepublish<'a> {
    previous_sid: &'a TrackSid,
    publication: &'a LocalTrackPublication,
    participant: &'a LocalParticipant,
}

impl Republished for SdkRepublish<'_> {
    fn previous_sid(&self) -> &TrackSid {
        self.previous_sid
    }
    fn source(&self) -> TrackSource {
        self.publication.source()
    }
    fn name(&self) -> String {
        self.publication.name()
    }
    fn sid(&self) -> TrackSid {
        self.publication.sid()
    }
    fn encrypted(&self) -> bool {
        is_encrypted(self.publication.encryption_type())
    }
    fn identity(&self) -> String {
        self.participant.identity().to_string()
    }
    fn spawn_unpublish(&self, sid: TrackSid) {
        let participant = self.participant.clone();
        tokio::spawn(async move {
            if let Err(e) = participant.unpublish_track(&sid).await {
                log::warn!("[native_voice] orphan video unpublish: {e}");
            }
        });
    }
    fn watch_stereo(&self) {
        super::stereo_watch::watch_stereo(
            self.participant.clone(),
            self.sid(),
            "republished audio",
        );
    }
    fn withdraw(&self) -> impl std::future::Future<Output = ()> + Send {
        withdraw_unencrypted(self.participant, self.publication)
    }
}

pub(super) struct SdkSubscription<'a> {
    publication: &'a RemoteTrackPublication,
    participant: &'a RemoteParticipant,
}

impl Subscribed for SdkSubscription<'_> {
    fn encrypted(&self) -> bool {
        is_encrypted(self.publication.encryption_type())
    }
    fn identity(&self) -> String {
        self.participant.identity().to_string()
    }
    fn unsubscribe(&self) {
        self.publication.set_subscribed(false);
    }
}

impl RoutedEvent for RoomEvent {
    type Republish<'a> = SdkRepublish<'a>;
    type Subscription<'a> = SdkSubscription<'a>;
    type Observers = (Observer, playout::Listener);

    fn republish(&self) -> Option<SdkRepublish<'_>> {
        match self {
            RoomEvent::LocalTrackRepublished {
                previous_sid,
                publication,
                participant,
                ..
            } => Some(SdkRepublish {
                previous_sid,
                publication,
                participant,
            }),
            _ => None,
        }
    }

    fn subscription(&self) -> Option<SdkSubscription<'_>> {
        match self {
            RoomEvent::TrackSubscribed {
                publication,
                participant,
                ..
            } => Some(SdkSubscription {
                publication,
                participant,
            }),
            _ => None,
        }
    }

    fn local_permission(&self) -> Option<&livekit_protocol::ParticipantPermission> {
        match self {
            RoomEvent::ParticipantPermissionChanged {
                participant: Participant::Local(_),
                permission: Some(permission),
            } => Some(permission),
            _ => None,
        }
    }

    fn observe(&self, (frames, playout): &Self::Observers) {
        // Before the webview hears of a video track, so its frame socket
        // finds it.
        frames.observe(self);
        playout.observe(self);
    }

    fn into_event(self) -> Option<Event> {
        map_event(self)
    }
}

pub(super) async fn forward_events<E: RoutedEvent>(
    mut events: UnboundedReceiver<E>,
    on_event: EventSink,
    observers: E::Observers,
    published: [VideoSlot; 4],
    mic_withdrawn: MicWithdrawn,
) {
    while let Some(ev) = events.recv().await {
        if let Some(republished) = ev.republish() {
            let source = republished.source();
            let slot = match source {
                TrackSource::Camera => Some(&published[0]),
                TrackSource::Screenshare => Some(&published[1]),
                TrackSource::ScreenshareAudio => Some(&published[audio_slot(&republished.name())]),
                _ => None,
            };
            let orphan = slot.and_then(|slot| {
                apply_republish(
                    &mut lock(slot),
                    source,
                    republished.previous_sid(),
                    &republished.sid(),
                )
            });
            // A full reconnect republishes every track at once, the setup
            // most likely to race an answer against a track's first packets.
            if orphan.is_none()
                && slot.is_some()
                && matches!(source, TrackSource::ScreenshareAudio)
                && republished.encrypted()
            {
                republished.watch_stereo();
            }
            if let Some(sid) = orphan {
                // The video was stopped (slot emptied) or replaced while the
                // SDK was between its unpublish and publish during a full
                // reconnect: this fresh publication (a new sid) found nothing
                // to attach to, so no frames are driven for it and the webview
                // already considers it off. Unpublish it, or it lingers beside
                // the next one.
                republished.spawn_unpublish(sid);
            }
            if !republished.encrypted() {
                republished.withdraw().await;
                // Clear what the session holds for the withdrawn track, so the
                // next enable publishes a fresh one: the microphone republishes
                // on its next unmute, and a camera or screen share is ended
                // the way a capture that stops on its own is.
                let sid = republished.sid();
                let ended = match republished.source() {
                    TrackSource::Microphone => {
                        mic_withdrawn.set();
                        None
                    }
                    TrackSource::Camera => release_slot(&mut lock(&published[0]), &sid)
                        .map(|capture| Event::CameraCaptureEnded { capture }),
                    TrackSource::Screenshare => release_slot(&mut lock(&published[1]), &sid)
                        .map(|capture| Event::ScreenCaptureEnded { capture }),
                    TrackSource::ScreenshareAudio if is_music(&republished.name()) => {
                        release_music_slot(&mut lock(&published[3]), &sid)
                            .then_some(Event::MusicShareEnded)
                    }
                    // The share ends the way a stopped capture does; the
                    // webview's stop releases the capture thread.
                    TrackSource::ScreenshareAudio => release_slot(&mut lock(&published[2]), &sid)
                        .map(|capture| Event::ScreenCaptureEnded { capture }),
                    _ => None,
                };
                if let Some(ended) = ended {
                    on_event(ended);
                }
                on_event(Event::EncryptionStatus {
                    identity: republished.identity(),
                    encrypted: false,
                });
                continue;
            }
        }
        if let Some(subscribed) = ev.subscription() {
            // Only end-to-end encrypted tracks reach playout, the frame
            // socket and the webview.
            if !subscribed.encrypted() {
                subscribed.unsubscribe();
                let identity = subscribed.identity();
                log::warn!(
                    "[native_voice] refusing a track from {} published without end-to-end encryption",
                    identity.split(':').next().unwrap_or_default()
                );
                continue;
            }
        }
        if let Some(permission) = ev.local_permission() {
            if !mic_allowed(permission) {
                mic_withdrawn.set();
            }
        }
        ev.observe(&observers);
        if let Some(mapped) = ev.into_event() {
            on_event(mapped);
        }
    }
}

/// Stop and unpublish a local publication that is not end-to-end encrypted.
pub(super) async fn withdraw_unencrypted(
    participant: &LocalParticipant,
    publication: &LocalTrackPublication,
) {
    if let Some(track) = publication.track() {
        track.disable();
    }
    if let Err(e) = participant.unpublish_track(&publication.sid()).await {
        log::warn!("[native_voice] unencrypted publication unpublish: {e}");
    }
    log::error!("[native_voice] the media server did not accept end-to-end encryption for a track");
}

pub(super) fn permission_event(permission: &livekit_protocol::ParticipantPermission) -> Event {
    Event::Permission {
        can_publish: permission.can_publish,
        can_publish_sources: permission.can_publish_sources.clone(),
    }
}

/// Whether the server's grant lets this participant publish the microphone:
/// an empty source list means every source (LiveKit's rule).
pub(super) fn mic_allowed(permission: &livekit_protocol::ParticipantPermission) -> bool {
    permission.can_publish
        && (permission.can_publish_sources.is_empty()
            || permission
                .can_publish_sources
                .contains(&(livekit_protocol::TrackSource::Microphone as i32)))
}
