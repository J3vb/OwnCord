// Voice remote-track surface — extracted from livekitSession.ts.
// Owns the remote-video callbacks the room event handlers fire, and the
// local/remote video stream lookups the UI polls. The stream implementations
// stay in screenShare.ts; the room is read from LiveKitSession on every call.
import { VideoQuality } from "livekit-client";
import {
  getLocalCameraStream as doGetLocalCameraStream,
  getLocalScreenshareStream as doGetLocalScreenshareStream,
  getLocalScreenshareStats as doGetLocalScreenshareStats,
} from "./screenShare";
import { parseUserId } from "./sessionState";
import { isUnencryptedPublication } from "./mediaEncryption";
import { autoPlayCameras } from "./autoPlayCameras";
import { videoFecMode } from "./videoFec";
import type { RemoteVideoCallback, RemoteVideoRemovedCallback } from "./sessionState";
import type { ShareSenderSample } from "./shareSenderStats";
import { isMusicPublication } from "@lib/voice/musicTrack";
import type { VoiceRemoteTrack, VoiceRoom } from "@lib/voice/voiceRoom";

/** One receiver sample of a remote video track (getReceiverStats plus
 *  currentBitrate), for a video tile's quality chip. */
export interface StreamSample {
  readonly frameWidth?: number;
  readonly frameHeight?: number;
  readonly framesDecoded?: number;
  /** ms */
  readonly timestamp: number;
  /** bits per second */
  readonly bitrate?: number;
  /** e.g. "video/VP8" */
  readonly codec?: string;
  readonly packetsLost?: number;
  readonly packetsReceived?: number;
  readonly framesDropped?: number;
  readonly framesReceived?: number;
  /** e.g. "ExternalDecoder", "libvpx" */
  readonly decoderImplementation?: string;
  /** Cumulative seconds frames spent in the jitter buffer. */
  readonly jitterBufferDelay?: number;
}

/** What a remote video tile shows: nothing, or its rendered device pixels
 *  (no size: the top layer, for the stream you are watching). */
export interface VideoView {
  readonly enabled: boolean;
  readonly size?: { readonly width: number; readonly height: number };
}

/** What a receiver-stats lookup needs of a subscribed remote video track. */
type StatsTrack = VoiceRemoteTrack;

/** How long a listened-to sharer's music may stay unpublished (their
 *  reconnect, or a rebuilt room) before the listen is forgotten. */
export const LISTEN_GRACE_MS = 10_000;

function streamKey(userId: number, isScreenshare: boolean): string {
  return `${userId}:${isScreenshare ? "screenshare" : "camera"}`;
}

export class RemoteTracks {
  onRemoteVideoCallback: RemoteVideoCallback | null = null;
  onRemoteVideoRemovedCallback: RemoteVideoRemovedCallback | null = null;
  /** The streams the viewer watches, as `${userId}:${type}`. */
  private readonly watched = new Set<string>();
  /** Cameras the viewer chose Stop watching for, kept until leave: with
   *  auto-play on, every other camera is watched. */
  private readonly stopped = new Set<string>();
  /** The remote streams the grid was handed a tile for, as
   *  `${userId}:${type}`, so a room swap can remove the ones that did not
   *  survive it. */
  private readonly offered = new Set<string>();

  /** Told the sorted user ids whose screen share is watched, whenever that
   *  set changes (a camera never counts). */
  onWatchingChange: ((userIds: number[]) => void) | null = null;
  /** The last set reported, to fire only on a real change. */
  private reportedWatching: readonly number[] = [];

  /** The one sharer whose music the viewer listens to. A music share is
   *  subscribed only for this user, so it survives a republish (their
   *  reconnect, or a rebuilt room) until the viewer stops or it ends for good. */
  private listening: number | null = null;
  /** Counts down from the listened-to music going unpublished; unless it is
   *  published again by then, the listen is forgotten. */
  private listenGrace: ReturnType<typeof setTimeout> | null = null;
  /** Told the user being listened to (or null) whenever that changes, so the
   *  voice store can mirror it. */
  onListeningChange: ((userId: number | null) => void) | null = null;
  /** The voice channel the session is in, recorded with a listen. */
  currentChannel: (() => number | null) | null = null;
  /** The channel the listen was taken in: a join elsewhere drops it. */
  private listenChannel: number | null = null;

