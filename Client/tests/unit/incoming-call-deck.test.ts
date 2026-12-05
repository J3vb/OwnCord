import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePhone } from "../helpers/phoneMedia";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { sheetRules } from "../helpers/deckSheet";
import { dmRecipient, makeDm } from "../helpers/dmHarness";

// The shared Back history, replaced by a stub that records the claims.
const back = vi.hoisted(() => ({ onBack: [] as Array<() => void> }));
vi.mock("../../src/lib/ui/backHistory", () => ({
  claimBack: (onBack: () => void) => {
    back.onBack.push(onBack);
    return { release: () => undefined };
  },
}));

import {
  createIncomingCallBanner,
  type IncomingCallBannerComponent,
} from "../../src/features/direct-messages/IncomingCallBanner";
import {
  createRingTracker,
  createShowSwitch,
} from "../../src/features/direct-messages/incomingCallShow";
// Loaded up front, as the lazy chunk's imports install app-lifetime listeners.
import "../../src/features/direct-messages/incomingCallDeck";
import type { RingState } from "../../src/lib/voice/callRing";
import { dmStore } from "../../src/stores/dm.store";
import { resetMembersStore, setMembers } from "../../src/stores/members.store";
import { resetBlocksStore, setBlockedByMe } from "../../src/stores/blocks.store";

const ring = (): RingState => ({ channelId: 100, fromUserId: 2, fromUsername: "Otto" });

