// Safety handler bodies, called only from app/dispatcher.ts.
import { showToast } from "../../lib/ui/toast";
import { safetyText } from "../../i18n/safety";
import { formatUntil } from "./timeText";
import type { DispatchApi, Payload, WsRoute } from "../connection/dispatchContext";
import {
  addNotice,
  applyAppealStatus,
  confirmTimeout,
  refreshOwnModeration,
  setActiveTimeout,
  setReadyNotices,
} from "./store";
import { setNewMemberWait } from "./newMemberWait";
import { WsErrorCode, ServerMessageType as S } from "@lib/protocolTypes";
import { uiStore } from "@stores/ui.store";
import { route } from "../connection/dispatchContext";

type SafetyApi = DispatchApi | undefined;

function refresh(api: SafetyApi): void {
  const getOwnModeration = api?.getOwnModeration?.bind(api);
  const getMyAppeals = api?.getMyAppeals?.bind(api);
  if (getOwnModeration !== undefined) refreshOwnModeration({ getOwnModeration, getMyAppeals });
}

/** Every ready (first connect and each reconnect): notices, then the authoritative history. */
export function applyReadySafety(api: SafetyApi, payload: Payload<"ready">): void {
  setReadyNotices(payload.notices ?? []);
  // After the server clock (applyReadyReadPointer): the wait is read on it.
  setNewMemberWait(payload.new_member_wait_until);
  refresh(api);
}

/**
 * auth_ok on a resumed connection: the server replays sequenced frames and
 * sends no ready, and mod_action is never replayed, so re-read the history.
 */
export function refreshSafetyOnResume(api: SafetyApi, payload: Payload<"auth_ok">): void {
  if (payload.replay_source === "buffer" || payload.replay_source === "db") refresh(api);
}

/** A live warning, timeout or lift. Announced once: a duplicate frame is ignored. */
export function handleModAction(api: SafetyApi, payload: Payload<"mod_action">): void {
  if (payload.kind === "warning") {
    // The notice banner already shows the warning; only the settings
    // overlay hides it, so that is the one view that still needs a toast.
    const fresh = addNotice(payload.id, payload.reason, new Date().toISOString());
    if (fresh && uiStore.getState().settingsOpen) {
      showToast(safetyText("toast.warning", { reason: payload.reason }), "warning");
    }
  } else if (payload.expires_at === null) {
    setActiveTimeout(null);
  } else {
    confirmTimeout(payload.id, payload.expires_at);
    setActiveTimeout(payload.expires_at);
    showToast(safetyText("toast.timeout", { time: formatUntil(payload.expires_at) }), "warning");
  }
  refresh(api);
}

/** The server refused an action with TIMED_OUT: learn or revalidate the expiry. */
export function handleTimedOutRefusal(api: SafetyApi, payload: Payload<"error">): void {
  if (payload.code !== WsErrorCode.TIMED_OUT) return;
  confirmTimeout(null);
  refresh(api);
}

/** The caller's own appeal changed: show it now, then re-read (an overturn lifts or acknowledges). */
export function handleAppealStatus(api: SafetyApi, payload: Payload<"appeal_status">): void {
  applyAppealStatus(payload);
  refresh(api);
}

// A warning or timeout on this user, and their own appeal changing state.
export const wsRoutes: readonly WsRoute[] = [
  route(S.MOD_ACTION, (c) => (p) => handleModAction(c.api, p)),
  route(S.APPEAL_STATUS, (c) => (p) => handleAppealStatus(c.api, p)),
];
