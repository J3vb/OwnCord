// Appearance in Command Deck on a desktop (appearanceDeckThemes.ts): what each
// layout creates, the strips keeping today's tile, and the Appearance rules of
// deck-settings.css.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMountContainer } from "../helpers/mountContainer";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { sheetRules } from "../helpers/deckSheet";
import { buildAppearanceTab } from "../../src/features/settings/AppearanceTab";
import { applyThemeChoice, THEMES } from "@lib/prefs/themes";

const { mockGetActiveThemeName } = vi.hoisted(() => ({
  mockGetActiveThemeName: vi.fn(() => "gunmetal"),
}));

vi.mock("@stores/ui.store", () => ({ setTheme: vi.fn() }));

vi.mock("@lib/prefs/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lib/prefs/themes")>()),
  getActiveThemeName: mockGetActiveThemeName,
  restoreTheme: vi.fn(),
}));

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** A desktop whose OS colour scheme can flip: `flip(dark)` fires the change. */
function useOsScheme(dark: boolean): { flip(dark: boolean): void } {
  let isDark = dark;
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({
      get matches() {
        return q === DARK_QUERY && isDark;
      },
      addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_type: string, cb: () => void) => listeners.delete(cb),
    })),
  );
  return {
    flip(next: boolean) {
      isDark = next;
      for (const cb of listeners) cb();
    },
  };
}

/** The four band colours of a strip, as the browser normalises them. */
function bands(strip: Element | null): string[] {
  return Array.from(
    strip?.querySelectorAll<HTMLElement>(".theme-strip-band") ?? [],
    (b) => b.style.backgroundColor,
  );
}

function rgb(hex: string): string {
  const n = (i: number): number => parseInt(hex.slice(i, i + 2), 16);
  return `rgb(${n(1)}, ${n(3)}, ${n(5)})`;
}

describe("Appearance in the Deck Settings window", () => {
  let container: HTMLDivElement;
  let ac: AbortController;

  useMountContainer(
    (c) => {
      container = c;
    },
    () => {
      document.body.removeAttribute("style");
    },
  );

  beforeEach(() => {
    localStorage.clear();
    ac = new AbortController();
    mockGetActiveThemeName.mockReturnValue("gunmetal");
  });

  afterEach(() => {
    ac.abort();
    useClassic();
    vi.unstubAllGlobals();
  });

  const tab = (): HTMLElement => {
    const pane = buildAppearanceTab(ac.signal);
    container.appendChild(pane);
    return pane;
  };
  const tile = (value: string): HTMLElement =>
    container.querySelector<HTMLElement>(`[data-testid='theme-${value}']`)!;
  const checked = (): string[] =>
    Array.from(
      container.querySelectorAll<HTMLElement>(".theme-tiles [aria-checked='true']"),
      (t) => t.dataset.value ?? "",
    );

  function expectTodayTiles(): void {
    expect(container.querySelector(".theme-strip")).toBeNull();
    expect(container.querySelectorAll(".theme-tiles .theme-preview-side").length).toBeGreaterThan(
      4,
    );
    expect(tile("system").querySelector(".theme-preview-split")).not.toBeNull();
  }

  it("Classic creates nothing new", () => {
    useClassic();
    tab();
    expectTodayTiles();
  });

  it("Deck phone shows nothing new", () => {
    useDeckDesktop();
    usePhone(true);
    tab();
    expectTodayTiles();
  });

  it("Deck desktop draws every tile as a strip of its theme's surfaces and accent", () => {
    useDeckDesktop();
    tab();
    expect(container.querySelector(".theme-preview-side, .theme-preview-split")).toBeNull();
    const gunmetal = THEMES.gunmetal;
    expect(bands(tile("gunmetal").querySelector(".theme-strip"))).toEqual(
      [
        gunmetal["--bg-tertiary"],
        gunmetal["--bg-secondary"],
        gunmetal["--bg-primary"],
        "#ff7a45",
      ].map(rgb),
    );
    expect(bands(tile("neon-glow").querySelector(".theme-strip"))[3]).toBe(rgb("#00c8ff"));
    expect(container.querySelectorAll(".theme-tiles .theme-strip").length).toBe(6);
  });

  it("a strip keeps .radio-card-check and data-value", () => {
    useDeckDesktop();
    tab();
    for (const value of ["dark", "neon-glow", "midnight", "gunmetal", "light", "system"]) {
      const t = tile(value);
      expect(t.tagName).toBe("BUTTON");
      expect(t.getAttribute("role")).toBe("radio");
      expect(t.dataset.value).toBe(value);
      expect(
        t.querySelector(".radio-card-preview[aria-hidden='true'] .theme-strip"),
      ).not.toBeNull();
      expect(t.querySelector(".radio-card-check")).not.toBeNull();
      expect(t.querySelector(".radio-card-label")?.textContent).not.toBe("");
    }
    expect(checked()).toEqual(["gunmetal"]);
    expect(tile("gunmetal").getAttribute("tabindex")).toBe("0");
  });

  it("a strip click writes the same pref as a tile", () => {
    for (const layout of [useClassic, useDeckDesktop]) {
      localStorage.clear();
      layout();
      container.replaceChildren();
      tab();
      tile("midnight").click();
      expect(localStorage.getItem("owncord:theme:active")).toBe("midnight");
      expect(document.body.classList.contains("theme-midnight")).toBe(true);
      expect(checked()).toEqual(["midnight"]);
    }
  });

  it("system strip follows the resolved theme", () => {
    useDeckDesktop();
    const os = useOsScheme(false);
    mockGetActiveThemeName.mockReturnValue("system");
    applyThemeChoice("system");
    tab();
    const strip = tile("system").querySelector<HTMLElement>(".theme-strip");
    expect(strip?.dataset.theme).toBe("light");
    expect(bands(strip)[0]).toBe(rgb(THEMES.light["--bg-tertiary"]));

    os.flip(true);
    expect(strip?.dataset.theme).toBe("dark");
    expect(bands(strip)[0]).toBe(rgb(THEMES.dark["--bg-tertiary"]));
    applyThemeChoice("dark");
  });

  it("custom theme, no strip selected", () => {
    useDeckDesktop();
    // A stored name that is no built-in palette: no tile is checked, and the
    // first strip is the way in.
    mockGetActiveThemeName.mockReturnValue("my-custom");
    tab();
    expect(checked()).toEqual([]);
    expect(tile("dark").getAttribute("tabindex")).toBe("0");
    expect(container.querySelectorAll(".theme-tiles [tabindex='0']").length).toBe(1);
  });
});

describe("deck-settings.css, Appearance", () => {
  const rules = sheetRules("app/deck-settings.css");
  const appearance = rules.filter((r) =>
    r.selectors.some((s) => /theme-tiles|theme-strip|accent-|settings-slider/.test(s)),
  );

  it("draws the theme choice and the accent swatch with no accent colour", () => {
    expect(appearance.length).toBeGreaterThan(8);
    for (const rule of appearance) {
      for (const d of rule.declarations) {
        const accent = d.vars.filter((v) => v.startsWith("--accent"));
        expect(accent, `${rule.selectors.join(", ")} ${d.property}`).toEqual([]);
      }
    }
  });

  it("restyles the tiles, swatches and sliders only inside the window", () => {
    for (const rule of appearance) {
      expect(rule.media ?? "", rule.selectors.join(", ")).toContain("min-width: 601px");
      expect(rule.selectors.every((s) => s.startsWith("html.layout-deck .deck-settings "))).toBe(
        true,
      );
    }
  });
});
