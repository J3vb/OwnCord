// The Android app over a locked phone: the page shows the call's own screen
// and nothing else, on every layout, until the host says the phone is
// unlocked. Back and Escape do not take it down; "Open app" asks the host for
// the unlock and changes nothing by itself. A locked phone with no ring, no
// call and the app not over the lock screen leaves the page alone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhoneLock } from "../../src/platform/contracts/callService";
import type { MobileAudioState } from "../../src/platform/contracts/mobileAudio";

const host = vi.hoisted(() => ({
  android: true,
  report: null as ((state: PhoneLock) => void) | null,
  unlock: vi.fn(),
  route: vi.fn(),
}));

vi.mock("../../src/lib/hostOs", () => ({ isAndroidApp: () => host.android }));
vi.mock("../../src/platform/desktop", () => ({
  desktop: {
    callService: {
      onLock: (_signal: AbortSignal, handler: (state: PhoneLock) => void) => {
        host.report = handler;
      },
      unlock: host.unlock,
    },
    mobileAudio: { setRoute: host.route },
  },
}));

// The shared Back history, replaced by a stub that records the claims.
const back = vi.hoisted(() => ({ claims: [] as Array<() => void> }));
vi.mock("../../src/lib/ui/backHistory", () => ({
  claimBack: (onBack: () => void) => {
    back.claims.push(onBack);
    return {
      release: () => {
        const at = back.claims.indexOf(onBack);
        if (at !== -1) back.claims.splice(at, 1);
      },
    };
  },
}));

import { installLockedPhone, setPageCall } from "../../src/features/voice/lockedPhone";
import * as source from "../../src/features/voice/lockedCallSource";
import type { LockedCallControls } from "../../src/features/voice/lockedCallSource";
import { voiceStore } from "../../src/stores/voice.store";
import { mobileRouteStore } from "../../src/features/voice/mobileRoutes";
import { Disposable } from "../../src/lib/disposable";
import { holdCallForRejoin, releaseCallRejoinHold } from "../../src/features/voice/rejoinHold";

let owner: Disposable;

const ROUTES: MobileAudioState = {
  supported: true,
  routes: [
    { kind: "earpiece", name: "" },
    { kind: "speaker", name: "" },
  ],
  active: "earpiece",
  manual: null,
  interrupted: false,
  lost: 0,
};

let page: HTMLElement;
let ring: { title: string; subtitle: string } | null;
const controls = {
  accept: vi.fn<() => void>(),
  decline: vi.fn<() => void>(),
  toggleMute: vi.fn<() => void>(),
  leave: vi.fn<() => void>(),
};

const cover = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-testid='locked-call-cover']");
const button = (id: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`[data-testid='locked-call-${id}']`)!;
const shown = (id: string): boolean => {
  const btn = button(id);
  return !btn.closest<HTMLElement>("[hidden]");
};
const coverUp = async (): Promise<HTMLElement> => {
  await vi.waitFor(() => expect(cover()).not.toBeNull());
  return cover()!;
};
const pageShut = (): boolean =>
  page.hasAttribute("inert") && document.documentElement.classList.contains("phone-locked");

/** The phone's Back, as the shared history runs it: the newest claim goes, then its onBack. */
function pressBack(): void {
  const top = back.claims.pop();
  top?.();
}

function provide(): void {
  const given: LockedCallControls = { ring: () => ring, ...controls };
  source.provideLockedCallControls(given, owner.signal);
}

/** What the host reports: locked, and over the lock screen unless said. */
function say(locked: boolean, overLock = true): void {
  host.report!({ locked, overLock });
}

beforeEach(() => {
  mobileRouteStore.setState(() => ROUTES);
  host.android = true;
  host.report = null;
  host.unlock.mockReset();
  host.route.mockReset();
  back.claims.length = 0;
  for (const fn of Object.values(controls)) fn.mockReset();
  ring = null;
  owner = new Disposable();
  page = document.createElement("div");
  page.id = "app";
  page.appendChild(document.createElement("button"));
  document.body.appendChild(page);
  voiceStore.setState((s) => ({
    ...s,
    currentChannelId: null,
    voiceStatus: "idle",
    localMuted: false,
  }));
});

