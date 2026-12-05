// Shared fixtures for the message action gates and the message right-click
// menu tests: a sent message, list options with spy callbacks, a channel with
// the server's permission verdicts, and a signed-in role.
import type { MessageListOptions } from "../../src/features/messaging/MessageList";
import { authStore } from "../../src/stores/auth.store";
import { channelsStore, setRoles, type Channel } from "../../src/stores/channels.store";
import { type Message } from "../../src/stores/messages.store";
import { setConnectionStatus } from "../../src/stores/ui.store";
import { setActiveTimeout } from "../../src/features/safety/store";
import { resetAuthState } from "./storeSeeds";
import { makeChannel } from "./channelFactory";
import { makeListOptions } from "./messageListHarness";
import { resetMessagesState } from "./storeResets";

/** MANAGE_MESSAGES (see lib/types Permission). */
const MANAGE_MESSAGES = 0x10000;

export const ME = 10;
export const OTHER = 11;

export function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: 1,
    user: { id: OTHER, username: "alice", avatar: null },
    content: "hello world",
    replyTo: null,
    attachments: [],
    reactions: [],
    pinned: false,
    editedAt: null,
    deleted: false,
    timestamp: "2024-01-15T12:00:00Z",
    status: "sent",
    correlationId: null,
    errorCode: null,
    ...overrides,
  };
}

export function makeOpts(overrides: Partial<MessageListOptions> = {}): MessageListOptions {
  return makeListOptions({ currentUserId: ME, ...overrides });
}

/** What the server computes for a plain text channel: a MANAGE_MESSAGES role may delete and pin. */
function roleVerdicts(): Pick<Channel, "canDeleteOthers" | "canPin"> {
  const moderator = authStore.getState().user?.role === "moderator";
  return { canDeleteOthers: moderator, canPin: moderator };
}

/** One channel with the server's verdicts for the signed-in role; `overrides` win. */
export function setChannel(overrides: Partial<Channel> = {}): void {
  const channel = makeChannel({ ...roleVerdicts(), ...overrides });
  channelsStore.setState((prev) => ({
    ...prev,
    channels: new Map([[channel.id, channel]]),
  }));
}

/** Sign in as a plain member or as a moderator (MANAGE_MESSAGES). */
export function signInAs(role: "member" | "moderator"): void {
  setRoles([
    { id: 2, name: "moderator", color: null, permissions: MANAGE_MESSAGES },
    { id: 3, name: "member", color: null, permissions: 0 },
  ]);
  authStore.setState(() => ({
    token: "tok",
    user: { role_ids: [role === "moderator" ? 2 : 3], id: ME, username: "me", avatar: null, role },
    serverName: null,
    motd: null,
    isAuthenticated: true,
  }));
  // A role change reaches the open channels as a fresh channel_create with the new verdicts.
  channelsStore.setState((prev) => ({
    ...prev,
    channels: new Map([...prev.channels].map(([id, ch]) => [id, { ...ch, ...roleVerdicts() }])),
  }));
}

/** Back to a connected, signed-out, no-channel, not-timed-out baseline. */
export function resetGateStores(): void {
  channelsStore.setState((prev) => ({ ...prev, channels: new Map(), roles: [] }));
  resetAuthState();
  setConnectionStatus("connected");
  setActiveTimeout(null);
}

/** Flip the developer-mode preference the way Settings does. */
export function setDeveloperMode(on: boolean): void {
  localStorage.setItem("owncord:settings:developerMode", on ? "true" : "false");
  window.dispatchEvent(
    new CustomEvent("owncord:pref-change", { detail: { key: "developerMode" } }),
  );
}

/** Replace the message store with exactly `messages` in channel 1. */
export function seedMessages(messages: Message[]): void {
  resetMessagesState({ messagesByChannel: new Map([[1, messages]]) });
}