  constructor(
    private readonly getRoom: () => VoiceRoom | null,
    private readonly autoPlay: () => boolean = autoPlayCameras,
  ) {}

  setOnRemoteVideo(cb: RemoteVideoCallback): void {
    this.onRemoteVideoCallback = (userId, stream, isScreenshare) => {
      this.offered.add(streamKey(userId, isScreenshare));
      cb(userId, stream, isScreenshare);
    };
  }
  setOnRemoteVideoRemoved(cb: RemoteVideoRemovedCallback): void {
    this.onRemoteVideoRemovedCallback = (userId, isScreenshare) => {
      this.offered.delete(streamKey(userId, isScreenshare));
      cb(userId, isScreenshare);
    };
  }

  clearOnRemoteVideo(): void {
    this.onRemoteVideoCallback = null;
    this.onRemoteVideoRemovedCallback = null;
  }

  getLocalCameraStream(): MediaStream | null {
    return doGetLocalCameraStream(this.getRoom());
  }

  getLocalScreenshareStream(): MediaStream | null {
    return doGetLocalScreenshareStream(this.getRoom());
  }

  /** What your screen share is sending (its own tile's readout). */
  getLocalScreenshareStats(): Promise<ShareSenderSample | null> {
    return doGetLocalScreenshareStats(this.getRoom());
  }

  /** One receiver sample of a user's camera or screen share, for the video
   *  tile's quality chip; null where the track has no receiver stats (the
   *  Linux native room renders through a canvas track). */
  async getRemoteVideoStats(
    userId: number,
    type: "camera" | "screenshare",
  ): Promise<StreamSample | null> {
    const track: StatsTrack | undefined = this.publication(userId, type)?.track;
    if (typeof track?.getReceiverStats !== "function") return null;
    const stats = await track.getReceiverStats();
    if (stats === undefined) return null;
    return {
      frameWidth: stats.frameWidth,
      frameHeight: stats.frameHeight,
      framesDecoded: stats.framesDecoded,
      timestamp: stats.timestamp,
      bitrate: track.currentBitrate,
      codec: stats.mimeType,
      packetsLost: stats.packetsLost,
      packetsReceived: stats.packetsReceived,
      framesDropped: stats.framesDropped,
      framesReceived: stats.framesReceived,
      decoderImplementation: stats.decoderImplementation,
      jitterBufferDelay: stats.jitterBufferDelay,
    };
  }

  private readonly lastViews = new WeakMap<object, string>();

  /** Ask the SFU for only what a user's stream shows: the grid tile
   *  drives the layer because adaptiveStream is off (roomLifecycle.ts). The
   *  layer is set before enabling, so a re-shown tile resumes at its own
   *  size. The repair (FEC) mode rides the same batched track update. */
  setRemoteVideoView(userId: number, type: "camera" | "screenshare", view: VideoView): void {
    const pub = this.publication(userId, type);
    // An unwatched stream is not subscribed: there is no layer to ask for.
    if (pub?.isSubscribed !== true) return;
    const normalized: VideoView =
      view.enabled && view.size !== undefined && (view.size.width <= 0 || view.size.height <= 0)
        ? { enabled: false }
        : view;
    const fec = videoFecMode();
    // i18n-exempt: internal view deduplication key, never displayed
    const sizeKey =
      normalized.size !== undefined
        ? `${normalized.size.width}x${normalized.size.height}` // i18n-exempt: dimension key
        : "high";
    const key = `${normalized.enabled ? "on" : "off"}|${normalized.enabled ? sizeKey : ""}|${fec}`; // i18n-exempt: internal cache key
    if (this.lastViews.get(pub) === key) return;
    this.lastViews.set(pub, key);
    const apply = (): void => {
      pub.setFECProtection?.(fec);
      if (normalized.size !== undefined) pub.setVideoDimensions(normalized.size);
      else if (normalized.enabled) pub.setVideoQuality(VideoQuality.HIGH);
      pub.setEnabled(normalized.enabled);
    };
    if (pub.updateViewSettings !== undefined) {
      pub.updateViewSettings(apply);
    } else {
      apply();
    }
  }

