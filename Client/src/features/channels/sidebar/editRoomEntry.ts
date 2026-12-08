/** The channel menu's Edit Room entry, offered only to a temporary room's owner. */

import { shellText } from "../../../i18n/shell";
import type { Channel } from "@stores/channels.store";
import { authStore } from "@stores/auth.store";
import type { AddMenuItem } from "./menuItemAdder";

/** Whether the signed-in user owns this temporary room: the server lets only them edit it. */
export function ownsTempRoom(channel: Channel): boolean {
  const self = authStore.getState().user?.id ?? 0;
  return channel.tempRoom === true && self > 0 && channel.tempOwnerId === self;
}

/** Edit Room, the room owner's entry at the head of the management section. */
export function appendEditRoom(
  addItem: AddMenuItem,
  channel: Channel,
  onEditRoom: ((channel: Channel) => void) | undefined,
  shown: boolean,
): void {
  if (!shown || onEditRoom === undefined) return;
  addItem(
    shellText("channel.editRoom"),
    "context-menu-item",
    "ctx-edit-room",
    () => onEditRoom(channel),
    "pencil",
  );
}
