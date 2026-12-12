/**
 * The posting gate: why the viewer cannot post, react or join voice right now,
 * and what a refused post, forward, poll or thread says. Every surface asks
 * here, so a new posting rule is a change to this file and the safety catalog.
 *
 * The rules that refuse any post (a timeout, the new-member wait, slow mode, a
 * mention limit) have one text for every surface. Any other code keeps its
 * surface's own wording in the tables below.
 */

import { channelsStore, isTextChatOpen } from "@stores/channels.store";
import { WsErrorCode } from "@lib/protocolTypes";
import { showToast } from "@lib/ui/toast";
import { connectText } from "../../i18n/connect";
import { forumsText } from "../../i18n/forums";
import { forwardText } from "../../i18n/forward";
import { messagingText } from "../../i18n/messaging";
import { pollCardText } from "../../i18n/pollCard";
import { pollComposerText } from "../../i18n/pollComposer";
import { safetyText } from "../../i18n/safety";
import { threadsText } from "../../i18n/threads";
import {
  newMemberWaitComposerText,
  newMemberWaitEndText,
  newMemberWaitStore,
} from "./newMemberWait";
import { safetyStore, type SafetyState } from "./store";
import { formatUntil } from "./timeText";

/** Where a refusal is shown; each keeps its own wording for the codes that are not posting rules. */
export type RefusalSurface = "forumPost" | "forward" | "pollCreate" | "pollVote" | "threadCreate";

type Text = () => string;
type Wording = Readonly<Record<string, Text>>;

/** The posting rules: one text everywhere. */
const SHARED: Wording = {
  [WsErrorCode.TIMED_OUT]: () => safetyText("refusal.TIMED_OUT"),
  [WsErrorCode.SLOW_MODE]: () => safetyText("refusal.SLOW_MODE"),
  [WsErrorCode.NEW_MEMBER_WAIT]: () => connectText("error.newMemberWait"),
  [WsErrorCode.MENTION_LIMIT]: () => connectText("error.mentionLimit"),
};

interface SurfaceWording {
  readonly codes: Wording;
  readonly other: Text;
}

const SURFACES: Readonly<Record<RefusalSurface, SurfaceWording>> = {
  forumPost: {
    codes: {
      [WsErrorCode.FORBIDDEN]: () => forumsText("error.FORBIDDEN"),
      [WsErrorCode.NOT_FOUND]: () => forumsText("error.NOT_FOUND"),
      [WsErrorCode.RATE_LIMITED]: () => forumsText("error.RATE_LIMITED"),
      [WsErrorCode.BAD_REQUEST]: () => forumsText("error.BAD_REQUEST"),
      [WsErrorCode.CONFLICT]: () => forumsText("error.CONFLICT"),
      UNCONFIRMED: () => forumsText("error.UNCONFIRMED"),
      OFFLINE: () => forumsText("error.OFFLINE"),
    },
    other: () => forumsText("error.other"),
  },
  forward: {
    codes: {
      [WsErrorCode.FORBIDDEN]: () => forwardText("reason.FORBIDDEN"),
      [WsErrorCode.NOT_FOUND]: () => forwardText("reason.NOT_FOUND"),
      [WsErrorCode.RATE_LIMITED]: () => forwardText("reason.RATE_LIMITED"),
      [WsErrorCode.ATTACHMENTS_UNAVAILABLE]: () => forwardText("reason.ATTACHMENTS_UNAVAILABLE"),
      [WsErrorCode.REQUEST_TIMEOUT]: () => forwardText("reason.REQUEST_TIMEOUT"),
      OFFLINE: () => forwardText("reason.OFFLINE"),
      NETWORK: () => forwardText("reason.NETWORK"),
      UNCONFIRMED: () => forwardText("reason.UNCONFIRMED"),
    },
    other: () => forwardText("reason.other"),
  },
  pollCreate: {
    codes: {
      [WsErrorCode.BAD_REQUEST]: () => pollComposerText("createError.BAD_REQUEST"),
      [WsErrorCode.FORBIDDEN]: () => pollComposerText("createError.FORBIDDEN"),
      [WsErrorCode.RATE_LIMITED]: () => pollComposerText("createError.RATE_LIMITED"),
      [WsErrorCode.REQUEST_TIMEOUT]: () => pollComposerText("createError.REQUEST_TIMEOUT"),
      OFFLINE: () => pollComposerText("createError.OFFLINE"),
      NETWORK: () => pollComposerText("createError.NETWORK"),
      UNCONFIRMED: () => pollComposerText("createError.UNCONFIRMED"),
    },
    other: () => pollComposerText("createError.other"),
  },
  pollVote: {
    codes: {
      [WsErrorCode.NOT_FOUND]: () => pollCardText("error.NOT_FOUND"),
      [WsErrorCode.POLL_ENDED]: () => pollCardText("error.POLL_ENDED"),
      [WsErrorCode.RATE_LIMITED]: () => pollCardText("error.RATE_LIMITED"),
      [WsErrorCode.FORBIDDEN]: () => pollCardText("error.FORBIDDEN"),
      [WsErrorCode.REQUEST_TIMEOUT]: () => pollCardText("error.REQUEST_TIMEOUT"),
      OFFLINE: () => pollCardText("error.OFFLINE"),
      NETWORK: () => pollCardText("error.NETWORK"),
      UNCONFIRMED: () => pollCardText("error.UNCONFIRMED"),
    },
    other: () => pollCardText("error.other"),
  },
  threadCreate: {
    codes: {
      [WsErrorCode.FORBIDDEN]: () => threadsText("create.error.FORBIDDEN"),
      [WsErrorCode.NOT_FOUND]: () => threadsText("create.error.NOT_FOUND"),
      [WsErrorCode.RATE_LIMITED]: () => threadsText("create.error.RATE_LIMITED"),
      [WsErrorCode.BAD_REQUEST]: () => threadsText("create.error.BAD_REQUEST"),
      UNCONFIRMED: () => threadsText("create.error.UNCONFIRMED"),
      OFFLINE: () => threadsText("create.error.OFFLINE"),
    },
    other: () => threadsText("create.error.other"),
  },
};

