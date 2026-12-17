/** The fields a DM row's profile picture reads, as plain values the row reconciler compares. */
import type { RowModel } from "@lib/net/reconcile";
import type { DmChannel } from "@stores/dm.store";
import { dmConversationOf } from "./SidebarDmHelpers";

export interface DmAvatarFields extends RowModel {
  readonly avatar: string | null;
  readonly avatarColor: string | null;
  readonly icon: string | null;
  readonly participants: readonly {
    readonly id: number;
    readonly username: string;
    readonly avatar: string | null;
  }[];
}

export function dmAvatarFields(dm: DmChannel): DmAvatarFields {
  const convo = dmConversationOf(dm, null);
  return {
    avatar: convo.avatar,
    avatarColor: convo.avatarColor ?? null,
    icon: convo.icon ?? null,
    participants: (convo.participants ?? []).map((p) => ({ ...p })),
  };
}
