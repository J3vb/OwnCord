/**
 * SidebarDmHelpers — DM-related business logic helpers used by both the
 * embedded DM section (channels mode) and the full DM sidebar (dms mode).
 */

import { type ApiClient, ApiClientError, errorText } from "@lib/api";
import type { ToastContainer } from "@lib/ui/toastContainer";
import type { DmConversation } from "./DmSidebar";
import { setSidebarMode, setActiveDmUser } from "@stores/ui.store";
import { channelsStore, setActiveChannel } from "@stores/channels.store";
import {
  dmStore,
  clearDmUnread,
  addDmChannel,
  dmDisplayName,
  addDmToChannelsStore,
  dmChannelFromPayload,
} from "@stores/dm.store";
import type { DmChannel, DmUser } from "@stores/dm.store";
import { isPinned, pinnedIds } from "@stores/sidebarPins.store";
import { membersStore } from "@stores/members.store";
import { voiceStore } from "@stores/voice.store";
import { getChannelMute, isChannelMuted } from "@lib/prefs/channelMutes";
import { connectText } from "../../i18n/connect";
import { rowActivity } from "../members/listeningLine";
import { RestErrorCode } from "@lib/protocolTypes";
import { blockedPreviewText } from "./blockedPreviewText";
import { dmPreviewPlainText } from "./dmPreviewPlainText";
import { dmSearchText } from "./dmSearch";
import { pinnedFirst } from "./pinnedFirst";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DmHelperDeps {
  readonly api: ApiClient;
  readonly getToast: () => ToastContainer | null;
  readonly getChannelBeforeDm: () => number | null;
  readonly setChannelBeforeDm: (id: number | null) => void;
}

// ---------------------------------------------------------------------------
// selectDmConversation
// ---------------------------------------------------------------------------

/**
 * Switch the UI to a specific DM conversation. Saves the current non-DM
 * channel so it can be restored when the user navigates back.
 */
export function selectDmConversation(dmChannel: DmChannel, deps: DmHelperDeps): void {
  // Save current channel so we can restore it when user clicks "Back"
  // Only save if the current channel is a real text/voice channel, not another DM
  const currentActive = channelsStore.getState().activeChannelId;
  if (currentActive !== null) {
    const currentCh = channelsStore.getState().channels.get(currentActive);
    if (currentCh !== undefined && currentCh.type !== "dm") {
      deps.setChannelBeforeDm(currentActive);
    }
  }

  // A group has no single "DM user"; the sidebar's active marker keys on the
  // active channel instead. This is kept for the 1:1 case, where other parts
  // (the profile sidebar) still ask "who am I talking to".
  setActiveDmUser(dmChannel.isGroup ? null : dmChannel.recipient.id);
  setSidebarMode("dms");
  clearDmUnread(dmChannel.channelId);

  // Add the DM channel to channelsStore so ChannelController can load it
  addDmToChannelsStore(dmChannel);
  setActiveChannel(dmChannel.channelId);
}

// ---------------------------------------------------------------------------
// handleCreateDm
// ---------------------------------------------------------------------------

/**
 * The 1:1 DM this client already knows with `userId`, if any. A group that
 * happens to include them is not it — a call is started in a 1:1.
 */
export function findDirectDm(userId: number): DmChannel | undefined {
  return dmStore.getState().channels.find((c) => !c.isGroup && c.recipient.id === userId);
}

/**
 * Create a DM with a user via the API and switch to it. `onReady` runs after
 * the new conversation is selected, so a caller that needs to act on it (e.g.
 * start a call) sees it as the active channel.
 */
export async function handleCreateDm(
  recipientId: number,
  deps: DmHelperDeps,
  onReady?: (dm: DmChannel) => void,
): Promise<void> {
  try {
    const result = await deps.api.createDm(recipientId);
    const member = membersStore.getState().members.get(recipientId);

    const recipient: DmUser = {
      id: result.recipient.id,
      username: result.recipient.username,
      avatar: result.recipient.avatar,
      status: result.recipient.status ?? member?.status ?? "offline",
      displayName: result.recipient.display_name ?? member?.displayName ?? "",
    };
    const dmChannel: DmChannel = {
      channelId: result.channel_id,
      recipient,
      participants: [recipient],
      name: "",
      isGroup: false,
      lastMessageId: null,
      lastMessage: "",
      lastMessageAt: "",
      unreadCount: 0,
      mentionCount: 0,
    };

    addDmChannel(dmChannel);
    // The merged row, so a reopened DM keeps the pointer the store already had.
    selectDmConversation(storedDm(dmChannel), deps);
    onReady?.(dmChannel);
  } catch (err) {
    // A FORBIDDEN 403 is a block or the other member's DM setting; both read the same,
    // in the app's own words, so the toast never says which.
    const msg =
      err instanceof ApiClientError && err.status === 403 && err.code === RestErrorCode.FORBIDDEN
        ? connectText("blocks.blockedByThem")
        : errorText(err, connectText("app.dmCreateFailed"));
    deps.getToast()?.show(msg, "error");
  }
}

