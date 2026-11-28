/**
 * The header of the channel right-click menu in Command Deck on a desktop
 * ("CHANNEL  #general"), and the channel's name as a menu writes it: "#name"
 * for a text room, a voice room's own name. The message menu's header names
 * its channel the same way.
 */

import type { MenuHeader } from "@lib/ui/contextMenu";
import { channelsStore, type Channel } from "@stores/channels.store";
import { shellText } from "../../i18n/shell";

/** "#general", or a voice room's own name ("Lounge"). */
export function channelTargetName(channel: Pick<Channel, "type" | "name">): string {
  return channel.type === "voice"
    ? channel.name
    : shellText("menu.channelTarget", { name: channel.name });
}

/** The header for `channel`'s menu, named as the store has it now: a row can
 *  outlive a rename, so the name it was drawn with may be old. */
export function channelMenuHeader(channel: Channel): MenuHeader {
  const live = channelsStore.getState().channels.get(channel.id) ?? channel;
  return { eyebrow: shellText("menu.channel"), detail: channelTargetName(live) };
}