describe("the incoming call card", () => {
  let host: HTMLDivElement;
  let banner: IncomingCallBannerComponent | null = null;
  const onAccept = vi.fn<(withVideo: boolean) => void>();
  const onDecline = vi.fn<() => void>();

  const root = (): HTMLElement =>
    host.querySelector<HTMLElement>("[data-testid='incoming-call-banner']")!;
  const card = (): HTMLElement | null => host.querySelector<HTMLElement>(".incoming-call-card");
  const extras = (): HTMLElement | null =>
    host.querySelector<HTMLElement>("[data-testid='incoming-call-extras']");
  const fill = (): HTMLElement | null => host.querySelector<HTMLElement>(".incoming-call-bar-fill");
  const create = (): IncomingCallBannerComponent => {
    banner = createIncomingCallBanner({ onAccept, onDecline });
    banner.mount(host);
    return banner;
  };
  /** The lazy extras have loaded and drawn. */
  const drawn = async (): Promise<void> => {
    await vi.waitFor(() => expect(card()!.classList.contains("deck-on")).toBe(true));
  };
  const screenEl = (): HTMLElement | null =>
    document.querySelector<HTMLElement>("[data-testid='incoming-call-screen']");

  beforeEach(() => {
    back.onBack.length = 0;
    host = document.createElement("div");
    document.body.appendChild(host);
    dmStore.setState(() => ({
      channels: [
        makeDm({
          channelId: 100,
          recipient: dmRecipient(2, "otto"),
          participants: [dmRecipient(2, "otto")],
          lastMessageId: 7,
          lastMessage: "see you ||friday||!",
          lastMessageAt: "2026-11-28T10:00:00Z",
        }),
      ],
    }));
    setMembers([
      { role_ids: [], id: 2, username: "otto", avatar: null, role: "member", status: "idle" },
    ]);
  });

  afterEach(() => {
    banner?.destroy?.();
    banner = null;
    host.remove();
    resetMembersStore();
    resetBlocksStore();
    dmStore.setState(() => ({ channels: [] }));
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.documentElement.classList.remove("layout-deck");
  });

  describe("which layouts get it", () => {
    it("Classic creates nothing new", () => {
      useClassic();
      create().setRing(ring());
      expect(root().parentElement).toBe(host);
      expect(card()).toBeNull();
      expect(extras()).toBeNull();
    });

    it("Deck phone shows nothing new", () => {
      useDeckDesktop();
      usePhone(true);
      create().setRing(ring());
      expect(root().parentElement).toBe(host);
      expect(card()).toBeNull();
    });
  });

  it("the root keeps role alert and today's text; extras are outside it", async () => {
    useDeckDesktop();
    create().setRing(ring());
    await drawn();
    expect(root().getAttribute("role")).toBe("alert");
    expect(root().querySelector("[data-testid='incoming-call-title']")!.textContent).toBe(
      "Otto is calling",
    );
    expect(root().querySelector(".incoming-call-subtitle")!.textContent).toBe("Incoming call");
    expect(root().querySelectorAll("button")).toHaveLength(3);
    expect(card()!.getAttribute("role")).toBeNull();
    expect(root().contains(extras())).toBe(false);
    expect(extras()!.parentElement).toBe(card());
    expect(extras()!.textContent).toContain("Incoming call · Direct");
    expect(extras()!.querySelector("[data-testid='incoming-call-status']")!.textContent).toBe(
      "Idle",
    );
    // The key chips are drawn only; the keys are read once, from visually hidden text.
    const keys = extras()!.querySelector(".incoming-call-keys")!;
    expect(keys.querySelector(".incoming-call-keys-drawn")!.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(keys.querySelector(".sr-only")!.textContent).toBe(
      "Press Ctrl+Enter to accept or Escape to decline.",
    );
  });

  it("a spoiler in the last message shows the spoiler label", async () => {
    useDeckDesktop();
    create().setRing(ring());
    await drawn();
    expect(host.querySelector("[data-testid='incoming-call-last']")!.textContent).toBe(
      "Last message: see you Spoiler!",
    );
  });

  it("a blocked author's last message shows the blocked label", async () => {
    setBlockedByMe([2]);
    useDeckDesktop();
    create().setRing(ring());
    await drawn();
    expect(host.querySelector("[data-testid='incoming-call-last']")!.textContent).toBe(
      "Last message: Blocked message",
    );
  });

  describe("the countdown bar", () => {
    it("a new RingState object restarts the bar", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1_000_000);
      useDeckDesktop();
      const b = create();
      b.setRing(ring());
      await drawn();
      vi.setSystemTime(1_012_000);
      b.setRing(ring()); // a redial: a new object
      expect(fill()!.style.animationDelay).toBe("0ms");
    });

    it("setRing with the same object keeps the bar", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1_000_000);
      useDeckDesktop();
      const b = create();
      const same = ring();
      b.setRing(same);
      await drawn();
      // A channel switch hands the same ring back 9 s in.
      vi.setSystemTime(1_009_000);
      b.setRing(same);
      expect(fill()!.style.animationDelay).toBe("-9000ms");
    });

    it("hidden then shown for the same ring resumes", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1_000_000);
      useDeckDesktop();
      const b = create();
      const same = ring();
      b.setRing(same);
      await drawn();
      // The DM call panel takes the ring for a while, then hands it back.
      b.setRing(null, true);
      expect(card()!.hidden).toBe(true);
      vi.setSystemTime(1_004_500);
      b.setRing(same);
      expect(fill()!.style.animationDelay).toBe("-4500ms");
    });

    it("the tracker gives 0 for a new object and the time since for the same one", () => {
      const track = createRingTracker();
      const a = ring();
      expect(track(a, 100)).toBe(0);
      expect(track(a, 350)).toBe(-250);
      expect(track(ring(), 400)).toBe(0);
      expect(track(a, 500)).toBe(0);
    });

    it("ring first seen late shows the remaining time", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1_000_000);
      useDeckDesktop();
      const b = create();
      await vi.waitFor(() => expect(card()).not.toBeNull());
      // The ring arrives while its DM is open: the call panel answers, the banner gets null.
      const late: RingState = { ...ring(), startedAt: 1_000_000 };
      b.setRing(null, true);
      // Leaving the DM 20 s later hands the banner the ring for the first time.
      vi.setSystemTime(1_020_000);
      b.setRing(late);
      await drawn();
      expect(fill()!.style.animationDelay).toBe("-20000ms");
    });

    it("a redial while the panel owns the ring counts from the redial", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1_000_000);
      useDeckDesktop();
      const b = create();
      const first: RingState = { ...ring(), startedAt: 1_000_000 };
      b.setRing(first);
      await drawn();
      // The panel takes the ring, and it is redialled 15 s in: a new 30 s window.
      b.setRing(null, true);
      const redial: RingState = { ...ring(), startedAt: 1_015_000 };
      vi.setSystemTime(1_020_000);
      b.setRing(redial);
      expect(fill()!.style.animationDelay).toBe("-5000ms");
    });

    it("the tracker counts a stamped ring from its stamp", () => {
      const track = createRingTracker();
      expect(track({ ...ring(), startedAt: 1_000 }, 4_000)).toBe(-3_000);
    });
  });

  it("the preload failing leaves today's banner, no toast", async () => {
    useDeckDesktop();
    const ac = new AbortController();
    const el = document.createElement("div");
    let rejected = false;
    const show = createShowSwitch(el, ac.signal, () => {
      rejected = true;
      return Promise.reject(new Error("offline"));
    });
    host.appendChild(el);
    show.setRing(ring());
    show.setShown(true);
    await vi.waitFor(() => expect(rejected).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(el.style.display).toBe("");
    expect(el.parentElement).toBe(host);
    expect(card()).toBeNull();
    expect(document.querySelector(".toast")).toBeNull();
    ac.abort();
  });

  describe("when the extras hide", () => {
    it("no ring: wrapper hidden", async () => {
      useDeckDesktop();
      const b = create();
      await vi.waitFor(() => expect(card()).not.toBeNull());
      expect(card()!.hidden).toBe(true);
      expect(root().style.display).toBe("none");
      b.setRing(ring());
      await drawn();
      expect(card()!.hidden).toBe(false);
      b.setRing(null);
      expect(card()!.hidden).toBe(true);
      expect(root().style.display).toBe("none");
      expect(card()!.classList.contains("deck-on")).toBe(false);
    });

    it("phone ring: extras hidden", async () => {
      useDeckDesktop();
      const b = create();
      b.setRing(ring());
      await drawn();
      usePhone(true);
      window.dispatchEvent(new Event("resize"));
      expect(extras()!.hidden).toBe(true);
      expect(card()!.classList.contains("deck-on")).toBe(false);
      await vi.waitFor(() => expect(screenEl()).not.toBeNull());
      expect(root().style.display).toBe("none");
      expect(extras()!.hidden).toBe(true);
    });

    it("Back on the phone ring shows the root but not the extras", async () => {
      useDeckDesktop();
      const b = create();
      await vi.waitFor(() => expect(card()).not.toBeNull());
      usePhone(true);
      b.setRing(ring());
      await vi.waitFor(() => expect(screenEl()).not.toBeNull());
      back.onBack[0]!();
      expect(screenEl()).toBeNull();
      expect(root().style.display).toBe("");
      expect(card()!.hidden).toBe(false);
      expect(extras()!.hidden).toBe(true);
      expect(card()!.classList.contains("deck-on")).toBe(false);
    });
  });
});

describe("deck-call.css motion", () => {
  const rules = sheetRules("app/deck-call.css");
  const FILL = ".incoming-call-bar-fill";
  const animated = rules.filter((r) =>
    r.declarations.some((d) => d.property.startsWith("animation")),
  );

  it("reduced motion: no animation and the bar rests full", () => {
    // Only the full-motion rule animates, so html.reduced-motion and the
    // reduce media query both leave the fill at rest.
    for (const r of animated) {
      expect(r.media).toBe("(prefers-reduced-motion: no-preference)");
      for (const s of r.selectors)
        expect(s.startsWith("html.layout-deck:not(.reduced-motion) ")).toBe(true);
    }
    const atRest = rules.filter(
      (r) => r.media === null && r.selectors.some((s) => s.endsWith(FILL)),
    );
    expect(atRest.length).toBeGreaterThan(0);
    for (const r of atRest) {
      expect(r.declarations.map((d) => d.property)).not.toContain("transform");
    }
  });

  it("no reduced motion: the bar animates", () => {
    expect(animated).toHaveLength(1);
    expect(animated[0]!.selectors.every((s) => s.endsWith(FILL))).toBe(true);
  });
});
