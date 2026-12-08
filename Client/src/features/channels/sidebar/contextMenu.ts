/**
 * Channel context menu — right-click on a channel for Mark as Read/Copy Link/
 * Invite People/Move/Edit/Delete/Purge. Mark as Read is offered to everyone (it
 * only touches the caller's own read state); Move, Edit and Delete follow the server's
 * MANAGE_CHANNELS gate; Purge follows its MANAGE_MESSAGES gate.
 *
 * Both gates are permission bits, not role names: a custom role granted
 * MANAGE_CHANNELS could edit a channel through the API while the client hid
 * the menu item, because the old check asked whether the role was literally
 * called "owner" or "admin".
 */

import { createElement } from "@lib/dom";
import { createLogger } from "@lib/logger";
import { isPhoneLayout } from "@lib/ui/bottomSheet";
import type { Channel } from "@stores/channels.store";
import { authStore } from "@stores/auth.store";
import { canManageMessages, canManageChannels, canManageInvites } from "@stores/permissions";
import type { ChannelAccess } from "../channelRow.view";
import { formatChannelLink } from "@lib/nav/deepLink";
import { navigateToChannel } from "../../navigation/channelNavigation";
import { markChannelRead, showsUnreadBadge } from "@stores/readState";
import {
  getChannelMute,
  muteChannel,
  unmuteChannel,
  getChannelMutesHost,
} from "@lib/prefs/channelMutes";
import {
  createMenuItem,
  createSubmenuTrigger,
  openMenuOnKeyboard,
  openMenuShell,
} from "@lib/ui/contextMenu";
import { isPinned, setSidebarPin, sidebarPinsSupported } from "@stores/sidebarPins.store";
import { menuItemAdder, type AddMenuItem } from "./menuItemAdder";
import {
  NOTIFICATION_LEVELS,
  defaultNotificationLevelForChannel,
  getChannelNotificationLevel,
  setChannelNotificationLevel,
  type NotificationLevel,
} from "@lib/prefs/notificationLevel";
import { appendPurgeSection } from "./purgePrompt";
import { copyWithToast, isDeveloperMode } from "../../developer-mode/developerTools";
import type { ChannelReorderData } from "../channelSidebarTypes";
import { shellText } from "../../../i18n/shell";
import { muteChoices, mutedUntilLabel } from "../muteMenu";
import { channelMoves } from "../channelMoves";
import { channelMenuHeader } from "../channelMenuHeader";
import { isDeckDesktop } from "@lib/ui/deckMode";

const log = createLogger("channel-menu");

const LEVEL_KEYS = {
  all: "channel.notify.all",
  mentions: "channel.notify.mentions",
  nothing: "channel.notify.nothing",
} as const satisfies Record<NotificationLevel, string>;

/** Which entries a channel's menu offers, as decided when the row is built. */
interface ChannelMenuShow {
  readonly openChat: boolean;
  readonly markRead: boolean;
  readonly mute: boolean;
  readonly copyLink: boolean;
  readonly invite: boolean;
  readonly move: boolean;
  readonly edit: boolean;
  /** The signed-in user owns this temporary room: rename it or set its limit. */
  readonly editRoom: boolean;
  readonly delete: boolean;
  readonly purge: boolean;
}

/** What the page wired for a row: an absent callback hides its entry. */
interface ChannelMenuHandlers {
  readonly onEdit: ((channel: Channel) => void) | undefined;
  readonly onDelete: ((channel: Channel) => void) | undefined;
  readonly onPurge: ((channel: Channel, count: number) => Promise<void>) | undefined;
  readonly channels: readonly Channel[] | undefined;
  readonly onReorder: ((reorders: readonly ChannelReorderData[]) => void) | undefined;
  readonly onInvite: ((channel: Channel) => void) | undefined;
  readonly onEditRoom: ((channel: Channel) => void) | undefined;
}

/** Whether the signed-in user owns this temporary room: the server lets only them edit it. */
export function ownsTempRoom(channel: Channel): boolean {
  const self = authStore.getState().user?.id ?? 0;
  return channel.tempRoom === true && self > 0 && channel.tempOwnerId === self;
}

/** The entries that follow from the channel's kind alone. */
function kindGates(
  channel: Channel,
): Pick<ChannelMenuShow, "openChat" | "markRead" | "mute" | "copyLink"> {
  return {
    // A voice channel's chat opens without joining; clicking the row
    // still joins.
    openChat: channel.type === "voice",
    // Mark as Read touches only the caller's own read state, so it needs no
    // permission. A voice row offers it only while its chat shows a mention badge.
    // A forum holds no messages, so it has no unread state to clear.
    markRead: channel.type === "voice" ? showsUnreadBadge(channel.id) : channel.type !== "forum",
    // Muting silences notifications, which a voice channel does not produce.
    mute: channel.type !== "voice",
    // The link opens the channel's message view, so a voice channel has none to
    // offer (joining one is a click on its row, not a link).
    copyLink: channel.type !== "voice",
  };
}

