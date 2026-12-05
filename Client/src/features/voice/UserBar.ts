/**
 * UserBar component — shows current user info at the bottom of the sidebar.
 * Subscribes to authStore for user data. Settings button opens settings overlay.
 */

import { createElement, appendChildren, setText } from "@lib/dom";
import { createIcon, swapIcon } from "@lib/icons";
import type { MountableComponent } from "@lib/text/safeRender";
import { Disposable } from "@lib/disposable";
import { authStore } from "@stores/auth.store";
import { membersStore, type MembersState } from "@stores/members.store";
import { voiceStore, type VoiceState } from "@stores/voice.store";
import { openSettings, uiStore } from "@stores/ui.store";
import { createSelfProfileCard, type SelfProfileCard } from "../profiles/SelfProfileCard";
import type { UserStatus } from "@lib/types";
import {
  isTimedStatus,
  loadCustomStatus,
  loadUserStatus,
  onUserStatusChange,
  saveCustomStatus,
  saveStatusTimer,
  saveUserStatus,
} from "@lib/presence/userStatus";
import { parseExpiry } from "../presence/statusDefs";
import { avatarInitial, resolveDisplayName } from "@lib/ui/avatar";
import { applyStatusIndicator, showsPhone } from "@lib/ui/statusIndicator";
import {
  avatarAnimationMode,
  isRenderableAvatar,
  pickAvatarColor,
  setAvatarSource,
} from "../profiles/avatar";
import { recoverEvictedImage, resolveServerUrl } from "../messaging/content/attachments";
import { avatarFetchUrl, fetchAvatarObjectUrl } from "../profiles/avatarSource";
import type { WsClient } from "@lib/ws";
import type { PresenceSender } from "../presence/presence";
import { shellText } from "../../i18n/shell";
import { voiceText } from "../../i18n/voice";
import { micControlState } from "./voiceStatusText";
import { portalText } from "../../i18n/portal";
import { createTalkSlot } from "./talkSlot";

export interface UserBarOptions {
  readonly onDisconnect?: () => void;
  readonly ws?: WsClient | null;
  /**
   * The session's single shared presence sender (MainPage owns the instance
   * and threads it to every producer — auto-idle, the settings Account tab,
   * and the profile card). Sending straight through `ws` instead would bypass the
   * presence rate limiter's client-side token *and* its retry, so a frame
   * the server drops (1 update / 10s, keyed by user id — service/
   * channel.go) is lost for the rest of the session instead of retried.
   * Required, alongside `ws`, for the card's status controls to be enabled.
   */
  readonly presenceSender?: PresenceSender | null;
  /** The mic and headphone buttons. They work in a call or not: outside one
   *  they only change the saved state the next join starts with. */
  readonly onMuteToggle?: () => void;
  readonly onDeafenToggle?: () => void;
}

/**
 * The signed-in user's custom status as the server told it to us, or `null`
 * when no user is loaded yet (before the first `ready`/auth_ok). `null` is
 * the only case callers should fall back to the localStorage pref for —
 * once a user is loaded, its `custom_status` (even "") is authoritative and
 * must not be second-guessed against a value that may belong to a different
 * account or server.
 */
function serverCustomStatus(): string | null {
  const user = authStore.getState().user;
  return user !== null ? (user.custom_status ?? "") : null;
}

/**
 * When your own custom status clears itself. Your member entry first (the
 * optimistic apply of a "Clear after" and a change from another device write
 * it, `null` meaning none), then auth_ok's, which is where the server states
 * it on a fresh connection.
 */
function ownCustomStatusExpiresAt(): string | null {
  const user = authStore.getState().user;
  const m = user === null ? undefined : membersStore.getState().members.get(user.id);
  if (m?.customStatusExpiresAt !== undefined) return m.customStatusExpiresAt;
  return user?.custom_status_expires_at ?? null;
}

/** Status labels for the line under the username. */
const STATUS_TEXT = {
  online: "status.online",
  idle: "status.idle",
  dnd: "status.dnd",
  invisible: "status.invisible",
  offline: "status.offline",
} as const satisfies Readonly<Record<UserStatus, string>>;

/** Paint the mic and headphone buttons from the voice store. A moderator's
 *  mute or deafen is not ours to lift (the server refuses it), so its button
 *  is disabled and says why. In a call joined listen-only there is no mic to
 *  mute, and an idle push-to-talk key reads as its own state, not a mute. */
