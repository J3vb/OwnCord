/**
 * What the connected server said it supports, from the last full `ready`.
 *
 * `ready` is the only frame that carries `capabilities`, and several places
 * that are far from the socket need one answer ("does this server support
 * threads?"). A store would be reactive for nothing: every reader asks at the
 * moment it acts. The dispatcher is the only writer, per session: its cleanup
 * resets this, so a different server never inherits the previous one's
 * answer. Until a full `ready` arrives every capability reads false, and so
 * does one a server leaves out.
 *
 * Only the capabilities that follow a runtime switch (threads, forums, thread
 * follows, game and listening activity, link previews) are read here. Every
 * server of this protocol epoch supports the rest of what `ready` used to
 * advertise, so the client assumes it and no longer asks.
 */

/** The flags a full `ready` can carry that this module answers for. */
export interface ReadyCapabilityFlags {
  readonly threads?: boolean;
  readonly forums?: boolean;
  readonly thread_follows?: boolean;
  readonly game_activity?: boolean;
  readonly listening_activity?: boolean;
  readonly link_previews?: boolean;
}

/** The last full `ready`'s capabilities; null until one arrives. */
let caps: ReadyCapabilityFlags | null = null;

/**
 * The game activity switch the server last stated, from
 * `auth_ok.game_activity_policy` or the `game_activity_policy` frame; null
 * until it states one (an older server never does). It outranks
 * `caps.game_activity`, which only says what the server understood at the last
 * `ready`.
 */
let gameActivityPolicy: boolean | null = null;

/** Who wants to hear the switch change. Owners remove their own listener. */
const gameActivityPolicyListeners = new Set<(enabled: boolean) => void>();

/** Record the capabilities of a full `ready`. An absent field means false. */
export function applyReadyCapabilities(next: ReadyCapabilityFlags | undefined): void {
  caps = next ?? {};
}

/** Forget everything: the session that learned it is gone. */
export function resetServerCapabilities(): void {
  caps = null;
  gameActivityPolicy = null;
}

/** Whether a full `ready` has been applied this session. */
export function hasReceivedReady(): boolean {
  return caps !== null;
}

/**
 * Whether the server supports threads: the `thread_*` frames and `GET
 * /channels/{id}/threads`. False hides Create Thread, the header's Threads
 * button and the chip.
 */
export function threadsEnabled(): boolean {
  return caps?.threads === true;
}

/**
 * Whether the server supports forum channels: `forum_post_create` and
 * a forum's posts. False hides the Forum option in Create Channel.
 */
export function forumsEnabled(): boolean {
  return caps?.forums === true;
}

/**
 * Whether the server lets a member follow a thread: `thread_follow`,
 * `thread_follow_update` and `ready.threads`. False hides the panel's Follow
 * toggle and the sidebar's thread rows.
 */
export function threadFollowsEnabled(): boolean {
  return caps?.thread_follows === true && caps.threads === true;
}

/**
 * Whether the server carries a member's game: `activity_update`, and
 * `activity` on `presence`, `presence_batch` and `ready.activities`. False
 * sends no `activity_update` and shows no game. The server's stated switch
 * wins over the `ready` flag, but nothing is trusted before a full
 * `ready` has arrived, like every other capability.
 */
export function serverSupportsGameActivity(): boolean {
  if (caps === null) return false;
  return (gameActivityPolicy ?? caps.game_activity) === true;
}

/**
 * Whether the server carries a member's song: `listening_update`, and
 * `listening` on `presence`, `presence_batch` and `ready.listening`. The one
 * admin switch covers games and music, so the stated policy decides while it
 * is known; a server that never listed the flag (older) never supports it.
 */
export function serverSupportsListeningActivity(): boolean {
  if (caps === null || caps.listening_activity === undefined) return false;
  return (gameActivityPolicy ?? caps.listening_activity) === true;
}

/** Whether the server has stated that game activity is off. */
export function gameActivityPolicyIsOff(): boolean {
  return gameActivityPolicy === false;
}

/**
 * Record the switch the server stated. Returns whether it differs from the one
 * held before (the first statement of a session always does), and tells the
 * listeners when it does.
 */
export function applyGameActivityPolicy(enabled: boolean): boolean {
  if (gameActivityPolicy === enabled) return false;
  gameActivityPolicy = enabled;
  // A Set tolerates a listener unsubscribing itself while it is called.
  for (const listener of gameActivityPolicyListeners) listener(enabled);
  return true;
}

/** Listen for the switch changing; returns the unsubscribe. */
export function onGameActivityPolicy(listener: (enabled: boolean) => void): () => void {
  gameActivityPolicyListeners.add(listener);
  return () => {
    gameActivityPolicyListeners.delete(listener);
  };
}

/**
 * Whether the server builds link previews itself (`link_previews` and the
 * `message_link_previews` frame). False (an older server, link_previews.enabled
 * off, or no `ready` yet) keeps the local fetch.
 */
export function linkPreviewsEnabled(): boolean {
  return caps?.link_previews === true;
}
