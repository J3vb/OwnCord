import { vi, beforeEach, afterEach } from "vitest";
import { LiveKitSession } from "../../src/features/voice/livekitSession";
import { authStore } from "@stores/auth.store";
import { channelsStore, resetChannelsStore } from "@stores/channels.store";
import { mockLoadPref, mockVoiceState, mockRoom } from "./livekitSessionMocks";
import { createDeferred } from "./deferred";

/** A roster in which the server still holds every membership. */
export const membershipHeld = { get: () => ({ has: () => true }) };

export { createDeferred };

export interface LiveKitSessionHarnessBinding {
  wired(session: LiveKitSession): void;
  currentSession(): LiveKitSession;
}

/** Registers the shared beforeEach/afterEach for the "LiveKitSession" describe. */
export function useLiveKitSessionHarness(binding: LiveKitSessionHarnessBinding): void {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockVoiceState.localMuted = false;
    mockVoiceState.localDeafened = false;
    mockVoiceState.localServerMuted = false;
    mockVoiceState.localServerDeafened = false;
    mockVoiceState.localCamera = false;
    mockVoiceState.localScreenshare = false;
    mockVoiceState.pttGated = false;
    mockVoiceState.inAfkChannel = false;
    mockVoiceState.phoneCallHold = false;
    mockVoiceState.listenOnly = false;
    mockVoiceState.currentChannelId = 1;
    mockVoiceState.voiceConfigs = new Map();
    mockVoiceState.voiceStatus = "idle";
    mockVoiceState.voiceUsers = membershipHeld;
    // The reconnect loop only retries into a channel that still exists, over a
    // chat socket that is not closed for good.
    channelsStore.setState((prev) => ({
      ...prev,
      channels: new Map([1, 5, 7, 9, 11].map((id) => [id, { id, type: "voice" } as any])),
    }));
    // Voice needs a signed-in user: the identity key that signs the announce is
    // scoped by host and user, and an unsigned announce is never sent.
    authStore.setState((prev) => ({
      ...prev,
      user: { id: 1, username: "me", role: "member", role_ids: [] } as never,
      isAuthenticated: true,
    }));
    const session = new LiveKitSession();
    session.setWsClient({
      send: vi.fn(),
      getState: () => "connected",
      ping: async () => {},
    } as any);
    // Reset mockRoom state
    mockRoom.state = "connected";
    mockRoom.remoteParticipants = new Map();
    mockRoom.localParticipant.getTrackPublication.mockReturnValue(undefined);
    mockRoom.localParticipant.trackPublications = new Map();
    mockRoom.connect.mockResolvedValue(undefined);
    mockRoom.localParticipant.setMicrophoneEnabled.mockResolvedValue(undefined);
    binding.wired(session);
  });

  afterEach(() => {
    binding.currentSession().cleanupAll();
    resetChannelsStore();
    authStore.setState((prev) => ({ ...prev, user: null, isAuthenticated: false }));
    vi.useRealTimers();
  });
}

type ReconnectInternals = {
  _state: unknown;
  attemptAutoReconnect(
    token: string,
    url: string,
    channelId: number,
    directUrl: string | undefined,
    signal: AbortSignal,
  ): Promise<void>;
};

export interface ReconnectingStateOverrides {
  readonly latestToken?: string;
  readonly lastUrl?: string;
  readonly lastDirectUrl?: string | undefined;
  readonly ac?: AbortController;
}

/** Puts `session` mid-reconnect into `channelId`, as the connection drop leaves it. */
export function enterReconnecting(
  session: LiveKitSession,
  channelId: number,
  over: ReconnectingStateOverrides = {},
): void {
  (session as unknown as ReconnectInternals)._state = {
    type: "reconnecting",
    channelId,
    latestToken: "reconnect-token",
    lastUrl: "/livekit",
    lastDirectUrl: "ws://localhost:7880",
    ac: new AbortController(),
    ...over,
  };
}

export interface ReconnectAttemptOptions {
  readonly token?: string;
  readonly url?: string;
  readonly directUrl?: string | undefined;
  readonly signal?: AbortSignal;
}

