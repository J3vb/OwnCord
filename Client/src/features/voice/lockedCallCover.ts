/**
 * The call's screen on a locked phone (`lockedPhone.ts`): an opaque view over
 * the whole page with the ring's Decline and Accept, the call's Mute, speaker
 * and Leave, and "Open app", which asks for the unlock. It has no way to be
 * closed from the page: Back and Escape do nothing here, and it goes only
 * when the host says the phone is unlocked.
 *
 * It draws what the main page hands in (`lockedCallSource.ts`), the voice
 * store and the phone's sound routes, on every layout.
 */

import { Disposable } from "../../lib/disposable";
import { appendChildren, createElement, setText } from "../../lib/dom";
import { createIcon, type IconName } from "../../lib/icons";
import { isImeCommit } from "../../lib/text/ime";
import { applyDialogSemantics, focusDialog, trapFocus } from "../../lib/ui/a11y";
import { claimBack, type BackClaim } from "../../lib/ui/backHistory";
import { isSelfMuted, voiceStore, type VoiceState } from "../../stores/voice.store";
import { voiceText } from "../../i18n/voice";
import type { MobileAudioState } from "../../platform/contracts/mobileAudio";
import { desktop } from "../../platform/desktop";
import { mobileRouteStore, pickRoute } from "./mobileRoutes";
import { COVER_CLASS } from "./lockedPhone";
import { callHeldForRejoin, onCallRejoinHoldChange } from "./rejoinHold";
import {
  lockedCallControls,
  onLockedCallChange,
  type LockedCallControls,
} from "./lockedCallSource";

interface Button {
  readonly wrap: HTMLElement;
  readonly btn: HTMLButtonElement;
  readonly label: HTMLElement;
}

function roundButton(
  kind: string,
  icon: IconName,
  label: string,
  onClick: () => void,
  signal: AbortSignal,
): Button {
  const wrap = createElement("div", { class: "incoming-call-screen__choice" });
  const btn = createElement("button", {
    type: "button",
    class: `incoming-call-screen__round locked-call-cover__round locked-call-cover__round--${kind}`,
    "aria-label": label,
    "data-testid": `locked-call-${kind}`,
  });
  btn.appendChild(createIcon(icon, 28));
  btn.addEventListener("click", onClick, { signal });
  const text = createElement("span", { class: "incoming-call-screen__label" }, label);
  wrap.append(btn, text);
  return { wrap, btn, label: text };
}

function inCall(voice: VoiceState): boolean {
  return voice.currentChannelId !== null || voice.voiceStatus !== "idle";
}

/** The speaker shows when the phone can route a call there. */
function speakerShown(host: MobileAudioState, voice: VoiceState): boolean {
  return host.supported && host.routes.some((r) => r.kind === "speaker") && inCall(voice);
}

/** Off the speaker: the earpiece, or whatever else the phone offers. */
function awayFromSpeaker(host: MobileAudioState): void {
  const other =
    host.routes.find((r) => r.kind === "earpiece") ?? host.routes.find((r) => r.kind !== "speaker");
  if (other !== undefined) pickRoute(other.kind);
}

/** Back stays here: each Back is taken again at once. Returns what gives it
 *  up. */
function holdBack(signal: AbortSignal): () => void {
  let claim: BackClaim | null = null;
  const hold = (): void => {
    claim?.release();
    claim = claimBack(hold, signal);
  };
  hold();
  return () => claim?.release();
}

/** A button that acts on the main page's controls, when it has handed them in. */
function act(pick: (c: LockedCallControls) => void): () => void {
  return () => {
    const controls = lockedCallControls();
    if (controls !== null) pick(controls);
  };
}

export interface LockedCallCover {
  close(): void;
}