/** The DM as the store holds it after addDmChannel merged it, else as given. */
function storedDm(dmChannel: DmChannel): DmChannel {
  return dmStore.getState().channels.find((c) => c.channelId === dmChannel.channelId) ?? dmChannel;
}

// ---------------------------------------------------------------------------
// handleCreateGroupDm
// ---------------------------------------------------------------------------

/**
 * Create a group DM with the given members and switch to it. Resolves null on success, or the
 * words for the failure, which the member picker shows in place so the choice is not lost.
 */
export async function handleCreateGroupDm(
  recipientIds: readonly number[],
  name: string,
  deps: DmHelperDeps,
): Promise<string | null> {
  try {
    const result = await deps.api.createGroupDm(recipientIds, name);
    const dmChannel = dmChannelFromPayload(result);
    addDmChannel(dmChannel);
    selectDmConversation(storedDm(dmChannel), deps);
    return null;
  } catch (err) {
    // The server refuses without naming anyone (a block, a privacy setting, a pending request).
    if (err instanceof ApiClientError && err.status === 403) {
      return connectText("app.dmGroupRefused");
    }
    return errorText(err, connectText("app.dmCreateGroupFailed"));
  }
}

// ---------------------------------------------------------------------------
// buildDmConversations — helper for DM sidebar mode
// ---------------------------------------------------------------------------

/**
 * The last-message line a DM row shows, for both DM lists: the message's
 * visible words with an unclicked spoiler replaced by its label, or "No
 * messages yet" for a DM that was never messaged. An attachment-only message
 * has no words, so its line is empty. A blocked author's message shows the
 * blocked-message label, checked here so the row follows the block list.
 */
export function dmPreviewText(dm: DmChannel): string {
  if (dm.lastMessageAt === "") return connectText("app.dmNoMessages");
  const text = blockedPreviewText(dm.channelId, dm.lastMessageId, dm.lastMessage, dm.participants);
  return dmPreviewPlainText(text, connectText("notifications.spoiler"));
}

/** Someone is in this DM's call. The one source both DM lists read for the glyph. */
export function isDmInCall(channelId: number): boolean {
  return (voiceStore.getState().voiceUsers.get(channelId)?.size ?? 0) > 0;
}

/**
 * Build a readonly DmConversation array from DM store state.
 *
 * Keyed on the channel, not on the recipient user: a group DM has no single
 * recipient, and a user can be in both a 1:1 and a group with the same person,
 * so a user id no longer identifies a row.
 */
/** `mutedUntil` for a timed mute only, so an untimed row's shape is unchanged. */
function timedMute(channelId: number): { mutedUntil?: number } {
  const until = getChannelMute(channelId)?.until ?? null;
  return until === null ? {} : { mutedUntil: until };
}

/** A 1:1 partner's second line: their game, else their music. */
function dmActivityFields(dm: DmChannel): Pick<DmConversation, "activity" | "activityIcon"> {
  const shown = dm.isGroup ? null : rowActivity(dm.recipient.activity, dm.recipient.listening);
  return shown === null ? {} : { activity: shown.text, activityIcon: shown.icon };
}

/** The DMs in list order: the pinned ones first, in pin order, then the store's order. */
export function pinnedDms(channels: readonly DmChannel[]): DmChannel[] {
  return pinnedFirst(channels, (dm) => dm.channelId, pinnedIds());
}

/** One DM as a list row draws it; `activeChannelId` marks the open one. */
export function dmConversationOf(dm: DmChannel, activeChannelId: number | null): DmConversation {
  return {
    channelId: dm.channelId,
    userId: dm.recipient.id,
    username: dmDisplayName(dm),
    avatar: dm.recipient.avatar || null,
    status: (dm.recipient.status as DmConversation["status"]) ?? "offline",
    ...(dm.recipient.mobile === true && !dm.isGroup && { mobile: true }),
    ...dmActivityFields(dm),
    isGroup: dm.isGroup,
    ...(dm.ownerId !== undefined && { hasOwner: true }),
    ...(dm.icon !== undefined && dm.icon !== "" && { icon: dm.icon }),
    participants: dm.participants.map((p) => ({
      id: p.id,
      username: (p.displayName ?? "") || p.username,
      avatar: p.avatar || null,
    })),
    searchText: dmSearchText(dm),
    lastMessage: dmPreviewText(dm),
    timestamp: dm.lastMessageAt,
    unread: dm.unreadCount > 0 || dm.mentionCount > 0,
    unreadCount: dm.unreadCount,
    mentionCount: dm.mentionCount,
    muted: isChannelMuted(dm.channelId),
    ...timedMute(dm.channelId),
    ...(isPinned(dm.channelId) && { pinned: true }),
    active: dm.channelId === activeChannelId,
  };
}

export function buildDmConversations(activeChannelId: number | null): readonly DmConversation[] {
  return pinnedDms(dmStore.getState().channels).map((dm) => dmConversationOf(dm, activeChannelId));
}

/** The DM rows, each marked when someone is in that DM's call. */
export function dmConversations(activeChannelId: number | null): DmConversation[] {
  return buildDmConversations(activeChannelId).map((c) => ({
    ...c,
    inCall: isDmInCall(c.channelId),
  }));
}
