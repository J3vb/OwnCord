/**
 * The header of the member right-click menu in Command Deck on a desktop
 * ("MEMBER  Alice"): the name the member list shows, read when the menu opens.
 * Its own module so it loads with the lazy member menu, not the main page.
 */

import type { MenuHeader } from "@lib/ui/contextMenu";
import { memberDisplayName, membersStore } from "@stores/members.store";
import { shellText } from "../../i18n/shell";

/** "Member" and the member's display name; the username when the member has left the list. */
export function memberMenuHeader(target: {
  readonly userId: number;
  readonly username: string;
}): MenuHeader {
  const member = membersStore.getState().members.get(target.userId);
  const name = member === undefined ? target.username : memberDisplayName(member);
  return { eyebrow: shellText("menu.member"), detail: name };
}
