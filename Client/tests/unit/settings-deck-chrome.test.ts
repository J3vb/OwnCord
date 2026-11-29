// The Settings window in Command Deck on a desktop (settingsDeckChrome.ts):
// what each layout creates at open, the breadcrumb, search and Escape inside
// the window, and the stylesheet's narrow-window rule.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../helpers/settingsOverlayMocks";
import {
  defaultOptions,
  getTab,
  openOverlay,
  useSettingsOverlayHarness,
} from "../helpers/settingsOverlayHarness";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { sheetRules } from "../helpers/deckSheet";
import { tabGroupLabel } from "../../src/features/settings/settingsDeckChrome";
import type { TabName } from "../../src/features/settings/settingsTabs";

vi.mock("../../src/features/whats-new/appVersion", () => mocks.newAppVersionMock());
vi.mock("@lib/logger", () => mocks.loggerMock());
vi.mock("@stores/ui.store", () => mocks.uiStoreMock());
vi.mock("../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());
vi.mock("@stores/auth.store", () => mocks.authStoreMock());

const rootOf = (c: HTMLElement): HTMLElement => c.querySelector(".settings-overlay")!;
const barOf = (c: HTMLElement): HTMLElement | null =>
  c.querySelector("[data-testid='settings-deck-bar']");
const crumbOf = (c: HTMLElement): string =>
  c.querySelector(".settings-deck-bar")?.textContent?.replace(/\s+/g, " ") ?? "";
const escapeOn = (target: EventTarget): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
};

/** A desktop window under 601 px: the paged layout, with no coarse pointer. */
function useNarrowWindow(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({ matches: q.includes("max-width: 600px") })),
  );
}

describe("the Deck Settings window", () => {
  let container: HTMLDivElement;
  useSettingsOverlayHarness((el) => {
    container = el;
  });

  afterEach(() => {
    useClassic();
    vi.unstubAllGlobals();
  });

  function expectNothingNew(): void {
    expect(rootOf(container).classList.contains("deck-settings")).toBe(false);
    expect(barOf(container)).toBeNull();
    expect(container.querySelector(".settings-close-btn")?.hasAttribute("aria-label")).toBe(false);
  }

  it("Classic creates nothing new", () => {
    useClassic();
    const overlay = openOverlay(container);
    expectNothingNew();
    overlay.destroy?.();
  });

  it("Deck phone shows nothing new", () => {
    useDeckDesktop();
    usePhone(true);
    const overlay = openOverlay(container);
    expectNothingNew();
    overlay.destroy?.();
  });

  it("a Deck window too narrow to hold the window opens paged, as today", () => {
    useDeckDesktop();
    useNarrowWindow();
    const overlay = openOverlay(container);
    expectNothingNew();
    overlay.destroy?.();
  });

  it("Deck desktop opens the window with a hidden breadcrumb bar first in the panel", () => {
    useDeckDesktop();
    const overlay = openOverlay(container);
    expect(rootOf(container).classList.contains("deck-settings")).toBe(true);
    const bar = barOf(container)!;
    expect(bar.parentElement?.firstElementChild).toBe(bar);
    expect(bar.getAttribute("aria-hidden")).toBe("true");
    expect(crumbOf(container)).toBe("Settings/User · Account");
    // The tab buttons stay direct children of the sidebar, in their place.
    expect(container.querySelector(".settings-sidebar > .settings-search")).not.toBeNull();
    overlay.destroy?.();
  });

  it("the breadcrumb follows the tab", () => {
    useDeckDesktop();
    const overlay = openOverlay(container);
    const appearance = container.querySelector<HTMLElement>("#settings-tab-appearance")!;
    appearance.click();
    expect(crumbOf(container)).toBe("Settings/App · Appearance");
    getTab(container, 0).click();
    expect(crumbOf(container)).toBe("Settings/User · Account");
    overlay.destroy?.();
  });

  it("the close button keeps its class, gains a name and still closes", () => {
    useDeckDesktop();
    const overlay = openOverlay(container);
    const close = container.querySelector<HTMLButtonElement>(".settings-close-btn")!;
    expect(close.getAttribute("aria-label")).toBe("Close settings");
    close.click();
    expect(defaultOptions.onClose).toHaveBeenCalledTimes(1);
    overlay.destroy?.();
  });

  it("search still filters the tabs", () => {
    useDeckDesktop();
    const overlay = openOverlay(container);
    const input = container.querySelector<HTMLInputElement>("[data-testid='settings-search']")!;
    input.value = "keybinds";
    input.dispatchEvent(new Event("input"));
    const shown = [...container.querySelectorAll<HTMLElement>(".settings-nav-item[role=tab]")]
      .filter((b) => !b.hidden)
      .map((b) => b.id);
    expect(shown).toEqual(["settings-tab-keybinds"]);
    expect(crumbOf(container)).toBe("Settings/App · Keybinds");
    overlay.destroy?.();
  });

  it("Escape clears then closes in Deck", () => {
    useDeckDesktop();
    const overlay = openOverlay(container);
    const input = container.querySelector<HTMLInputElement>("[data-testid='settings-search']")!;
    input.value = "zoom";
    input.dispatchEvent(new Event("input"));
    input.focus();

    escapeOn(input);
    expect(input.value).toBe("");
    expect(defaultOptions.onClose).not.toHaveBeenCalled();
    escapeOn(input);
    expect(defaultOptions.onClose).toHaveBeenCalledTimes(1);
    overlay.destroy?.();
  });

  it("each open chooses: a reopen in the phone layout drops the window look", () => {
    useDeckDesktop();
    const overlay = openOverlay(container);
    expect(rootOf(container).classList.contains("deck-settings")).toBe(true);
    // A flip while open keeps the look it opened with.
    usePhone(true);
    overlay.open();
    expect(rootOf(container).classList.contains("deck-settings")).toBe(true);
    overlay.close();
    overlay.open();
    expect(rootOf(container).classList.contains("deck-settings")).toBe(false);
    usePhone(false);
    overlay.close();
    overlay.open();
    expect(rootOf(container).classList.contains("deck-settings")).toBe(true);
    expect(container.querySelectorAll(".settings-deck-bar")).toHaveLength(1);
    overlay.destroy?.();
  });

  it("names each tab's sidebar group", () => {
    const userTabs: TabName[] = ["Account", "Safety", "My uploads"];
    expect(userTabs.map(tabGroupLabel)).toEqual(["User", "User", "User"]);
    expect(tabGroupLabel("About")).toBe("App");
  });
});

describe("deck-settings.css", () => {
  const rules = sheetRules("app/deck-settings.css");

  it("deck-settings rules are inside min-width 601px", () => {
    const windowRules = rules.filter((r) => r.selectors.some((s) => s.includes(".deck-settings")));
    expect(windowRules.length).toBeGreaterThan(20);
    for (const rule of windowRules) {
      const branches = (rule.media ?? "").split(",");
      expect(
        branches.every((b) => b.includes("min-width: 601px")),
        rule.selectors.join(", "),
      ).toBe(true);
    }
  });

  it("hides the bar outside the window, with no .deck-settings in that rule", () => {
    const bare = rules.filter((r) => r.media === null);
    expect(bare.map((r) => r.selectors)).toEqual([["html.layout-deck .settings-deck-bar"]]);
  });
});
