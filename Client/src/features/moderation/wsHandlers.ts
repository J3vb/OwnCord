// Moderation Center handler bodies, called only from app/dispatcher.ts.
import type { Payload, WsRoute } from "../connection/dispatchContext";
import type { ReadyPayload } from "@lib/types";
import { noteAppealChange, noteQueueChange, raiseJoinAlarm, setMemberTimeouts } from "./store";
import { route } from "../connection/dispatchContext";
import { ServerMessageType as S } from "@lib/protocolTypes";

/** A report-queue or appeal-queue change: each bumps only its own view's signal. */
export function handleModQueue(payload: Payload<"mod_queue">): void {
  if (typeof payload.report_id === "string") noteQueueChange();
  if (typeof payload.appeal_id === "string") noteAppealChange();
}

/** member_timeouts: the viewer's active-timeout list, replaced wholesale (3C-7c). */
export function handleMemberTimeouts(payload: Payload<"member_timeouts">): void {
  setMemberTimeouts(payload.timeouts);
}

/** join_alarm: many new accounts joined at once; staff get the banner. */
export function handleJoinAlarm(payload: Payload<"join_alarm">): void {
  raiseJoinAlarm({
    count: payload.count,
    minutes: payload.minutes,
    lockdown: payload.lockdown,
  });
}

/** Every ready replaces the map; one without the field (an old server) clears it to "unknown". */
export function applyReadyMemberTimeouts(payload: ReadyPayload): void {
  setMemberTimeouts(payload.member_timeouts);
}

// mod_queue tells an open Moderation Center to re-read; member_timeouts
// replaces the active-timeout list wholesale; join_alarm raises the banner.
export const wsRoutes: readonly WsRoute[] = [
  route(S.MOD_QUEUE, () => handleModQueue),
  route(S.MEMBER_TIMEOUTS, () => handleMemberTimeouts),
  route(S.JOIN_ALARM, () => handleJoinAlarm),
];
