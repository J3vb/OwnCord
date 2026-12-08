/**
 * Notification service — fires desktop notifications, flashes taskbar,
 * and plays sounds for incoming messages based on user preferences.
 */

import { loadPref } from "@lib/prefs/preferences";
import { notificationAllowed } from "@lib/prefs/channelMutes";
import { channelNotificationLevel, shouldNotifyForLevel } from "@lib/prefs/notificationLevel";
import { loadUserStatus } from "@lib/presence/userStatus";
import { authStore } from "@stores/auth.store";
import { channelsStore } from "@stores/channels.store";
import { dmStore, dmDisplayName } from "@stores/dm.store";
import { isWindowDetached } from "@stores/messages.store";
import { membersStore } from "@stores/members.store";
import { blocksStore } from "@stores/blocks.store";
import type { ChannelActivityEntry, ChatMessagePayload, WebhookAuthor } from "@lib/types";
import { isServerRowKind } from "@lib/text/messageKind";
import { mentionsCurrentUser } from "../messaging/mentions";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { cleanupNotificationAudio, playNotificationSound } from "@lib/media/notificationSound";
import { soundSwitchOn } from "@lib/prefs/soundPrefs";
import { resolveAuthor } from "../messaging/formatting";
import { webhookName } from "../messaging/webhookAuthor";
import { messagingText } from "../../i18n/messaging";
import { resolveDisplayName } from "@lib/ui/avatar";
import { connectText } from "../../i18n/connect";
import { isAndroidHost } from "@lib/hostPlatform";
import {
  fireDesktopNotification,
  flashTaskbar,
  sanitizeNotif,
  currentHost,
} from "@lib/notificationDelivery";

/** Check if the app window is currently focused. */
function isWindowFocused(): boolean {
  return document.hasFocus();
}

/**
 * Whether the popup shows while the app is in front on another channel. On
 * the phone it does, as in Discord's phone app: one channel fills the screen,
 * there is no taskbar to flash, and the banner is the only way to learn a DM
 * arrived. On the desktop the window is in use and only the chime plays.
 */
function popupWhileFocused(): boolean {
  return isAndroidHost();
}

/**
 * Coalescing window (U1c): messages arriving within this long after the last
 * notification for the same channel are folded into that one alert, so a burst
 * of twenty lines is one popup, not twenty; a DM burst folds the same way. A
 * mention is never folded — it is addressed to the reader, and dropping it
 * would hide the thing the alert exists for.
 */
const COALESCE_WINDOW_MS = 5000;

/** Last time (ms) a notification fired, by channel id. */
const lastNotifiedAt = new Map<number, number>();

/**
 * Whether this message is part of a burst already announced for its channel.
 * Records the new time when it is not, so the window measures from the alert
 * the reader actually saw. `alwaysNotify` (a mention) both bypasses the
 * check and refreshes the window.
 */
function shouldCoalesce(channelId: number, alwaysNotify: boolean, now: number): boolean {
  const last = lastNotifiedAt.get(channelId);
  if (alwaysNotify || last === undefined || now - last >= COALESCE_WINDOW_MS) {
    lastNotifiedAt.set(channelId, now);
    return false;
  }
  return true;
}

/** Forget coalescing state. Exported for tests and for logout. */
export function resetNotificationCoalescing(): void {
  lastNotifiedAt.clear();
}

// App-lifetime. Coalescing is keyed by channel id, which is only unique per
// server, so a stale window from the previous profile must not suppress the
// next server's first notification for the same id.
void registerSessionReset("notifications:audio", () => cleanupNotificationAudio(), {
  phase: "session",
});
// App-lifetime, like the entry above.
void registerSessionReset("notifications:coalescing", resetNotificationCoalescing, {
  phase: "session",
});

/**
 * The name to show for a given channel/DM id, and whether it is a DM (a DM
 * gets no "#" prefix -- it is not a channel).
 *
 * DM ids are absent from channelsStore until the conversation is opened
 * (dispatcher.ts), so they must be checked first or the fallback below always
 * wins and a DM notification reads "Channel <id>". dmDisplayName is the one
 * place every DM-labelling surface (sidebar, header, quick switcher, and
 * this) agrees on what a conversation is called.
 */
