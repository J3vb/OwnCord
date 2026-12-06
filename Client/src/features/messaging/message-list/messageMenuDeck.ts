/**
 * The message menu in Command Deck on a desktop: a header naming the message
 * ("sam · 10:41 · #general"), the keys that run Reply, Forward, Create
 * Thread, Mark Unread, Pin and Delete while the menu is open, a "Moderate"
 * label over Delete and Report, every quick reaction as a checkbox (yours
 * checked) and a frame on the target row while the menu is open. The rows and
 * their test ids are the ones messageMenuItems.ts builds; this only adds to
 * them. messageMenu.ts hands every desktop menu through messageMenuParts().
 */

import type { ContextMenuItem, ContextMenuSeparator, MenuHeader } from "@lib/ui/contextMenu";
import type { Disposable } from "@lib/disposable";
import { resolveDisplayName } from "@lib/ui/avatar";
import { isDeckDesktop } from "@lib/ui/deckMode";
import { channelsStore } from "@stores/channels.store";
import type { Message } from "@stores/messages.store";
import { formatClockTime, resolveAuthor } from "../formatting";
import { importedDisplayName } from "./importedAuthor";
import { webhookDisplayName } from "./webhookAuthor";
import { rowOf } from "./messageMenuItems";
import { channelTargetName } from "../../channels/channelMenuHeader";
import { messageMenuText } from "../../../i18n/messageMenu";

type MenuEntry = ContextMenuItem | ContextMenuSeparator;

/** The row a Deck message menu acts on, framed while the menu is open. */
const MENU_TARGET_CLASS = "menu-target";

/** The shortcut of each row that has one, by the row's test id, in
 *  `aria-keyshortcuts` form. */
const KEYS: Readonly<Record<string, string>> = {
  "msg-menu-reply": "R",
  "msg-menu-forward": "F",
  "msg-menu-create-thread": "T",
  "msg-menu-mark-unread": "U",
  "msg-menu-pin": "P",
  // i18n-exempt: the key's aria-keyshortcuts name; its chip text is deleteKey in the catalog
  "msg-menu-delete": "Delete",
};

const MODERATION = new Set(["msg-menu-delete", "msg-menu-report"]);
const QUICK_PREFIX = "msg-menu-quick-";

type Group = { start: number; count: number } | null;

/** The rows as messageMenuItems.ts built them. */
interface BuiltMenu {
  readonly items: readonly MenuEntry[];
  readonly group: Group;
}

/** What the desktop menu opens with. */
interface MessageMenuParts extends BuiltMenu {
  readonly header?: MenuHeader;
  readonly ariaLabel: string;
}

/** The author's name as the row draws it. */
function authorName(msg: Message): string {
  if (msg.webhookAuthor !== undefined) return webhookDisplayName(msg.webhookAuthor);
  const imported = msg.importedAuthor;
  if (imported !== undefined) return importedDisplayName(imported);
  return resolveDisplayName(resolveAuthor(msg.user));
}

/** "#general", a voice room's own name, or null for a DM or an unknown channel. */
function channelName(msg: Message): string | null {
  const channel = channelsStore.getState().channels.get(msg.channelId);
  if (channel === undefined || channel.type === "dm") return null;
  return channelTargetName(channel);
}

/** The header and the menu's accessible name, from the same words. */
function headerOf(msg: Message): { header: MenuHeader; ariaLabel: string } {
  const name = authorName(msg);
  const time = formatClockTime(msg.timestamp);
  const channel = channelName(msg);
  const detail =
    channel === null
      ? messageMenuText("deckTargetNoChannel", { name, time })
      : messageMenuText("deckTarget", { name, time, channel });
  const ariaLabel =
    channel === null
      ? messageMenuText("deckLabelNoChannel", { name, time })
      : messageMenuText("deckLabel", { name, time, channel });
  return { header: { eyebrow: messageMenuText("deckEyebrow"), detail }, ariaLabel };
}

/** Whether the signed-in user has reacted to `msg` with `emoji`. */
function reacted(msg: Message, emoji: string): boolean {
  return msg.reactions.some((r) => r.emoji === emoji && r.me);
}

/** One row with its Deck additions: a key, the Moderate label, or a check state. */
function deckItem(item: ContextMenuItem, msg: Message, needsHeading: boolean): ContextMenuItem {
  const testId = item.testId ?? "";
  const key = KEYS[testId];
  return {
    ...item,
    ...(key !== undefined ? { key } : {}),
    ...(key === "Delete" ? { keyLabel: messageMenuText("deleteKey") } : {}),
    ...(needsHeading ? { heading: messageMenuText("moderate") } : {}),
    ...(testId.startsWith(QUICK_PREFIX)
      ? { checked: reacted(msg, testId.slice(QUICK_PREFIX.length)) }
      : {}),
  };
}

/**
 * The Deck version of a built message menu, for `msg` as it is now: the same
 * rows in the same order, with keys, the Moderate label on the first of
 * Delete and Report, and checked quick reactions. While `owner` lives, the
 * message's row carries `menu-target`; whichever path closes the menu, the
 * class comes off the row that is on the page then.
 */
function deckMessageMenu(built: BuiltMenu, msg: Message, owner: Disposable): MessageMenuParts {
  let headed = false;
  const items = built.items.map((entry): MenuEntry => {
    if ("separator" in entry) return entry;
    const needsHeading = !headed && MODERATION.has(entry.testId ?? "");
    if (needsHeading) headed = true;
    return deckItem(entry, msg, needsHeading);
  });
  rowOf(msg.id)?.classList.add(MENU_TARGET_CLASS);
  owner.addCleanup(() => rowOf(msg.id)?.classList.remove(MENU_TARGET_CLASS));
  return { items, group: built.group, ...headerOf(msg) };
}

/**
 * The rows, header and name the desktop menu opens with: the Deck version in
 * Command Deck on a desktop, checked now, at open; otherwise the rows as built,
 * under today's name, and nothing else.
 */
export function messageMenuParts(
  built: BuiltMenu,
  msg: Message,
  owner: Disposable,
): MessageMenuParts {
  if (!isDeckDesktop()) return { ...built, ariaLabel: messageMenuText("label") };
  return deckMessageMenu(built, msg, owner);
}
