/**
 * The join alarm's banner, for staff: many new accounts joined at once (a
 * join_alarm frame). It says how many and in what window, and whether the
 * lockdown switched on by itself, and offers Lock down (Manage Server only,
 * one hour), Review new members (the admin panel's Members page, newest
 * accounts last in its id order) and Dismiss. Loaded on demand with the page;
 * the alarm itself lives in the moderation store.
 */

import type { ApiClient } from "@lib/api";
import { openAdminPanel } from "@lib/adminPanel";
import { createElement, setText } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import { showToast } from "@lib/ui/toast";
import { Permission } from "@lib/types";
import { currentUserHasPermission } from "@stores/permissions";
import { authStore } from "@stores/auth.store";
import { channelsStore } from "@stores/channels.store";
import { moderationText as t } from "../../i18n/moderation";
import { shellText } from "../../i18n/shell";
import { dismissJoinAlarm, joinAlarmStore, noteJoinAlarmLockdown, type JoinAlarm } from "./store";

export type JoinAlarmApi = Pick<ApiClient, "startLockdown" | "getConfig">;

/** One hour: the length the banner's Lock down asks for. */
export const BANNER_LOCKDOWN_MINUTES = 60;

/** The banner's headline and, when the lockdown is on, the line saying so. */
export function joinAlarmLines(alarm: JoinAlarm): { title: string; lockdown: string | null } {
  const window = t("joinAlarm.window", { count: alarm.minutes });
  return {
    title: t("joinAlarm.title", { count: alarm.count, window }),
    lockdown: alarm.lockdown ? t("joinAlarm.lockdownOn") : null,
  };
}

function button(label: string, testId: string, cls: string): HTMLButtonElement {
  return createElement("button", { type: "button", class: cls, "data-testid": testId }, label);
}

/**
 * Mount the banner at the top of `root` and keep it in step with the alarm.
 * Returns the stopper, which removes it.
 */
export function startJoinAlarmBanner(root: HTMLElement, api: JoinAlarmApi): () => void {
  const life = new Disposable();
  const el = createElement("section", {
    class: "moderation-notices join-alarm",
    "data-testid": "join-alarm",
    "aria-label": t("joinAlarm.label"),
  });
  el.hidden = true;
  const row = createElement("div", { class: "moderation-notice", role: "group" });
  const title = createElement("p", { class: "moderation-notice-title" });
  const detail = createElement("p", { class: "moderation-notice-reason" });
  const lock = button(
    t("joinAlarm.lockDown"),
    "join-alarm-lockdown",
    "ac-btn moderation-notice-ack",
  );
  const review = button(t("joinAlarm.review"), "join-alarm-review", "moderation-notice-link");
  const dismiss = button(t("joinAlarm.dismiss"), "join-alarm-dismiss", "moderation-notice-link");
  const actions = createElement("div", { class: "moderation-notice-actions" });
  actions.append(lock, review, dismiss);
  // Announces a new alarm once; the banner itself is not a live region.
  const announcer = createElement("div", { class: "sr-only", role: "status" });
  row.append(title, detail, actions);
  el.append(row, announcer);
  root.insertBefore(el, root.querySelector(":scope > .app"));

  let locking = false;
  let shownId = joinAlarmStore.getState()?.id ?? 0;

  function render(alarm: JoinAlarm | null, announce: boolean): void {
    el.hidden = alarm === null;
    el.classList.toggle("visible", alarm !== null);
    if (alarm === null) return;
    const lines = joinAlarmLines(alarm);
    setText(title, lines.title);
    setText(detail, lines.lockdown ?? "");
    detail.hidden = lines.lockdown === null;
    lock.hidden = alarm.lockdown || !currentUserHasPermission(Permission.MANAGE_SERVER);
    if (announce) setText(announcer, lines.title);
  }

  async function lockDown(): Promise<void> {
    if (locking) return;
    locking = true;
    lock.setAttribute("aria-busy", "true");
    setText(lock, t("joinAlarm.lockingDown"));
    try {
      await api.startLockdown(BANNER_LOCKDOWN_MINUTES, life.signal);
      if (life.signal.aborted) return;
      noteJoinAlarmLockdown();
    } catch {
      if (life.signal.aborted) return;
      showToast(t("joinAlarm.lockFailed"), "error");
    } finally {
      locking = false;
      lock.removeAttribute("aria-busy");
      setText(lock, t("joinAlarm.lockDown"));
    }
  }

  function openReview(): void {
    const host = api.getConfig().host ?? "";
    if (host === "") {
      showToast(shellText("audit.notConnected"), "error");
      return;
    }
    void openAdminPanel(host, "users").catch(() => {
      showToast(shellText("audit.openFailed"), "error");
    });
  }

  life.onEvent(lock, "click", () => void lockDown());
  life.onEvent(review, "click", openReview);
  life.onEvent(dismiss, "click", dismissJoinAlarm);
  life.addCleanup(
    joinAlarmStore.subscribe((alarm) => {
      // Only an alarm not shown before is announced, not Lock down's update.
      const fresh = alarm !== null && alarm.id !== shownId;
      if (alarm !== null) shownId = alarm.id;
      render(alarm, fresh);
    }),
  );
  // Lock down follows the viewer's permissions: a ready, a roles_update or
  // a change to their own roles can grant or take Manage Server.
  const rerender = (): void => render(joinAlarmStore.getState(), false);
  life.onStoreChange(authStore, (s) => s.user, rerender);
  life.onStoreChange(channelsStore, (s) => s.roles, rerender);
  life.addCleanup(() => el.remove());
  render(joinAlarmStore.getState(), false);
  return () => life.destroy();
}