/** The entries that also need a permission and a wired callback. */
function permissionGates(
  channel: Channel,
  h: ChannelMenuHandlers,
  access: ChannelAccess | undefined,
): Pick<ChannelMenuShow, "invite" | "move" | "edit" | "editRoom" | "delete" | "purge"> {
  const canManage = access?.manageChannels ?? canManageChannels();
  return {
    // Voice channels hold no messages, and the server rejects a purge in a DM,
    // so the section is offered only where it can succeed.
    purge:
      h.onPurge !== undefined &&
      channel.type !== "voice" &&
      (access?.manageMessages ?? canManageMessages()),
    edit: canManage && h.onEdit !== undefined,
    editRoom: h.onEditRoom !== undefined && ownsTempRoom(channel),
    delete: canManage && h.onDelete !== undefined,
    // Keyboard reordering only makes sense with the row's own group at hand.
    move: canManage && h.channels !== undefined && h.onReorder !== undefined,
    // Invite People opens the invite manager, which only MANAGE_INVITES holders
    // can list or create from; the server enforces the same bit.
    invite: h.onInvite !== undefined && (access?.manageInvites ?? canManageInvites()),
  };
}

/** Mute Channel (or Unmute), then the Notification Settings flyout. */
function appendMuteItems(
  menu: HTMLElement,
  addItem: AddMenuItem,
  closeMenu: () => void,
  channel: Channel,
  lifetimeSignal: AbortSignal,
): void {
  // A mute is a read-time check on a stored expiry (`channel-mutes`), so a
  // timed one needs no sweep for the gates to be right.
  const mute = getChannelMute(channel.id);
  if (mute !== null) {
    const row = addItem(
      shellText("channel.unmute"),
      "context-menu-item",
      "ctx-mute-channel",
      () => unmuteChannel(channel.id),
      "bell",
    );
    const until = mutedUntilLabel(mute.until);
    if (until !== null) {
      row.appendChild(createElement("span", { class: "context-menu-item__detail" }, until));
    }
  } else {
    // Clicking the row (or Enter) mutes until turned off, as Discord does;
    // hovering or ArrowRight offers the timed choices.
    const { trigger, flyout } = createSubmenuTrigger(
      shellText("channel.mute"),
      "context-menu-item",
      {
        testId: "ctx-mute-channel",
        icon: "bell-off",
        activates: true,
        onActivate: () => {
          closeMenu();
          muteChannel(channel.id);
        },
      },
      lifetimeSignal,
    );
    for (const choice of muteChoices()) {
      const row = createMenuItem(choice.label, "context-menu-item", {
        testId: choice.testId,
      });
      row.addEventListener(
        "click",
        () => {
          closeMenu();
          muteChannel(channel.id, choice.durationMs);
        },
        { signal: lifetimeSignal },
      );
      flyout.appendChild(row);
    }
    menu.append(trigger, flyout);
  }

  // Notification Settings ›: the channel's own level, or the server's.
  // Only the flyout rows act; the row itself just opens them.
  const own = getChannelNotificationLevel(channel.id);
  const { trigger, flyout } = createSubmenuTrigger(
    shellText("channel.notifySettings"),
    "context-menu-item",
    { testId: "ctx-notify-settings", icon: "bell" },
    lifetimeSignal,
  );
  const addLevelRow = (label: string, level: NotificationLevel | null, testId: string): void => {
    const row = createMenuItem(label, "context-menu-item", { testId });
    row.setAttribute("role", "menuitemradio");
    row.setAttribute("aria-checked", String(own === level));
    row.addEventListener(
      "click",
      () => {
        closeMenu();
        setChannelNotificationLevel(channel.id, level);
      },
      { signal: lifetimeSignal },
    );
    flyout.appendChild(row);
  };
  addLevelRow(
    shellText("channel.notify.default", {
      level: shellText(LEVEL_KEYS[defaultNotificationLevelForChannel(channel.id)]),
    }),
    null,
    "ctx-notify-default",
  );
  for (const level of NOTIFICATION_LEVELS) {
    addLevelRow(shellText(LEVEL_KEYS[level]), level, `ctx-notify-${level}`);
  }
  menu.append(trigger, flyout);
}

