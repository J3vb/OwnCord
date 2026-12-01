/**
 * The Deck dock's room line: the voice room, how many are in it and the
 * call's security, as "Gaming · 4/8 · Secured", with its spoken form.
 */
import { summaryUsers, type RoomInfoModel } from "../../deck/roomInfoModel";
import { roomInfoText } from "../../../i18n/roomInfo";
import { callDeckText } from "../../../i18n/callDeck";

export interface DockLine {
  readonly text: string;
  readonly sr: string;
}

const EMPTY: DockLine = { text: "", sr: "" };

/** The room line for `model`; empty when you are in no server voice room. */
export function dockLine(model: RoomInfoModel | null): DockLine {
  if (model === null) return EMPTY;
  const users = summaryUsers(model);
  const security = model.security;
  return {
    text: [model.roomName, users.text, security.word].join(roomInfoText("join")),
    sr: callDeckText("dock.lineSr", {
      room: model.roomName,
      users: users.sr,
      security: security.sr,
    }),
  };
}