function lookup(table: Wording, code: string | null): Text | undefined {
  return code !== null && Object.hasOwn(table, code) ? table[code] : undefined;
}

/** The line for a refused post, forward, poll or thread: the shared text for a posting rule, else the surface's own. */
export function refusalText(code: string | null, surface: RefusalSurface): string {
  const wording = SURFACES[surface];
  return (lookup(SHARED, code) ?? lookup(wording.codes, code) ?? wording.other)();
}

/** What an action the restrictions refuse is called: joining voice or adding a reaction. */
export type RestrictedAction = "voice" | "react";

/**
 * Why the viewer's own restriction refuses `action`: a timeout, else the
 * new-member wait ending at `waitEndsAt` (server clock). Pure, so a row model
 * can call it with the snapshot it was given.
 */
export function restrictionText(
  action: RestrictedAction,
  timeout: SafetyState["timeout"],
  waitEndsAt: number | null,
): string | null {
  if (timeout !== null) {
    return safetyText(action === "voice" ? "timeout.voice" : "timeout.react", {
      time: formatUntil(timeout.expiresAt),
    });
  }
  return waitEndsAt === null ? null : newMemberWaitEndText(action, waitEndsAt);
}

/** Why Join or a reaction does nothing now (a timeout, the new-member wait), or null. */
export function actionLock(action: RestrictedAction): string | null {
  return restrictionText(
    action,
    safetyStore.getState().timeout,
    newMemberWaitStore.getState()?.endsAt ?? null,
  );
}

/** A tap the restrictions refuse: say why, never a silent no-op. True when it was refused. */
export function refuseAction(action: RestrictedAction): boolean {
  const text = actionLock(action);
  if (text === null) return false;
  showToast(text, "info");
  return true;
}

/**
 * What keeps the viewer's own composer shut in `channelId` apart from what the
 * channel says: a timeout, the new-member wait, then a voice channel whose
 * text chat is turned off. Null when none does.
 */
export function restrictionLock(channelId: number): string | null {
  const timeout = safetyStore.getState().timeout;
  if (timeout !== null) {
    return safetyText("timeout.composer", { time: formatUntil(timeout.expiresAt) });
  }
  const channel = channelsStore.getState().channels.get(channelId);
  const wait = newMemberWaitComposerText(channel?.canSend);
  if (wait !== null) return wait;
  return isTextChatOpen(channelId) ? null : safetyText("voiceChat.off");
}

/** Why the channel's own can_send keeps the viewer out: read-only announcements, else no permission. */
export function canSendLock(channelId: number): string | null {
  const channel = channelsStore.getState().channels.get(channelId);
  if (channel === undefined || channel.canSend) return null;
  return channel.type === "announcement"
    ? messagingText("composer.announcementOnly")
    : messagingText("composer.noPermission");
}

/**
 * Why the viewer cannot post in `channelId` right now: the restrictions (see
 * restrictionLock), then the channel's own can_send. Connection status and a
 * blocked DM are the caller's, as they differ per composer.
 */
export function postingLock(channelId: number): string | null {
  return restrictionLock(channelId) ?? canSendLock(channelId);
}