function resolveNotificationChannel(channelId: number): { name: string; isDm: boolean } {
  const dm = dmStore.getState().channels.find((c) => c.channelId === channelId);
  if (dm !== undefined) return { name: dmDisplayName(dm), isDm: true };
  const channel = channelsStore.getState().channels.get(channelId);
  return {
    name: channel?.name ?? connectText("notifications.channelFallback", { id: String(channelId) }),
    isDm: false,
  };
}

/**
 * A followed thread an alert is for. A thread notifies as its parent
 * channel does: the parent's level and mute apply, and the popup is titled
 * "#parent › thread". `watching` is true while the reader has the thread open.
 */
export interface ThreadNotifyContext {
  readonly parentId: number;
  readonly name: string;
  readonly watching: boolean;
}

/** The "#channel" label of an alert, with the thread name after it for a thread. */
function alertLabel(channelName: string, thread: ThreadNotifyContext | undefined): string {
  return thread === undefined
    ? `#${channelName}`
    : connectText("notifications.inThread", { channel: `#${channelName}`, thread: thread.name });
}

/** The chime's preference gate: the "Notification Sounds" group switch
 *  AND the switch of the sound that would play, a mention's or a plain
 *  message's. Do Not Disturb is the caller's. */
function chimeEnabled(mentioned: boolean): boolean {
  return (
    loadPref<boolean>("notificationSounds", true) &&
    soundSwitchOn(mentioned ? "mention" : "message")
  );
}

/** What the popup, flash and chime may do for one alert. */
interface AlertPlan {
  readonly showPopup: boolean;
  readonly flash: boolean;
  readonly chime: boolean;
  /** The chime is a mention's, not a plain message's. */
  readonly mentioned: boolean;
}

/**
 * Do Not Disturb silences all three, a mention included. While the app is
 * focused on another channel only the chime may play (the popup still shows on
 * the phone), then each preference gates its own signal.
 */
function planAlert(focusedElsewhere: boolean, mentioned: boolean): AlertPlan {
  const dnd = loadUserStatus() === "dnd";
  const showPopup =
    !dnd &&
    (!focusedElsewhere || popupWhileFocused()) &&
    loadPref<boolean>("desktopNotifications", true);
  const flash = !dnd && !focusedElsewhere && loadPref<boolean>("flashTaskbar", true);
  const chime = !dnd && chimeEnabled(mentioned);
  return { showPopup, flash, chime, mentioned };
}

/** Whether the plan leaves nothing to do. */
function isSilent(plan: AlertPlan): boolean {
  return !plan.showPopup && !plan.flash && !plan.chime;
}

/** Run a plan: the popup (when allowed), then the taskbar flash, then the chime. */
function deliverAlert(plan: AlertPlan, makePopup: () => Promise<boolean>): void {
  const popup = plan.showPopup ? makePopup() : null;
  if (plan.flash) flashTaskbar();
  if (plan.chime) chimeUnlessOsSounds(popup, plan.mentioned);
}

/**
 * Whether the level and the channel mute let this alert through. The level is
 * the first gate because `nothing` silences everything, unlike a mute, which a
 * mention passes.
 */
function channelAllows(channelId: number, mentioned: boolean, isDm: boolean): boolean {
  if (!shouldNotifyForLevel(channelNotificationLevel(channelId), { mentioned, isDm })) {
    return false;
  }
  return notificationAllowed(channelId, mentioned);
}

/**
 * Whether the alert counts as a mention: a direct one or @everyone/@here.
 * Null when "Suppress @everyone" drops it, which applies only to an alert the
 * @everyone caused alone.
 */
function resolveMention(directMention: boolean, everyoneMention: boolean): boolean | null {
  if (loadPref<boolean>("suppressEveryone", false) && everyoneMention && !directMention) {
    return null;
  }
  return directMention || everyoneMention;
}