afterEach(() => {
  releaseCallRejoinHold();
  // The phone unlocks: whatever the test left goes.
  host.report?.({ locked: false, overLock: false });
  owner.destroy();
  page.remove();
  document.body.replaceChildren();
});

describe("the app over a locked phone", () => {
  it("counts the phone as locked until the host says otherwise", async () => {
    installLockedPhone();
    expect(pageShut()).toBe(true);
    await coverUp();
    expect(button("open")).toBeTruthy();
    // Nothing of the page under it takes a tap or the focus.
    expect(page.hasAttribute("inert")).toBe(true);

    say(false);
    expect(cover()).toBeNull();
    expect(page.hasAttribute("inert")).toBe(false);
    expect(document.documentElement.classList.contains("phone-locked")).toBe(false);
  });

  it("shows a ring with Decline and Accept, which answer through the page", async () => {
    ring = { title: "Ada is calling", subtitle: "Incoming call" };
    provide();
    installLockedPhone();
    await coverUp();
    expect(document.querySelector("[data-testid='locked-call-title']")!.textContent).toBe(
      "Ada is calling",
    );
    expect(shown("accept")).toBe(true);
    expect(shown("decline")).toBe(true);
    expect(shown("leave")).toBe(false);

    button("accept").click();
    expect(controls.accept).toHaveBeenCalledOnce();
    button("decline").click();
    expect(controls.decline).toHaveBeenCalledOnce();
    expect(host.unlock).not.toHaveBeenCalled();
  });

  it("shows the call's Mute, speaker and Leave once the ring is answered", async () => {
    ring = { title: "Ada is calling", subtitle: "Incoming call" };
    provide();
    installLockedPhone();
    await coverUp();

    ring = null;
    source.refreshLockedCall();
    voiceStore.setState((s) => ({ ...s, currentChannelId: 100, voiceStatus: "connected" }));
    await vi.waitFor(() => expect(shown("mute")).toBe(true));
    expect(shown("accept")).toBe(false);
    expect(shown("speaker")).toBe(true);
    expect(shown("leave")).toBe(true);

    button("mute").click();
    expect(controls.toggleMute).toHaveBeenCalledOnce();
    voiceStore.setState((s) => ({ ...s, localMuted: true }));
    await vi.waitFor(() => expect(button("mute").getAttribute("aria-label")).toBe("Unmute"));
    button("speaker").click();
    expect(host.route).toHaveBeenCalledWith("speaker");
    button("leave").click();
    expect(controls.leave).toHaveBeenCalledOnce();
    // Still the call screen alone: none of these asks for the unlock.
    expect(host.unlock).not.toHaveBeenCalled();
    expect(pageShut()).toBe(true);
  });

  it("keeps Mute and Leave for a call held for a restart rejoin", async () => {
    provide();
    installLockedPhone();
    await coverUp();
    expect(shown("leave")).toBe(false);

    // The restart cleared the voice store; the call waits for its rejoin.
    holdCallForRejoin(Date.now() + 60_000);
    await vi.waitFor(() => expect(shown("leave")).toBe(true));
    expect(shown("mute")).toBe(true);
    button("mute").click();
    expect(controls.toggleMute).toHaveBeenCalledOnce();
    button("leave").click();
    expect(controls.leave).toHaveBeenCalledOnce();

    releaseCallRejoinHold();
    await vi.waitFor(() => expect(shown("leave")).toBe(false));
  });

  it("stays up through Back and Escape", async () => {
    ring = { title: "Ada is calling", subtitle: "Incoming call" };
    provide();
    installLockedPhone();
    const shownCover = await coverUp();

    pressBack();
    pressBack();
    shownCover.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(cover()).toBe(shownCover);
    expect(back.claims).toHaveLength(1);
    expect(pageShut()).toBe(true);
    expect(host.unlock).not.toHaveBeenCalled();
  });

  it("opens the app only once the host says the unlock went through", async () => {
    installLockedPhone();
    await coverUp();

    button("open").click();
    expect(host.unlock).toHaveBeenCalledOnce();
    // Asked, not done: the user may still cancel the unlock.
    expect(cover()).not.toBeNull();
    expect(pageShut()).toBe(true);

    say(true);
    expect(pageShut()).toBe(true);
    say(false);
    expect(cover()).toBeNull();
    expect(back.claims).toHaveLength(0);
  });

  it("keeps what the page adds while locked out of reach, and gives it back on unlock", async () => {
    installLockedPhone();
    await coverUp();
    const toast = document.createElement("div");
    document.body.appendChild(toast);
    await vi.waitFor(() => expect(toast.hasAttribute("inert")).toBe(true));

    say(false);
    expect(toast.hasAttribute("inert")).toBe(false);
  });

  it("leaves the page alone when the phone locks behind it with no ring or call", async () => {
    const field = page.querySelector("button")!;
    installLockedPhone();
    say(false, false);
    field.focus();
    // The keyguard came up with the screen on and the app behind it: the
    // page is not on screen, so nothing is covered and the focus stays.
    say(true, false);
    expect(pageShut()).toBe(false);
    expect(document.activeElement).toBe(field);
    await Promise.resolve();
    expect(cover()).toBeNull();
  });

  it("stays covered after the screen went off until the phone is unlocked", async () => {
    installLockedPhone();
    say(false, false);
    // The screen goes off: a ring may bring the app over the lock screen
    // before the next report, so the host counts it as over it.
    say(true, true);
    expect(pageShut()).toBe(true);
    // On again with the keyguard in front and nothing over it.
    say(true, false);
    expect(pageShut()).toBe(true);
    say(false, false);
    expect(pageShut()).toBe(false);
  });

  it("stays covered as a ring or call over the lock screen ends, until the unlock", async () => {
    installLockedPhone();
    say(true, true);
    await coverUp();
    // Declined, missed or left: the app goes back behind the lock screen.
    say(true, false);
    expect(pageShut()).toBe(true);
    expect(cover()).not.toBeNull();
    say(false, false);
    expect(cover()).toBeNull();
  });

  it("covers the page at once when it starts ringing on a locked phone", async () => {
    installLockedPhone();
    say(false, false);
    say(true, false);
    expect(pageShut()).toBe(false);

    // The page rings before the host brings the app over the lock screen.
    setPageCall(true);
    expect(pageShut()).toBe(true);
    await coverUp();
    // The ring ends while locked: still covered until the unlock.
    setPageCall(false);
    expect(pageShut()).toBe(true);
    say(false, false);
    expect(pageShut()).toBe(false);
  });

  it("gives the focus back when the phone is unlocked", async () => {
    const field = page.querySelector("button")!;
    field.focus();
    installLockedPhone();
    await coverUp();
    button("open").focus();
    expect(document.activeElement).not.toBe(field);

    say(false);
    expect(document.activeElement).toBe(field);
  });

  it("does not put the focus back into a text field, which would bring the keyboard up", async () => {
    const composer = document.createElement("textarea");
    page.appendChild(composer);
    composer.focus();
    installLockedPhone();
    await coverUp();
    button("open").focus();

    say(false);
    expect(document.activeElement).not.toBe(composer);
  });

  it("offers Open app before the page can answer the ring", async () => {
    installLockedPhone();
    await coverUp();
    expect(shown("open")).toBe(true);
    expect(shown("accept")).toBe(false);
    expect(cover()!.textContent).toContain("Use the call notification to answer");
  });

  it("keeps a prompt beside the body out of reach while covered", async () => {
    const prompt = document.createElement("div");
    prompt.style.setProperty("display", "flex", "important");
    document.documentElement.appendChild(prompt);
    installLockedPhone();
    expect(prompt.hasAttribute("inert")).toBe(true);
    const late = document.createElement("div");
    document.documentElement.appendChild(late);
    await vi.waitFor(() => expect(late.hasAttribute("inert")).toBe(true));

    // It styles itself inline and !important, out of the stylesheet's reach.
    expect(prompt.style.getPropertyValue("display")).toBe("none");
    expect(prompt.style.getPropertyPriority("display")).toBe("important");

    say(false);
    expect(prompt.hasAttribute("inert")).toBe(false);
    expect(prompt.style.getPropertyValue("display")).toBe("flex");
    expect(prompt.style.getPropertyPriority("display")).toBe("important");
    prompt.remove();
    late.remove();
  });

  it("does nothing outside the Android app", () => {
    host.android = false;
    installLockedPhone();
    expect(host.report).toBeNull();
    expect(page.hasAttribute("inert")).toBe(false);
    expect(document.documentElement.classList.contains("phone-locked")).toBe(false);
  });
});
