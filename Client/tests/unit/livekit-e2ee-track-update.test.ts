import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Encryption_Type, ExternalE2EEKeyProvider, Room } from "livekit-client";

// The installed livekit-client, patched in patches/livekit-client+2.26.3.patch.
// A participant update re-sends each subscribed track's encryption state to the
// E2EE worker. The patch keeps a track the worker set up as encrypted on the
// decrypting path: an update may turn decryption on, never off.
type Posted = { kind: string; data: Record<string, unknown> };
type FakeTrack = { mediaStreamID: string; receiver: Record<string, string>; setMuted(): void };
type RoomInternals = {
  handleParticipantUpdates(infos: PeerInfo[]): void;
  remoteParticipants: Map<
    string,
    { trackPublications: Map<string, { isEncrypted: boolean; track?: FakeTrack }> }
  >;
};

// The wire shape of a participant update with one microphone track (protocol
// TrackType.AUDIO = 0, TrackSource.MICROPHONE = 2, ParticipantInfo.State.ACTIVE = 2).
type PeerInfo = ReturnType<typeof peerInfo>;
function peerInfo(version: number, encryption: Encryption_Type) {
  return {
    sid: "PA_1",
    identity: "user-1:peer",
    state: 2,
    version,
    tracks: [{ sid: "TR_1", type: 0, source: 2, encryption }],
    dataTracks: [],
  };
}

function subscribedPeer(first: Encryption_Type) {
  const posted: Posted[] = [];
  const worker = {
    onmessage: null,
    onerror: null,
    postMessage: (m: Posted) => posted.push(m),
    terminate() {},
  };
  const room = new Room({
    e2ee: { keyProvider: new ExternalE2EEKeyProvider(), worker: worker as unknown as Worker },
  }) as unknown as RoomInternals;
  room.handleParticipantUpdates([peerInfo(1, first)]);
  const pub = room.remoteParticipants.get("user-1:peer")!.trackPublications.get("TR_1")!;
  // A subscribed track whose receiver the E2EE manager set up.
  pub.track = { mediaStreamID: "m1", receiver: { lk_e2ee_track_id: "m1" }, setMuted() {} };
  posted.length = 0;
  const setEncrypted = () => posted.filter((m) => m.kind === "setEncrypted").map((m) => m.data);
  return { room, pub, setEncrypted };
}

describe("livekit E2EE track encryption updates", () => {
  // jsdom has no WebRTC; this is the global livekit feature-detects E2EE by.
  beforeEach(() => vi.stubGlobal("RTCRtpScriptTransform", class {}));
  afterEach(() => vi.unstubAllGlobals());

  it("keeps decrypting a subscribed track that an update reports as unencrypted", () => {
    const { room, pub, setEncrypted } = subscribedPeer(Encryption_Type.GCM);
    room.handleParticipantUpdates([peerInfo(2, Encryption_Type.NONE)]);
    expect(pub.isEncrypted).toBe(false);
    expect(setEncrypted()).toEqual([]);
  });

  it("still tells the worker when an update reports a track as encrypted", () => {
    const { room, pub, setEncrypted } = subscribedPeer(Encryption_Type.NONE);
    room.handleParticipantUpdates([peerInfo(2, Encryption_Type.GCM)]);
    expect(pub.isEncrypted).toBe(true);
    expect(setEncrypted()).toEqual([
      { participantIdentity: "user-1:peer", trackId: "m1", encrypted: true },
    ]);
  });
});