/** Whether the reader is already looking at the alert's surface, and whether the app is focused on another. */
function surfaceFocus(
  channelId: number,
  thread: ThreadNotifyContext | undefined,
): { readonly viewing: boolean; readonly elsewhere: boolean } {
  const focused = isWindowFocused();
  return {
    viewing: focused && isViewing(channelId, thread),
    elsewhere: focused && !isOpenSurface(channelId, thread),
  };
}

/** Whether a message is from a sender that never alerts: a server row, the reader, or a blocked author. */
function isIgnoredSender(payload: ChatMessagePayload): boolean {
  const currentUser = authStore.getState().user;
  // A server row (a call log or a group event) is a record, not a message: the
  // ring was the live signal for a call, so it gets no chime and no toast (the unread badge still counts it).
  if (isServerRowKind(payload.kind)) return true;
  if (currentUser !== null && payload.user.id === currentUser.id) return true;
  // A blocked author: no popup, flash or chime at any level
  return blocksStore.getState().blockedByMe.has(payload.user.id);
}

/** Whether a `channel_activity` author is the reader or a blocked user. */
function isIgnoredAuthor(authorId: number | undefined): boolean {
  if (authorId === undefined) return false;
  if (authStore.getState().user?.id === authorId) return true;
  return blocksStore.getState().blockedByMe.has(authorId);
}

/**
 * Longest webhook name in a popup title, in code points. The title is cut at
 * 80, so a shorter name keeps the BOT mark after it in view.
 */
const WEBHOOK_TITLE_NAME_MAX = 32;

/**
 * A webhook's name for a popup title, marked BOT as the message row marks it:
 * the name is chosen by whatever posted, so the mark is what tells it from a
 * member.
 */
function webhookTitleName(author: WebhookAuthor): string {
  const name = webhookName(author) || messagingText("webhook.unknownName");
  const points = Array.from(name);
  const shown =
    points.length > WEBHOOK_TITLE_NAME_MAX
      ? `${points.slice(0, WEBHOOK_TITLE_NAME_MAX - 1).join("")}…`
      : name;
  return messagingText("webhook.taggedName", { name: shown, tag: messagingText("webhook.tag") });
}

/**
 * Who the popup says wrote the message. A webhook message is owned by one
 * hidden account, so it is named by its byline and marked BOT, as the message
 * row shows it. An imported message never arrives as a live `chat_message`
 * (the server sends `imported_author` only on history and search rows), so
 * there is no byline to read here.
 */
function incomingAuthorName(payload: ChatMessagePayload): string {
  if (payload.webhook_author !== undefined) return webhookTitleName(payload.webhook_author);
  return resolveDisplayName(resolveAuthor(payload.user));
}

/** The popup title of a chat message: who spoke, and where. */
function incomingTitle(
  payload: ChatMessagePayload,
  mentioned: boolean,
  channelLabel: string,
): string {
  // The name to show for the author, resolved the same way the message list
  // resolves it (resolveAuthor prefers the live membersStore nickname over
  // whatever was frozen into the payload; resolveDisplayName falls back to
  // the username when no nickname is set). Without this the notification
  // names the sender differently from the message row it points at.
  const author = incomingAuthorName(payload);
  const key = mentioned ? "notifications.mentioned" : "notifications.inChannel";
  return sanitizeNotif(connectText(key, { author, channel: channelLabel }), 80);
}

/** The popup title of a `channel_activity` entry; names the author when the frame does. */
function activityTitle(authorId: number | undefined, mentioned: boolean, channel: string): string {
  const member = authorId === undefined ? undefined : membersStore.getState().members.get(authorId);
  if (member === undefined) {
    return connectText(mentioned ? "notifications.mentionedIn" : "notifications.newIn", {
      channel,
    });
  }
  const author = resolveDisplayName(member);
  return connectText(mentioned ? "notifications.mentioned" : "notifications.inChannel", {
    author,
    channel,
  });
}

