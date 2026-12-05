// The Command Deck profile card (features/profiles/userProfileDeck.ts): its
// rows, the clears time on your own card only, the age from joinedAt, the
// arrow beside the opener's rect, live rows, the phone flip, and that Classic
// and a Deck phone create nothing new.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "@stores/auth.store";
import { channelsStore } from "@stores/channels.store";
import { membersStore, type Member } from "@stores/members.store";
import { voiceStore } from "@stores/voice.store";
import { createUserProfilePopup } from "../../src/features/profiles/userProfilePopup";
import { joinedAge } from "../../src/features/profiles/userProfileDeck";
import type {
  UserProfileData,
  UserProfilePopupOptions,
} from "../../src/features/profiles/userProfileTypes";
import { makeChannel } from "../helpers/channelFactory";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { voiceUser } from "../helpers/voiceUsers";

const ME = 1;
const NOOR = 6;
const NOW = new Date(2026, 10, 28, 12, 0, 0).getTime();

const noor: Member = {
  id: NOOR,
  username: "noor",
  avatar: null,
  role: "member",
  status: "dnd",
  customStatus: "Working until 17:00",
  customStatusExpiresAt: new Date(NOW + 3_600_000).toISOString(),
};

function profileOf(m: Member, extra: Partial<UserProfileData> = {}): UserProfileData {
  return { ...m, joinedAt: new Date(2025, 2, 14).toISOString(), ...extra };
}

function setMembers(...list: Member[]): void {
  membersStore.setState((prev) => ({ ...prev, members: new Map(list.map((m) => [m.id, m])) }));
  membersStore.flush();
}

let open: (() => void) | null = null;

function openCard(extra: Partial<UserProfilePopupOptions> = {}): HTMLElement {
  const popup = createUserProfilePopup({
    user: profileOf(noor),
    anchorX: 900,
    anchorY: 300,
    onMessage: vi.fn(),
    onCall: vi.fn(),
    onReport: vi.fn(),
    onToggleBlock: vi.fn(),
    ...extra,
  });
  popup.mount(document.body);
  open = () => popup.destroy?.();
  return document.querySelector<HTMLElement>("[data-testid='user-profile-popup']")!;
}

const text = (card: HTMLElement, id: string): string =>
  card.querySelector(`[data-testid='${id}']`)?.textContent ?? "";

/** A row-shaped box at the right of the window. */
const ROW = { left: 1040, top: 300, width: 228, height: 38, right: 1268, bottom: 338 } as DOMRect;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 720);
  useDeckDesktop();
  authStore.setState((prev) => ({
    ...prev,
    user: { role_ids: [], id: ME, username: "me", avatar: null, role: "member" },
  }));
  channelsStore.setState((prev) => ({
    ...prev,
    channels: new Map([[10, makeChannel({ id: 10, name: "Lounge", type: "voice" })]]),
  }));
  voiceStore.setState((prev) => ({ ...prev, voiceUsers: new Map() }));
  setMembers(noor, { ...noor, id: ME, username: "me" });
});