function renderVoiceControls(muteBtn: HTMLButtonElement, deafenBtn: HTMLButtonElement): void {
  const voice = voiceStore.getState();
  const serverDeafened = voice.localServerDeafened === true;
  const mic = micControlState(voice);

  muteBtn.classList.toggle("active-ctrl", mic.userMuted);
  muteBtn.classList.toggle("ptt-gated", mic.pttGated);
  muteBtn.classList.toggle("ub-listen-only", mic.listenOnly);
  swapIcon(muteBtn, mic.micOff ? "mic-off" : "mic");
  muteBtn.setAttribute("aria-pressed", String(mic.pressed));
  muteBtn.disabled = mic.disabled;
  muteBtn.title = mic.title;

  deafenBtn.classList.toggle("active-ctrl", voice.localDeafened);
  swapIcon(deafenBtn, voice.localDeafened ? "headphones-off" : "headphones");
  deafenBtn.setAttribute("aria-pressed", String(voice.localDeafened));
  deafenBtn.disabled = serverDeafened;
  deafenBtn.title = serverDeafened
    ? voiceText("widget.deafenedByModerator")
    : voiceText(voice.localDeafened ? "widget.control.undeafen" : "widget.control.deafen");
}

/** Everything renderVoiceControls reads, as one comparable key. */
function voiceControlsKey(s: VoiceState): string {
  return [
    s.currentChannelId !== null,
    s.localMuted,
    s.localDeafened,
    s.localServerMuted === true,
    s.localServerDeafened === true,
    s.listenOnly,
    s.pttGated === true,
    s.inAfkChannel === true,
    s.phoneCallHold === true,
  ].join("|");
}

/** The same speaking ring as the user's own voice-channel row, while their
 *  mic is live: never through a mute, a deafen or a released push-to-talk. */
function selfSpeaking(s: VoiceState): boolean {
  const id = authStore.getState().user?.id;
  const self =
    s.currentChannelId === null || id === undefined
      ? undefined
      : s.voiceUsers.get(s.currentChannelId)?.get(id);
  return self?.speaking === true && !s.localMuted && !s.localDeafened && s.pttGated !== true;
}

/** Whether the signed-in user's own member entry is on the phone app. */
function ownMobile(s: MembersState): boolean {
  const id = authStore.getState().user?.id;
  return id !== undefined && s.members.get(id)?.mobile === true;
}