/**
 * Handle an incoming chat message — fire desktop notification, flash
 * taskbar, and play sound based on user preferences.
 *
 * Should be called from the dispatcher when a chat_message arrives.
 * Skips notifications for the current user's own messages, for authors the
 * user has blocked, and when the window is focused on the message's channel; while focused on another
 * channel, only the chime may play.
 */
export function notifyIncomingMessage(payload: ChatMessagePayload): void {
  if (isIgnoredSender(payload)) return;

  // Don't notify if the window is focused AND the message is in the active
  // channel — UNLESS that channel is showing a detached around-window.
  // "Active" only means this is the channel on screen; a jump to
  // an old permalink/reply/search hit can leave it detached from the live
  // tail (messages.store's detachedChannels), in which case the user is
  // reading back-history and cannot see the new message at all — addMessage
  // silently refuses to append it. Without this check that combination
  // suppresses the one thing that would have told the user anything arrived.
  const focused = isWindowFocused();
  const activeChannelId = channelsStore.getState().activeChannelId;
  if (focused && payload.channel_id === activeChannelId && !isWindowDetached(payload.channel_id)) {
    return;
  }

  // While the app is focused and the message is in some other
  // channel, the popup and the taskbar flash are interruptions the user cannot
  // act on without leaving what they are doing, so they are suppressed. The
  // chime still plays (Discord desktop's behaviour) — but the window being
  // focused on a *different* channel is the only case: a detached
  // around-window in the active channel must still popup and flash,
  // because the new message is not on screen at all.
  const focusedElsewhere = focused && payload.channel_id !== activeChannelId;

  const directMention = mentionsCurrentUser(payload.content, {
    mentions: payload.mentions,
    mentionsEveryone: payload.mentions_everyone,
    mentionRoles: payload.mention_roles,
  });
  // "Suppress @everyone" means exactly that: see resolveMention.
  const mentioned = resolveMention(directMention, payload.mentions_everyone === true);
  if (mentioned === null) return;

  // How much this server may interrupt (U1b) and the channel mute. A DM passes
  // every level; its own mute and Do Not Disturb still apply.
  const { name: channelName, isDm } = resolveNotificationChannel(payload.channel_id);
  if (!channelAllows(payload.channel_id, mentioned, isDm)) return;

  // Do Not Disturb — the settings panel promises "You will not receive desktop
  // notifications", so honour it for the popup, the chime and the taskbar
  // flash alike (a mention included, matching the popup and chime).
  const plan = planAlert(focusedElsewhere, mentioned);
  if (isSilent(plan)) return;

  // A burst of messages in one channel is one alert, not twenty (U1c); a DM is
  // a channel like any other. A mention is always announced — it is what the
  // reader might otherwise miss.
  if (shouldCoalesce(payload.channel_id, mentioned, Date.now())) return;

  const channelLabel = isDm ? channelName : `#${channelName}`;
  const title = incomingTitle(payload, mentioned, channelLabel);

  // Desktop notification. The body (the message's visible words, spoiler
  // label instead of hidden text) is computed inside the async path through a
  // dynamic import of the markdown tokenizer: this module is in the startup
  // closure, so a static import would drag the tokenizer in with it
  // (bundle-budget's startup-closure gate).
  deliverAlert(plan, () =>
    fireDesktopNotification(title, payload.content, payload.attachments.length, {
      host: currentHost(),
      channelId: payload.channel_id,
      messageId: payload.id,
    }),
  );
}

/**
 * Announce a mention in a channel the reader is not looking at (an interim
 * alert). The server's `mention_count` frame is the only thing that reaches
 * the client for such a channel (its `chat_message` goes to the focused
 * channel alone), and it carries a total, not the message — so this alert has
 * no author or body and its target opens the channel, not a message.
 *
 * Gates mirror notifyIncomingMessage for a mention: level (`nothing` silences
 * all), channel mute (a mention passes it), Do Not Disturb, the popup/flash/
 * chime preferences, and the focused-on-another-channel rule (chime only).
 * Never coalesced — a mention is always announced. A DM is skipped: its badge
 * and its own chat_message are handled separately.
 *
 * The server's total also counts @everyone and @here, and the frame does not
 * say which kind raised it, so "Suppress @everyone" keeps these alerts off
 * entirely rather than let every @everyone through.
 */