afterEach(() => {
  open?.();
  open = null;
  document.body.replaceChildren();
  useClassic();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Deck profile card", () => {
  it("draws the labelled rows, the pill and the action row", () => {
    const card = openCard();
    expect(card.classList.contains("deck-profile")).toBe(true);
    expect(card.querySelector(".upp-banner")).toBeNull();
    const labels = [...card.querySelectorAll(".upp-deck-rows dt")].map((d) => d.textContent);
    expect(labels).toEqual(["Role", "Joined", "Voice", "Playing"]);
    expect(text(card, "upp-deck-pill")).toBe("Do Not Disturb");
    expect(text(card, "upp-deck-voice")).toBe("Not in a room");
    expect(text(card, "upp-deck-playing")).toBe("Nothing right now");
    const acts = [...card.querySelectorAll(".upp-deck-acts > button")].map((b) =>
      b.getAttribute("data-testid"),
    );
    expect(acts).toEqual([
      "upp-message-btn",
      "upp-call-btn",
      "upp-mention-btn",
      "upp-report-btn",
      "upp-block-btn",
    ]);
    const report = card.querySelector<HTMLElement>("[data-testid='upp-report-btn']")!;
    expect(report.title).toBe("Report");
    expect(report.textContent).toBe("Report");
  });

  it("own card shows the clears time; another's does not", () => {
    expect(text(openCard(), "upp-clears")).toBe("");
    open?.();
    const own = openCard({ user: profileOf({ ...noor, id: ME, username: "me" }) });
    expect(text(own, "upp-clears")).toMatch(/^Clears/);
    expect(own.querySelector("[data-testid='upp-mention-btn']")).toBeNull();
  });

  it("age from joinedAt", () => {
    const now = new Date(2026, 10, 28);
    expect(joinedAge(new Date(2025, 2, 14), now)).toBe("1 y 8 m");
    expect(joinedAge(new Date(2025, 10, 28), now)).toBe("1 y");
    expect(joinedAge(new Date(2026, 7, 29), now)).toBe("2 m");
    expect(joinedAge(new Date(2026, 10, 2), now)).toBe("under a month");
    const card = openCard();
    expect(card.querySelector(".upp-deck-rows dd .upp-deck-muted")?.textContent).toBe("· 1 y 8 m");
  });

  it("opens beside the rect with an arrow at its middle", () => {
    const card = openCard({ anchorRect: ROW });
    expect(card.dataset["arrow"]).toBe("left");
    expect(card.style.left).toBe(`${1040 - 10 - 320}px`);
    expect(card.style.getPropertyValue("--deck-profile-arrow")).toMatch(/^\d+px$/);
  });

  it("no rect, no arrow", () => {
    const card = openCard();
    expect(card.dataset["arrow"]).toBeUndefined();
    expect(card.style.left).toBe("908px");
    expect(card.style.top).toBe("300px");
  });

  it("a status change updates the pill", () => {
    const card = openCard();
    setMembers({ ...noor, status: "online", activity: { name: "Valheim", startedAt: NOW } });
    voiceStore.setState((prev) => ({
      ...prev,
      voiceUsers: new Map([[10, new Map([[NOOR, voiceUser(NOOR)]])]]),
    }));
    voiceStore.flush();
    expect(text(card, "upp-deck-pill")).toBe("Online");
    expect(text(card, "upp-deck-voice")).toBe("Lounge");
    expect(text(card, "upp-deck-playing")).toMatch(/Valheim/);
  });

  it("another member's voice move neither repaints nor places the card again", () => {
    const card = openCard();
    const heights = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get");
    voiceStore.setState((prev) => ({
      ...prev,
      voiceUsers: new Map([[10, new Map([[ME, voiceUser(ME)]])]]),
    }));
    voiceStore.flush();
    expect(heights).not.toHaveBeenCalled();
    expect(text(card, "upp-deck-voice")).toBe("Not in a room");
    voiceStore.setState((prev) => ({
      ...prev,
      voiceUsers: new Map([
        [
          10,
          new Map([
            [ME, voiceUser(ME)],
            [NOOR, voiceUser(NOOR)],
          ]),
        ],
      ]),
    }));
    voiceStore.flush();
    expect(heights).toHaveBeenCalled();
    expect(text(card, "upp-deck-voice")).toBe("Lounge");
    heights.mockRestore();
  });

  it("a phone flip closes the card", () => {
    openCard({ anchorRect: ROW });
    usePhone(true);
    window.dispatchEvent(new Event("resize"));
    expect(document.querySelector("[data-testid='user-profile-popup']")).toBeNull();
  });
});

describe("outside Deck on a desktop", () => {
  it("Classic creates nothing new", () => {
    useClassic();
    const card = openCard({ anchorRect: ROW });
    expect(card.classList.contains("deck-profile")).toBe(false);
    expect(card.dataset["arrow"]).toBeUndefined();
    expect(card.querySelector(".upp-banner")).not.toBeNull();
    expect(card.querySelector("[class*='upp-deck'], [data-testid='upp-mention-btn']")).toBeNull();
  });

  it("Deck phone shows nothing new", () => {
    usePhone(true);
    const card = openCard({ anchorRect: ROW, sheet: true });
    expect(card.classList.contains("deck-profile")).toBe(false);
    expect(card.querySelector("[class*='upp-deck'], [data-testid='upp-mention-btn']")).toBeNull();
  });
});