  /** Forget the cached view for `pub` (called on TrackSubscribed/Unsubscribed
   *  so a pre-subscribe view request dropped by the native host never suppresses
   *  the first real tile-size request once the track is live). */
  clearVideoViewCache(pub: object): void {
    this.lastViews.delete(pub);
  }

  /** The server's repair switch changed: ask for the new mode on every
   *  received video track now, not at its next tile change. */
  applyVideoFec(): void {
    const room = this.getRoom();
    if (room === null) return;
    const mode = videoFecMode();
    for (const participant of room.remoteParticipants.values()) {
      for (const pub of participant.trackPublications.values()) {
        if (pub.kind === "video" && pub.isSubscribed) {
          this.lastViews.delete(pub);
          pub.setFECProtection?.(mode);
        }
      }
    }
  }

  clearWatched(): void {
    this.listen(null);
    this.watched.clear();
    this.stopped.clear();
    this.offered.clear();
    this.reportWatching();
  }

  /** The user ids whose screen share is watched, sorted. */
  watchedScreenshares(): number[] {
    const ids: number[] = [];
    for (const key of this.watched) {
      const [userId, type] = key.split(":") as [string, string];
      if (type === "screenshare") ids.push(Number(userId));
    }
    return ids.toSorted((a, b) => a - b);
  }

  /** Fire onWatchingChange when the watched screen-share set changed. */
  private reportWatching(): void {
    const now = this.watchedScreenshares();
    const before = this.reportedWatching;
    if (now.length === before.length && now.every((id, i) => id === before[i])) return;
    this.reportedWatching = now;
    this.onWatchingChange?.([...now]);
  }

  /** A screen share only once watched; a camera too while auto-play is off,
   *  otherwise unless the viewer stopped it. */
  isWatched(userId: number, type: "camera" | "screenshare"): boolean {
    const key = `${userId}:${type}`;
    if (type === "camera" && this.autoPlay()) return !this.stopped.has(key);
    return this.watched.has(key);
  }

  /** Watch a user's camera or screen share (with its audio), or stop: the
   *  subscription follows. A stream not yet published is subscribed when it
   *  is (roomEventHandlers' handleTrackPublished asks isWatched). */
  watch(userId: number, type: "camera" | "screenshare", on: boolean): void {
    const key = `${userId}:${type}`;
    if (on) {
      this.watched.add(key);
      this.stopped.delete(key);
    } else {
      this.watched.delete(key);
      if (type === "camera") this.stopped.add(key);
    }
    const sources =
      type === "screenshare" ? (["screenshare", "screen_share_audio"] as const) : [type];
    for (const source of sources) {
      const pub = this.publication(userId, source);
      if (pub === undefined || (on && isUnencryptedPublication(pub))) continue;
      this.lastViews.delete(pub);
      pub.setSubscribed(on);
    }
    this.reportWatching();
  }

  /** The stream ended (unpublished, its user left, or a channel change):
   *  drop its watch, so a new one starts from the default. A screen share is
   *  unwatched as before; a camera's Stop watching is kept until leave. A
   *  camera's publication is gone or being torn down here, so there is no
   *  subscription to drop. */
  forgetWatch(userId: number, type: "camera" | "screenshare"): void {
    if (type === "screenshare") this.watch(userId, type, false);
    else this.watched.delete(`${userId}:${type}`);
    this.reportWatching();
  }

  /** Whether `userId` is the sharer whose music the viewer listens to. */
  isListening(userId: number): boolean {
    return this.listening === userId;
  }

  /** The sharer whose music the viewer listens to, or null. */
  listeningTo(): number | null {
    return this.listening;
  }