export function notifyMention(channelId: number, thread?: ThreadNotifyContext): void {
  // A thread answers to its parent for the name, the level and the mute.
  const authority = thread?.parentId ?? channelId;
  const { name: channelName, isDm } = resolveNotificationChannel(authority);
  if (isDm) return;
  if (loadPref<boolean>("suppressEveryone", false)) return;

  const focus = surfaceFocus(channelId, thread);
  if (focus.viewing) return;
  if (!channelAllows(authority, true, false)) return;

  const plan = planAlert(focus.elsewhere, true);
  deliverAlert(plan, () => {
    const title = sanitizeNotif(
      connectText("notifications.mentionedIn", { channel: alertLabel(channelName, thread) }),
      80,
    );
    return fireDesktopNotification(title, "", 0, { host: currentHost(), channelId: authority });
  });
}

/**
 * Announce one `channel_activity` entry: a new message in a channel the reader
 * is not viewing. The frame carries no content, so the popup has a
 * title and no body; it names the author when the frame does, and opens the
 * message itself.
 *
 * Gates match notifyIncomingMessage: own and blocked authors never alert,
 * "Suppress @everyone" drops an alert only the @everyone/@here caused (a
 * direct mention still alerts), then level, channel mute, Do Not Disturb, the
 * popup/flash/chime preferences, the focused-elsewhere rule and burst
 * coalescing. A DM is skipped: its own chat_message reaches every participant.
 */
export function notifyChannelActivity(
  entry: ChannelActivityEntry,
  thread?: ThreadNotifyContext,
): void {
  const authority = thread?.parentId ?? entry.channel_id;
  const { name: channelName, isDm } = resolveNotificationChannel(authority);
  if (isDm) return;
  if (isIgnoredAuthor(entry.author_id)) return;

  const mentioned = resolveMention(entry.mentions_you, entry.mentions_everyone);
  if (mentioned === null) return;

  const focus = surfaceFocus(entry.channel_id, thread);
  if (focus.viewing) return;

  // A followed thread's plain messages pass only a parent at "all": the level
  // check needs a mention at any lower level, as in any channel.
  if (!channelAllows(authority, mentioned, false)) return;

  const plan = planAlert(focus.elsewhere, mentioned);
  if (isSilent(plan)) return;

  if (shouldCoalesce(entry.channel_id, mentioned, Date.now())) return;

  deliverAlert(plan, () => {
    const title = activityTitle(entry.author_id, mentioned, alertLabel(channelName, thread));
    // A thread's message is not in its parent's list, so the click opens the parent.
    return fireDesktopNotification(
      sanitizeNotif(title, 80),
      "",
      0,
      thread === undefined
        ? { host: currentHost(), channelId: entry.channel_id, messageId: entry.message_id }
        : { host: currentHost(), channelId: authority },
    );
  });
}

/**
 * Play the chime, except on the phone when Android shows the popup: its
 * "Messages" channel makes a sound of its own, and two would play. A popup
 * Android refused (notifications blocked) still gets the chime.
 */
function chimeUnlessOsSounds(popup: Promise<boolean> | null, mentioned: boolean): void {
  if (popup === null || !isAndroidHost()) {
    playNotificationSound(mentioned);
    return;
  }
  void popup.then((shown) => {
    if (!shown) playNotificationSound(mentioned);
  });
}

/** Whether `channelId` is the open channel, or the open thread: the reader's current surface. */
function isOpenSurface(channelId: number, thread: ThreadNotifyContext | undefined): boolean {
  return thread !== undefined
    ? thread.watching
    : channelId === channelsStore.getState().activeChannelId;
}

/** Whether the reader can see `channelId` now: its surface, unless a detached window hides the live tail. */
function isViewing(channelId: number, thread: ThreadNotifyContext | undefined): boolean {
  return isOpenSurface(channelId, thread) && (thread !== undefined || !isWindowDetached(channelId));
}