export function createUserBar(options?: UserBarOptions): MountableComponent {
  const disposable = new Disposable();
  let root: HTMLDivElement | null = null;

  // Element references for targeted updates
  let avatarEl: HTMLDivElement | null = null;
  let avatarTextEl: HTMLSpanElement | null = null;
  let avatarImgEl: HTMLImageElement | null = null;
  /** Avatar URL currently rendered, so a re-render for an unrelated auth
   *  change doesn't re-fetch the same picture. */
  let renderedAvatarUrl: string | null = null;
  let nameEl: HTMLSpanElement | null = null;
  let statusEl: HTMLSpanElement | null = null;
  let profileCard: SelfProfileCard | null = null;

  /** Swap the letter for the uploaded picture, or back again. */
  function renderAvatar(subject: {
    username: string;
    displayName: string | null;
    avatar: string | null;
  }): void {
    if (avatarEl === null) return;
    if (avatarTextEl !== null) setText(avatarTextEl, avatarInitial(subject));
    // The letter's colour is the one every other surface gives this user; a
    // new identity with no picture repaints it even when the URL is unchanged.
    const letterBackground = pickAvatarColor(subject.username);
    if (avatarImgEl === null) avatarEl.style.background = letterBackground;

    const url = isRenderableAvatar(subject.avatar) ? resolveServerUrl(subject.avatar) : null;
    if (url === renderedAvatarUrl) return;
    renderedAvatarUrl = url;

    if (avatarImgEl !== null) {
      avatarImgEl.remove();
      avatarImgEl = null;
    }
    if (url === null) {
      if (avatarTextEl !== null) avatarTextEl.style.display = "";
      avatarEl.style.background = letterBackground;
      return;
    }
    void fetchAvatarObjectUrl(url, 128).then(async (objectUrl) => {
      // The URL may have changed again (or the bar been torn down) while the
      // bytes were in flight.
      const current = (): boolean => avatarEl !== null && renderedAvatarUrl === url;
      if (objectUrl === null || !current()) return;
      const img = createElement("img", { class: "avatar-img", alt: subject.username });
      recoverEvictedImage(img, { url: avatarFetchUrl(url, 128) });
      const el = avatarEl;
      if (el === null) return;
      const mode = (): ReturnType<typeof avatarAnimationMode> => avatarAnimationMode(el);
      if (!(await setAvatarSource(img, objectUrl, mode, current, undefined, url))) return;
      avatarImgEl = img;
      if (avatarTextEl !== null) avatarTextEl.style.display = "none";
      el.style.background = "transparent";
      el.insertBefore(img, el.firstChild);
    });
  }

  function updateFromState(): void {
    const state = authStore.getState();
    const user = state.user;
    const subject = {
      username: user?.username ?? shellText("common.unknown"),
      displayName: user?.display_name ?? null,
      avatar: user?.avatar ?? null,
    };

    renderAvatar(subject);
    if (nameEl !== null) {
      const name = resolveDisplayName(subject);
      setText(nameEl, name);
      // The name is clipped to the card's width; the full text stays reachable.
      nameEl.title = name;
    }
    if (statusEl !== null) {
      // The bar shows the user's own chosen status, invisible included —
      // everyone else is told offline, but lying to the owner about their own
      // state is exactly the bug real invisible exists to fix.
      const text = shellText(
        state.isAuthenticated
          ? (STATUS_TEXT[loadUserStatus()] ?? "status.online")
          : "status.offline",
      );
      setText(statusEl, text);
    }
  }

  function mount(container: Element): void {
    root = createElement("div", { class: "user-bar", "data-testid": "user-bar" });

    avatarEl = createElement("div", {
      class: "ub-avatar",
      style: "position: relative;",
    });
    avatarTextEl = createElement("span", {});
    avatarEl.appendChild(avatarTextEl);

    // The avatar, its status dot and the name are one real button that opens
    // your own profile card: one status menu, whichever part is clicked.
    const self = createElement("div", { class: "ub-self" });
    const profileBtn = createElement("button", {
      class: "ub-profile-btn",
      type: "button",
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      "data-testid": "user-bar-profile",
    });
    const info = createElement("div", { class: "ub-info" });
    nameEl = createElement("span", { class: "ub-name", "data-testid": "user-bar-name" });
    statusEl = createElement("span", { class: "ub-status" });
    appendChildren(info, nameEl, statusEl);

    // The dot sits on the avatar's corner. The status line next to it already
    // says the same in words, so it is hidden from assistive tech.
    const dot = createElement("span", {
      class: "ub-status-dot",
      "aria-hidden": "true",
      "data-testid": "user-bar-status-dot",
    });
    let dotMobile = ownMobile(membersStore.getState());
    const paintDot = (): void => {
      const status = loadUserStatus();
      applyStatusIndicator(dot, status, dotMobile);
      if (!showsPhone(status, dotMobile)) dot.removeAttribute("title");
    };
    paintDot();
    // Your own dot is a phone while the server says you are on the phone app.
    disposable.onStoreChange(membersStore, ownMobile, (mobile: boolean) => {
      dotMobile = mobile;
      paintDot();
    });

    // A status can be sent only when the socket is live (store-backed status,
    // docs/architecture/ux §3) AND a presence sender was provided to send
    // through — without one, selecting a status would either be a silent
    // no-op or (worse) bypass the shared presence rate limiter and its retry.
    // `ws` is checked too since a sender without a live socket
    // behind it is not meaningfully usable either.
    const canSetStatus = (): boolean => {
      const ws = options?.ws;
      const sender = options?.presenceSender;
      return (
        ws !== undefined &&
        ws !== null &&
        sender !== undefined &&
        sender !== null &&
        uiStore.getState().connectionStatus === "connected"
      );
    };

    // One save path for every status control.
    function applyStatus(status: UserStatus, durationMs?: number): void {
      saveUserStatus(status);
      // After the save, which ends any earlier timer: this one reverts the
      // status to Online when it runs out (features/presence/statusTimer, started by the page).
      if (durationMs !== undefined && isTimedStatus(status)) {
        saveStatusTimer(status, Date.now() + durationMs);
      }
      updateFromState();
      const sender = options?.presenceSender;
      if (sender !== null && sender !== undefined && canSetStatus()) {
        // No custom_status field: a plain status change must leave whatever
        // text the user set standing. Routed through the shared sender
        // (not ws.send directly) so a frame the presence limiter's window
        // rejects is retried instead of lost — see features/presence/presence.
        sender.send(status);
      }
    }
    function applyCustomStatus(text: string, expiresInSeconds?: number): void {
      saveCustomStatus(text);
      const sender = options?.presenceSender;
      if (sender !== null && sender !== undefined && canSetStatus()) {
        sender.send(loadUserStatus(), text, expiresInSeconds);
      }
    }

    profileCard = createSelfProfileCard({
      trigger: profileBtn,
      canSetStatus,
      // Our own member entry first: the optimistic apply and the server echo
      // write it, while authStore.user.custom_status only moves at auth_ok
      // and on a rollback.
      getCustomStatus: () => {
        const id = authStore.getState().user?.id;
        const m = id === undefined ? undefined : membersStore.getState().members.get(id);
        const text =
          m !== undefined ? (m.customStatus ?? "") : (serverCustomStatus() ?? loadCustomStatus());
        // The server clears an expired status itself; until its broadcast
        // lands, do not show text whose time has already passed.
        const expiresAt = parseExpiry(ownCustomStatusExpiresAt());
        return expiresAt !== null && expiresAt <= Date.now() ? "" : text;
      },
      getCustomStatusExpiresAt: ownCustomStatusExpiresAt,
      onStatusChange: applyStatus,
      onCustomStatusChange: applyCustomStatus,
    });
    disposable.onEvent(profileBtn, "click", () => profileCard?.toggle());

    // Reflect status changes made on the settings Account tab.
    disposable.addCleanup(
      onUserStatusChange(
        () => {
          paintDot();
          updateFromState();
        },
        { signal: disposable.signal },
      ),
    );

    // While the connection is down the dot is dimmed: the card still opens,
    // but its status controls are inert until the socket is back.
    const paintConnection = (): void => {
      dot.classList.toggle("ub-status-dot--offline", !canSetStatus());
    };
    paintConnection();
    disposable.onStoreChange(
      uiStore,
      (s) => s.connectionStatus,
      () => paintConnection(),
    );

    appendChildren(profileBtn, avatarEl, dot, info);
    appendChildren(self, profileBtn);

    const buttons = createElement("div", { class: "ub-controls" });

    const onMuteToggle = options?.onMuteToggle;
    const onDeafenToggle = options?.onDeafenToggle;
    if (onMuteToggle !== undefined && onDeafenToggle !== undefined) {
      const muteBtn = createElement("button", {
        "aria-label": voiceText("widget.control.mute"),
        "data-testid": "ub-mute",
      });
      const deafenBtn = createElement("button", {
        "aria-label": voiceText("widget.control.deafen"),
        "data-testid": "ub-deafen",
      });
      disposable.onEvent(muteBtn, "click", () => onMuteToggle());
      disposable.onEvent(deafenBtn, "click", () => onDeafenToggle());
      renderVoiceControls(muteBtn, deafenBtn);
      disposable.onStoreChange(voiceStore, voiceControlsKey, () =>
        renderVoiceControls(muteBtn, deafenBtn),
      );
      appendChildren(buttons, muteBtn, deafenBtn);
      // Push to Talk in the Android app: a hold-to-talk button before Mute, so
      // a call that leaves no call bar on screen (a tablet) can still talk.
      const talkSlot = createTalkSlot("user");
      disposable.addCleanup(() => talkSlot.clear());
      talkSlot.attach(buttons, muteBtn);
    }

    const settingsBtn = createElement("button", {
      title: shellText("common.settings"),
      "aria-label": shellText("common.settings"),
    });
    settingsBtn.appendChild(createIcon("settings", 18));

    disposable.onEvent(settingsBtn, "click", () => {
      openSettings();
    });

    buttons.appendChild(settingsBtn);

    if (options?.onDisconnect !== undefined) {
      const disconnectFn = options.onDisconnect;
      // The portal serves one server, so the button signs out instead.
      const disconnectLabel = __OWNCORD_WEB__
        ? portalText("userBar.signOut")
        : shellText("quickSwitch.label");
      const disconnectBtn = createElement("button", {
        class: "ub-ctrl-btn",
        title: disconnectLabel,
        "aria-label": disconnectLabel,
        "data-testid": "disconnect-btn",
      });
      disconnectBtn.appendChild(createIcon("log-out", 18));
      disposable.onEvent(disconnectBtn, "click", () => disconnectFn());
      buttons.appendChild(disconnectBtn);
    }

    appendChildren(root, self, buttons);

    // Initial render
    updateFromState();

    avatarEl.classList.toggle("speaking", selfSpeaking(voiceStore.getState()));
    disposable.onStoreChange(voiceStore, selfSpeaking, (speaking: boolean) =>
      avatarEl?.classList.toggle("speaking", speaking),
    );

    // The open card follows the stores itself (SelfProfileCard); the bar only
    // repaints its own name, avatar and status line.
    disposable.onStoreChange(
      authStore,
      (s) => s.user,
      () => updateFromState(),
    );

    container.appendChild(root);
  }

  function destroy(): void {
    profileCard?.destroy();
    profileCard = null;
    disposable.destroy();
    if (root !== null) {
      root.remove();
      root = null;
    }
    avatarEl = null;
    avatarTextEl = null;
    avatarImgEl = null;
    renderedAvatarUrl = null;
    nameEl = null;
    statusEl = null;
  }

  return { mount, destroy };
}