export function openLockedCallCover(): LockedCallCover {
  const owner = new Disposable();
  const signal = owner.signal;

  const root = createElement("div", {
    class: `incoming-call-screen ${COVER_CLASS}`,
    "data-testid": "locked-call-cover",
  });
  applyDialogSemantics(root, { label: voiceText("lockedCall.label") });

  const title = createElement("div", {
    class: "incoming-call-screen__title",
    "data-testid": "locked-call-title",
  });
  const subtitle = createElement("div", { class: "incoming-call-screen__subtitle" });
  const who = createElement("div", { class: "incoming-call-screen__who" });
  appendChildren(who, createIcon("lock", 32), title, subtitle);

  const ringRow = createElement("div", { class: "incoming-call-screen__choices" });
  const decline = roundButton(
    "decline",
    "phone-off",
    voiceText("call.decline"),
    act((c) => c.decline()),
    signal,
  );
  const accept = roundButton(
    "accept",
    "phone",
    voiceText("call.accept"),
    act((c) => c.accept()),
    signal,
  );
  appendChildren(ringRow, decline.wrap, accept.wrap);

  const callRow = createElement("div", { class: "incoming-call-screen__choices" });
  const mute = roundButton(
    "mute",
    "mic",
    voiceText("widget.control.mute"),
    act((c) => c.toggleMute()),
    signal,
  );
  const speaker = roundButton(
    "speaker",
    "volume-2",
    voiceText("route.speaker"),
    () => {
      const host = mobileRouteStore.getState();
      if (host.active === "speaker") awayFromSpeaker(host);
      else pickRoute("speaker");
    },
    signal,
  );
  const leave = roundButton(
    "leave",
    "phone-off",
    voiceText("callBar.leave"),
    act((c) => c.leave()),
    signal,
  );
  appendChildren(callRow, mute.wrap, speaker.wrap, leave.wrap);

  const open = createElement(
    "button",
    { type: "button", class: "incoming-call-screen__video", "data-testid": "locked-call-open" },
    voiceText("lockedCall.openApp"),
  );
  open.addEventListener("click", () => desktop.callService.unlock(), { signal });

  appendChildren(root, who, ringRow, callRow, open);

  /** The mute drawn last: the voice store changes often (who speaks). */
  let drawnMuted: boolean | null = null;

  function drawCall(voice: VoiceState, host: MobileAudioState): void {
    const muted = isSelfMuted(voice);
    if (muted !== drawnMuted) {
      drawnMuted = muted;
      const muteLabel = voiceText(muted ? "widget.control.unmute" : "widget.control.mute");
      mute.btn.replaceChildren(createIcon(muted ? "mic-off" : "mic", 28));
      mute.btn.setAttribute("aria-label", muteLabel);
      mute.btn.setAttribute("aria-pressed", String(muted));
      setText(mute.label, muteLabel);
    }
    speaker.wrap.hidden = !speakerShown(host, voice);
    speaker.btn.setAttribute("aria-pressed", String(host.active === "speaker"));
  }

  function draw(): void {
    const controls = lockedCallControls();
    const ring = controls?.ring() ?? null;
    const voice = voiceStore.getState();
    // A call held for a restart rejoin still has its Mute and Leave.
    const calling = controls !== null && (inCall(voice) || callHeldForRejoin());
    ringRow.hidden = ring === null;
    callRow.hidden = !calling;
    if (ring !== null) {
      // setText, never innerHTML: the names are user-controlled.
      setText(title, ring.title);
      setText(subtitle, ring.subtitle);
    } else {
      setText(title, voiceText(calling ? "call.inProgress" : "lockedCall.title"));
      // No page to answer from yet (a ring that started the app is still
      // signing in): the call's notification answers it meanwhile.
      setText(subtitle, voiceText(controls === null ? "lockedCall.waiting" : "lockedCall.hint"));
    }
    if (calling) drawCall(voice, mobileRouteStore.getState());
  }

  draw();
  onLockedCallChange(signal, draw);
  const unsubs = [
    voiceStore.subscribe(draw),
    mobileRouteStore.subscribe(draw),
    onCallRejoinHoldChange(draw),
  ];
  owner.addCleanup(() => {
    for (const unsub of unsubs) unsub();
  });

  document.body.appendChild(root);
  focusDialog(root, () => null);
  trapFocus(root, signal);
  // Escape closes nothing here, nor anything under it.
  root.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || isImeCommit(e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { signal },
  );
  owner.addCleanup(holdBack(signal));
  owner.addCleanup(() => root.remove());

  return { close: () => owner.destroy() };
}
