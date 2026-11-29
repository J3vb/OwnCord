/**
 * The chat density's storage (C9): `chatDensity` is read only in Command Deck
 * on a desktop, beside `compactMode`, which keeps its meaning everywhere; one
 * writer puts exactly one of `html.chat-log` and `html.compact-mode` on the
 * page, or neither.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyChatDensityClasses,
  effectiveChatDensity,
  writeCompactToggle,
} from "@lib/prefs/chatDensity";
import { applyStoredAppearance } from "@lib/prefs/appearance";
import { watchChatDensity } from "../../src/features/messaging/chatDensityWatch";
import { buildAppearanceTab } from "../../src/features/settings/AppearanceTab";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";

vi.mock("@stores/ui.store", () => ({ setTheme: vi.fn() }));

const html = document.documentElement;
const PREFIX = "owncord:settings:";

function store(chatDensity: string | undefined, compactMode: boolean): void {
  if (chatDensity !== undefined)
    localStorage.setItem(`${PREFIX}chatDensity`, JSON.stringify(chatDensity));
  localStorage.setItem(`${PREFIX}compactMode`, JSON.stringify(compactMode));
}

const stored = (key: string): unknown => {
  const raw = localStorage.getItem(PREFIX + key);
  return raw === null ? null : JSON.parse(raw);
};

/** The classes the one writer leaves on the page. */
function applied(): string[] {
  applyChatDensityClasses();
  return ["chat-log", "compact-mode"].filter((c) => html.classList.contains(c));
}

const useDeckPhone = (): void => {
  useDeckDesktop();
  usePhone();
};

const LAYOUTS = [
  ["Deck desktop", useDeckDesktop],
  ["Deck phone", useDeckPhone],
  ["Classic", useClassic],
] as const;

/** C9's reading rows: stored values, then the density in Deck desktop and elsewhere. */
const READING = [
  [undefined, false, "cosy", "cosy"],
  [undefined, true, "compact", "compact"],
  ["cosy", false, "cosy", "cosy"],
  ["cosy", true, "compact", "compact"],
  ["log", false, "log", "cosy"],
  ["log", true, "log", "compact"],
] as const;

beforeEach(() => {
  localStorage.clear();
  html.classList.remove("chat-log", "compact-mode", "layout-deck");
});

afterEach(() => {
  vi.unstubAllGlobals();
  html.classList.remove("chat-log", "compact-mode", "layout-deck");
});

describe("reading the density", () => {
  for (const [name, use] of LAYOUTS) {
    it.each(READING)(
      `${name}: chatDensity %s, compactMode %s`,
      (chatDensity, compactMode, deckDesktop, elsewhere) => {
        use();
        store(chatDensity, compactMode);
        expect(effectiveChatDensity()).toBe(name === "Deck desktop" ? deckDesktop : elsewhere);
      },
    );
  }

  it("log + compactMode true: chat-log on, no compact-mode", () => {
    useDeckDesktop();
    html.classList.add("compact-mode");
    store("log", true);
    expect(applied()).toEqual(["chat-log"]);
    // Off the Deck desktop, the same stored values draw Compact.
    usePhone();
    expect(applied()).toEqual(["compact-mode"]);
  });

  it("a stored value other than cosy or log reads as unset", () => {
    useDeckDesktop();
    for (const value of ["compact", "LOG", 1, null, { log: true }]) {
      localStorage.setItem(`${PREFIX}chatDensity`, JSON.stringify(value));
      localStorage.setItem(`${PREFIX}compactMode`, "true");
      expect(effectiveChatDensity()).toBe("compact");
      localStorage.setItem(`${PREFIX}compactMode`, "false");
      expect(effectiveChatDensity()).toBe("cosy");
    }
    localStorage.setItem(`${PREFIX}chatDensity`, "{not json");
    expect(effectiveChatDensity()).toBe("cosy");
  });

  it("applyStoredAppearance sets chat-log for a stored log", () => {
    // A desktop: no coarse pointer, and a query object the motion sync can listen to.
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    localStorage.setItem(`${PREFIX}screenLayout`, JSON.stringify("deck"));
    store("log", true);
    applyStoredAppearance();
    expect(html.classList.contains("layout-deck")).toBe(true);
    expect(html.classList.contains("chat-log")).toBe(true);
    expect(html.classList.contains("compact-mode")).toBe(false);
    // Classic reads compactMode only.
    localStorage.setItem(`${PREFIX}screenLayout`, JSON.stringify("classic"));
    applyStoredAppearance();
    expect(html.classList.contains("chat-log")).toBe(false);
    expect(html.classList.contains("compact-mode")).toBe(true);
  });
});

describe("the watcher", () => {
  it("applies on start and ends with its return", () => {
    useDeckDesktop();
    store("log", false);
    const stop = watchChatDensity();
    expect(html.classList.contains("chat-log")).toBe(true);
    // Onto the phone layout: Log is Deck desktop only.
    usePhone();
    window.dispatchEvent(new Event("resize"));
    expect(html.classList.contains("chat-log")).toBe(false);
    usePhone(false);
    window.dispatchEvent(new Event("resize"));
    expect(html.classList.contains("chat-log")).toBe(true);
    stop();
    usePhone();
    window.dispatchEvent(new Event("resize"));
    expect(html.classList.contains("chat-log")).toBe(true);
  });
});

describe("the Compact toggle", () => {
  const ac = new AbortController();

  afterEach(() => {
    document.body.replaceChildren();
  });

  function compactToggle(): HTMLElement {
    const tab = buildAppearanceTab(ac.signal);
    document.body.appendChild(tab);
    const row = [...tab.querySelectorAll<HTMLElement>(".setting-row")].find((r) =>
      r.textContent?.includes("Compact mode"),
    );
    return row!.querySelector<HTMLElement>(".toggle")!;
  }

  it("Deck desktop toggle on a stored log: writes cosy, leaves Log", () => {
    useDeckDesktop();
    store("log", false);
    applyChatDensityClasses();
    const toggle = compactToggle();
    // Opening Appearance keeps Log.
    expect(html.classList.contains("chat-log")).toBe(true);
    toggle.click();
    expect(stored("chatDensity")).toBe("cosy");
    expect(stored("compactMode")).toBe(true);
    expect(applied()).toEqual(["compact-mode"]);
    toggle.click();
    expect(stored("chatDensity")).toBe("cosy");
    expect(stored("compactMode")).toBe(false);
    expect(applied()).toEqual([]);
  });

  it("Classic toggle writes only compactMode", () => {
    useClassic();
    const toggle = compactToggle();
    toggle.click();
    expect(stored("compactMode")).toBe(true);
    expect(stored("chatDensity")).toBeNull();
    expect(html.classList.contains("compact-mode")).toBe(true);
    writeCompactToggle(false);
    expect(stored("chatDensity")).toBeNull();
  });
});