  /** Listen to `userId`'s music, or to nobody (null). One sharer at a time:
   *  the one listened to before is unsubscribed first. A music share not yet
   *  published is subscribed when it is (roomEventHandlers'
   *  handleTrackPublished asks isListening). */
  listen(userId: number | null): void {
    const before = this.listening;
    if (before === userId) return;
    // Music published without encryption is refused: there is nothing to listen to.
    const pub = userId === null ? undefined : this.musicPublication(userId);
    if (pub !== undefined && isUnencryptedPublication(pub)) return;
    this.cancelListenGrace();
    if (before !== null) this.musicPublication(before)?.setSubscribed(false);
    this.listening = userId;
    this.listenChannel = userId === null ? null : (this.currentChannel?.() ?? null);
    pub?.setSubscribed(true);
    this.onListeningChange?.(userId);
  }

  /** A join into `channelId` is starting: a listen taken in another channel
   *  is dropped; a rebuilt room of the same channel keeps it. */
  keepListenFor(channelId: number): void {
    if (this.listening !== null && this.listenChannel !== channelId) this.listen(null);
  }

  /** `userId`'s music was unpublished. A reconnect republishes it, so the
   *  listen is only forgotten once it stays gone for LISTEN_GRACE_MS while a
   *  room is live: with none (your own reconnect is still running) it stays
   *  pending, and reviewListening decides once a room is. */
  musicEnded(userId: number): void {
    if (this.listening !== userId) return;
    this.cancelListenGrace();
    this.listenGrace = setTimeout(() => {
      this.listenGrace = null;
      this.reviewListening(false);
    }, LISTEN_GRACE_MS);
  }

  /** Whether the room is connected, so a missing music share is really gone. */
  private roomLive(): boolean {
    return this.getRoom()?.state === "connected";
  }

  /** After a room swap or a resume: with a live room, a listened-to sharer
   *  whose music is not published is forgotten once the grace has run (the
   *  old room raised no unpublish). `startGrace`: begin it now. */
  reviewListening(startGrace = true): void {
    const id = this.listening;
    const pub = id === null ? undefined : this.musicPublication(id);
    // Music republished without encryption is refused, so it counts as gone.
    if (id === null || !this.roomLive() || (pub !== undefined && !isUnencryptedPublication(pub)))
      return;
    if (startGrace) {
      if (this.listenGrace === null) this.musicEnded(id);
      return;
    }
    this.listen(null);
  }

  private cancelListenGrace(): void {
    if (this.listenGrace === null) return;
    clearTimeout(this.listenGrace);
    this.listenGrace = null;
  }

  /** A user's music share publication, if the room has it. */
  private musicPublication(userId: number) {
    for (const participant of this.getRoom()?.remoteParticipants.values() ?? []) {
      if (parseUserId(participant.identity) !== userId) continue;
      for (const pub of participant.trackPublications.values()) {
        if (isMusicPublication(pub)) return pub;
      }
    }
    return undefined;
  }

  /** Forget watches whose stream the room does not publish. */
  dropUnpublishedWatches(): void {
    for (const key of this.watched) {
      const [userId, type] = key.split(":") as [string, "camera" | "screenshare"];
      if (this.publication(Number(userId), type) === undefined) this.watched.delete(key);
    }
    this.reportWatching();
  }

  /** Remove the tiles whose stream the room does not publish. A replaced
   *  room is detached before it disconnects, so it raises no unpublish for a
   *  stream that ended or a user who left while the call reconnected. */
  removeUnpublishedTiles(): void {
    for (const key of this.offered) {
      const [userId, type] = key.split(":") as [string, "camera" | "screenshare"];
      if (this.publication(Number(userId), type) !== undefined) continue;
      this.offered.delete(key);
      this.onRemoteVideoRemovedCallback?.(Number(userId), type === "screenshare");
    }
  }

  /** A user's publication of a source, or of the camera or screen share. */
  private publication(userId: number, source: "camera" | "screenshare" | "screen_share_audio") {
    const name = source === "screenshare" ? "screen_share" : source;
    for (const participant of this.getRoom()?.remoteParticipants.values() ?? []) {
      if (parseUserId(participant.identity) !== userId) continue;
      const first = participant.getTrackPublication(name);
      if (first === undefined || !isMusicPublication(first)) return first;
      // A music share carries the screen-share audio source too: look past it.
      for (const pub of participant.trackPublications.values()) {
        if (pub.source === name && !isMusicPublication(pub)) return pub;
      }
      return undefined;
    }
    return undefined;
  }
}