/** Open Chat and Mark as Read, the entries that lead the menu. */
function appendReadItems(addItem: AddMenuItem, channel: Channel, show: ChannelMenuShow): void {
  if (show.openChat) {
    addItem(
      shellText("channel.openChat"),
      "context-menu-item",
      "ctx-open-chat",
      () => navigateToChannel(channel.id),
      "message-square",
    );
  }

  if (show.markRead) {
    // Disabled rather than hidden: a menu whose entries move between
    // right-clicks is harder to use than one with a greyed-out row.
    const unread = showsUnreadBadge(channel.id);
    addItem(
      shellText("channel.markRead"),
      unread ? "context-menu-item" : "context-menu-item disabled",
      "ctx-mark-read",
      unread ? () => markChannelRead(channel.id) : null,
      "check-check",
    );
  }
}

/** Pin to Top / Unpin, read live: the capability and the pin can change while a row lives. */
function appendPinItem(addItem: AddMenuItem, channel: Channel): void {
  if (!sidebarPinsSupported()) return;
  const pinned = isPinned(channel.id);
  addItem(
    shellText(pinned ? "channel.unpin" : "channel.pin"),
    "context-menu-item",
    "ctx-pin-channel",
    () => setSidebarPin(channel.id, !pinned),
    pinned ? "pin-off" : "pin",
  );
}

/** Copy Link, Invite People, Move Up/Down and Copy Channel ID: the entries after mute. */
function appendShareItems(
  addItem: AddMenuItem,
  channel: Channel,
  show: ChannelMenuShow,
  h: ChannelMenuHandlers,
): void {
  if (show.copyLink) {
    addItem(
      shellText("channel.copyLink"),
      "context-menu-item",
      "ctx-copy-channel-link",
      () =>
        copyWithToast(
          formatChannelLink(channel.id, getChannelMutesHost() ?? ""),
          "toast.channelLinkCopied",
          "toast.channelLinkCopyFailed",
        ),
      "link",
    );
  }

  const { onInvite, channels, onReorder } = h;
  if (show.invite && onInvite !== undefined) {
    addItem(
      shellText("channel.invite"),
      "context-menu-item",
      "ctx-invite-people",
      () => onInvite(channel),
      "user-plus",
    );
  }

  if (show.move && channels !== undefined && onReorder !== undefined) {
    const { up, down } = channelMoves(channel, channels, onReorder);
    addItem(shellText("channel.moveUp"), "context-menu-item", "ctx-move-up", up, "arrow-up");
    addItem(
      shellText("channel.moveDown"),
      "context-menu-item",
      "ctx-move-down",
      down,
      "arrow-down",
    );
  }

  if (isDeveloperMode()) {
    addItem(
      shellText("channel.copyId"),
      "context-menu-item",
      "ctx-copy-channel-id",
      () => copyWithToast(String(channel.id), "toast.channelIdCopied", "toast.channelIdCopyFailed"),
      "copy",
    );
  }
}

/** Whether anything sits above the management entries, so a separator is due. */
function hasLeadingEntries(show: ChannelMenuShow): boolean {
  return show.openChat || show.markRead || show.mute || show.move || show.copyLink || show.invite;
}

/** Whether the management section has anything, so a separator is due above it. */
function hasManageEntries(show: ChannelMenuShow): boolean {
  return show.editRoom || show.edit || show.delete || show.purge;
}

/** Edit Room, the room owner's entry at the head of the management section. */
function appendEditRoom(
  addItem: AddMenuItem,
  channel: Channel,
  show: ChannelMenuShow,
  h: ChannelMenuHandlers,
): void {
  const { onEditRoom } = h;
  if (!show.editRoom || onEditRoom === undefined) return;
  addItem(
    shellText("channel.editRoom"),
    "context-menu-item",
    "ctx-edit-room",
    () => onEditRoom(channel),
    "pencil",
  );
}

/** Edit, Delete and Purge, below their separator. */
function appendManageItems(
  menu: HTMLElement,
  addItem: AddMenuItem,
  closeMenu: () => void,
  channel: Channel,
  show: ChannelMenuShow,
  h: ChannelMenuHandlers,
  lifetimeSignal: AbortSignal,
): void {
  if (hasLeadingEntries(show) && hasManageEntries(show)) {
    menu.appendChild(createElement("div", { class: "context-menu-sep" }));
  }

  appendEditRoom(addItem, channel, show, h);
  const { onEdit, onDelete, onPurge } = h;
  if (show.edit && onEdit !== undefined) {
    addItem(
      shellText("channel.edit"),
      "context-menu-item",
      "ctx-edit-channel",
      () => onEdit(channel),
      "pencil",
    );
  }

  if (show.delete && onDelete !== undefined) {
    if (show.edit) {
      menu.appendChild(createElement("div", { class: "context-menu-sep" }));
    }
    addItem(
      shellText("channel.delete"),
      "context-menu-item danger",
      "ctx-delete-channel",
      () => onDelete(channel),
      "trash-2",
    );
  }

  if (show.purge && onPurge !== undefined) {
    appendPurgeSection(menu, {
      itemClass: "context-menu-item",
      dangerItemClass: "context-menu-item danger",
      separatorClass: show.edit || show.delete ? "context-menu-sep" : "",
      onPurge: (count) => onPurge(channel, count),
      signal: lifetimeSignal,
      onDone: () => closeMenu(),
    });
  }
}