/** Starts `attemptAutoReconnect` and returns its promise without driving the timers. */
export function startReconnect(
  session: LiveKitSession,
  channelId: number,
  opts: ReconnectAttemptOptions = {},
): Promise<void> {
  return (session as unknown as ReconnectInternals).attemptAutoReconnect(
    opts.token ?? "reconnect-token",
    opts.url ?? "/livekit",
    channelId,
    "directUrl" in opts ? opts.directUrl : "ws://localhost:7880",
    opts.signal ?? new AbortController().signal,
  );
}

/** Runs one reconnect attempt through its first backoff wait to its end. */
export async function runReconnect(
  session: LiveKitSession,
  channelId: number,
  opts: ReconnectAttemptOptions = {},
): Promise<void> {
  const attempt = startReconnect(session, channelId, opts);
  await vi.advanceTimersByTimeAsync(3100);
  await attempt;
}

type WsClientArg = Parameters<LiveKitSession["setWsClient"]>[0];

/** Joins channel 1 through a socket whose `send` the caller can inspect. */
export async function joinWithWs(
  session: LiveKitSession,
): Promise<{ send: ReturnType<typeof vi.fn> }> {
  const ws = { send: vi.fn() };
  session.setWsClient(ws as unknown as WsClientArg);
  session.setServerHost("localhost:7880");
  mockRoom.connect.mockResolvedValue(undefined);
  await session.handleVoiceToken("token", "/livekit", 1, "ws://localhost:7880", true);
  return ws;
}

/** Joins channel 1 over a socket that discards what it is sent. */
export async function joinSession(
  session: LiveKitSession,
  token = "test-token",
  url = "/livekit",
): Promise<void> {
  session.setServerHost("localhost:7880");
  session.setWsClient({ send: vi.fn() } as unknown as WsClientArg);
  await session.handleVoiceToken(token, url, 1, "ws://localhost:7880", true);
}

export interface ConnectedStateOverrides {
  readonly room?: unknown;
  readonly latestToken?: string;
  readonly lastUrl?: string;
  readonly lastDirectUrl?: string | undefined;
}

/** Puts `session` in the connected state for `channelId` over `mockRoom`. */
export function enterConnected(
  session: LiveKitSession,
  channelId = 1,
  over: ConnectedStateOverrides = {},
): void {
  (session as unknown as ReconnectInternals)._state = {
    type: "connected",
    room: mockRoom,
    channelId,
    latestToken: "token",
    lastUrl: "/livekit",
    lastDirectUrl: undefined,
    ...over,
  };
}

/** Makes `loadPref` return `values` for their keys and the caller's default for the rest. */
export function stubPrefs(values: Record<string, unknown> = {}): void {
  mockLoadPref.mockImplementation((key: string, defaultVal: unknown) =>
    key in values ? values[key] : defaultVal,
  );
}

/** Routes the room's "disconnected" listener to a getter the test fires itself. */
export function captureDisconnectedHandler(): () => ((reason?: number) => void) | undefined {
  let handler: ((reason?: number) => void) | undefined;
  mockRoom.on.mockImplementation((event: string, registered: (reason?: number) => void) => {
    if (event === "disconnected") handler = registered;
    return mockRoom;
  });
  return () => handler;
}

/** What a reconnect-loop test watches and steers on its session. */
export interface LoopRig {
  /** The chat socket's state, as the session reads it. */
  wsState: string;
  readonly sendSpy: ReturnType<typeof vi.fn<(msg: { type: string }) => string | undefined>>;
  readonly errorCb: ReturnType<typeof vi.fn<(message: string) => void>>;
  readonly ac: AbortController;
}

/** Give the session a chat socket and an error callback the test can read. */
export function wireLoopRig(session: LiveKitSession): LoopRig {
  const rig: LoopRig = {
    wsState: "connected",
    sendSpy: vi.fn<(msg: { type: string }) => string | undefined>(),
    errorCb: vi.fn<(message: string) => void>(),
    ac: new AbortController(),
  };
  session.setServerHost("localhost:7880");
  session.setWsClient({
    send: rig.sendSpy,
    getState: () => rig.wsState,
    ping: async () => {},
  } as unknown as Parameters<LiveKitSession["setWsClient"]>[0]);
  session.setOnError(rig.errorCb);
  return rig;
}