/**
 * Attach a context menu to a channel element for mark-read/move/edit/delete/
 * purge. Opened by right-click or, on the focused row, Shift+F10 / the Menu
 * key (A11Y-01).
 *
 * `signal` governs only the row-level `contextmenu` listener below, so it
 * dies with the row that created it on the next re-render.
 * `lifetimeSignal` is the sidebar's own factory-lifetime signal (aborted only
 * on sidebar destroy) and owns everything INSIDE the opened menu instead --
 * the menu is mounted on document.body, independent of the row's render, and
 * must not be torn down (or have its item clicks silently detached) by an
 * unrelated re-render.
 */
export function attachChannelContextMenu(
  el: HTMLElement,
  channel: Channel,
  signal: AbortSignal,
  lifetimeSignal: AbortSignal,
  onEdit?: (channel: Channel) => void,
  onDelete?: (channel: Channel) => void,
  onPurge?: (channel: Channel, count: number) => Promise<void>,
  channels?: readonly Channel[],
  onReorder?: (reorders: readonly ChannelReorderData[]) => void,
  onInvite?: (channel: Channel) => void,
  /** What the role may do, decided by the caller (the sidebar's row model);
   *  omitted, each entry reads the stores here. */
  access?: ChannelAccess,
  /** Offered only to the owner of a temporary room. */
  onEditRoom?: (channel: Channel) => void,
): void {
  const handlers: ChannelMenuHandlers = {
    onEdit,
    onDelete,
    onPurge,
    channels,
    onReorder,
    onInvite,
    onEditRoom,
  };
  const show: ChannelMenuShow = {
    ...kindGates(channel),
    ...permissionGates(channel, handlers, access),
  };
  const hasEntries = Object.values(show).some(Boolean);

  /** A phone gets the menu as a bottom sheet, loaded on the first long-press. */
  function openSheet(): void {
    import("./channelSheet").then(
      ({ openChannelSheet }) => {
        if (lifetimeSignal.aborted) return;
        openChannelSheet({
          channel,
          show,
          ...(onEdit !== undefined ? { onEdit } : {}),
          ...(onDelete !== undefined ? { onDelete } : {}),
          ...(onPurge !== undefined ? { onPurge } : {}),
          ...(onInvite !== undefined ? { onInvite } : {}),
          ...(onEditRoom !== undefined ? { onEditRoom } : {}),
          ...(channels !== undefined ? { channels } : {}),
          ...(onReorder !== undefined ? { onReorder } : {}),
          signal: lifetimeSignal,
          fallbackFocus: () => (el.isConnected ? el : null),
        });
      },
      (err: unknown) => log.warn("Channel sheet failed to open", { error: String(err) }),
    );
  }

  /** Build, mount and wire the menu at a viewport anchor. */
  function openMenu(anchorX: number, anchorY: number): void {
    if (isPhoneLayout()) {
      openSheet();
      return;
    }
    // lifetimeSignal (not the per-render `signal`): the menu is mounted on
    // document.body, independent of the row that opened it, so an unrelated
    // re-render must not close it.
    openMenuShell({
      x: anchorX,
      y: anchorY,
      className: "channel-ctx-menu",
      attrs: { "data-testid": "channel-context-menu" },
      ...(isDeckDesktop() ? { header: channelMenuHeader(channel) } : {}),
      signal: lifetimeSignal,
      dismiss: "any-click",
      build: (menu, closeMenu) => {
        const addItem = menuItemAdder(menu, closeMenu, lifetimeSignal);
        appendReadItems(addItem, channel, show);
        appendPinItem(addItem, channel);
        if (show.mute) appendMuteItems(menu, addItem, closeMenu, channel, lifetimeSignal);
        appendShareItems(addItem, channel, show, handlers);
        appendManageItems(menu, addItem, closeMenu, channel, show, handlers, lifetimeSignal);
      },
    });
  }

  el.addEventListener(
    "contextmenu",
    (e) => {
      // Developer Mode adds Copy Channel ID, so even a bare row has a menu then.
      if (!hasEntries && !isDeveloperMode() && !sidebarPinsSupported()) return;
      e.preventDefault();
      e.stopPropagation();
      openMenu(e.clientX, e.clientY);
    },
    { signal },
  );

  // Keyboard entry point (A11Y-01): Shift+F10 / Menu key on the focused row.
  openMenuOnKeyboard(
    el,
    openMenu,
    signal,
    () => hasEntries || isDeveloperMode() || sidebarPinsSupported(),
  );
}
