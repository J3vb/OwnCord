import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Nothing here exports a theme, so the desktop bridge only has to exist.
vi.mock("../../src/platform/desktop", () => ({
  desktop: { fileSaver: {}, shareSheet: { available: false } },
}));

import { initToast, teardownToast } from "@lib/ui/toast";
import type { ToastContainer } from "@lib/ui/toastContainer";
import { trapFocus } from "@lib/ui/a11y";
import { buildCustomThemeSection } from "../../src/features/custom-themes/customThemeSection";
import {
  applyStoredCustomTheme,
  customThemeTrialFallback,
  getActiveCustomThemeId,
  loadCustomThemes,
  saveCustomThemes,
  setActiveCustomTheme,
} from "../../src/features/custom-themes/customTheme";

const HIDING_CSS = "html, body, body * { display: none !important; }";

function prompt(): HTMLElement | null {
  return document.getElementById("owncord-custom-theme-keep");
}

function promptButton(label: string): HTMLButtonElement {
  const btn = [...(prompt()?.shadowRoot?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === label,
  );
  if (btn === undefined) throw new Error(`no prompt button ${label}`);
  return btn;
}

function useButtonOf(section: HTMLElement, name: string): HTMLButtonElement {
  const row = [...section.querySelectorAll("[data-testid='custom-theme-row']")].find((r) =>
    r.textContent?.includes(name),
  );
  const btn = [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Use");
  if (btn === undefined) throw new Error(`no Use button for ${name}`);
  return btn;
}

describe("confirm-to-keep prompt for a custom theme", () => {
  let owner: AbortController;
  let section: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    saveCustomThemes([
      { id: "hide", name: "Hider", css: HIDING_CSS },
      { id: "calm", name: "Calm", css: ".x { color: red; }" },
    ]);
    owner = new AbortController();
    section = buildCustomThemeSection(owner.signal);
    document.body.appendChild(section);
  });

  afterEach(() => {
    owner.abort();
    section.remove();
    setActiveCustomTheme(null);
    vi.useRealTimers();
  });

  it("draws the prompt outside the page, with inline important styles", () => {
    useButtonOf(section, "Hider").click();
    const host = prompt();
    expect(host?.parentElement).toBe(document.documentElement);
    expect(host?.shadowRoot).not.toBeNull();
    expect(host?.style.getPropertyPriority("display")).toBe("important");
    expect(host?.style.getPropertyPriority("z-index")).toBe("important");
    expect(promptButton("Keep theme")).toBeInstanceOf(HTMLButtonElement);
  });

  it("takes focus from an open Settings panel, wraps Tab between its buttons and gives focus back", () => {
    // Settings traps Tab inside its panel; the prompt lives outside it.
    section.remove();
    const panel = document.createElement("div");
    section = buildCustomThemeSection(owner.signal);
    panel.appendChild(section);
    document.body.appendChild(panel);
    trapFocus(panel, owner.signal);
    const use = useButtonOf(section, "Calm");
    use.focus();
    use.click();
    const host = prompt()!;
    expect(document.activeElement).toBe(host);
    expect(host.shadowRoot!.activeElement).toBe(promptButton("Keep theme"));
    const tab = (shift: boolean): void => {
      host
        .shadowRoot!.querySelector("[role='alert']")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true }),
        );
    };
    promptButton("Go back").focus();
    tab(false);
    expect(host.shadowRoot!.activeElement).toBe(promptButton("Keep theme"));
    tab(true);
    expect(host.shadowRoot!.activeElement).toBe(promptButton("Go back"));
    promptButton("Keep theme").click();
    expect(prompt()).toBeNull();
    expect(document.activeElement).toBe(section.querySelector("[data-custom-theme-use='calm']"));
    panel.remove();
  });

  it("refuses the switch when the fallback cannot be stored", () => {
    const show = vi.fn();
    initToast({ show } as unknown as ToastContainer);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    useButtonOf(section, "Hider").click();
    write.mockRestore();
    expect(getActiveCustomThemeId()).toBeNull();
    expect(prompt()).toBeNull();
    expect(show).toHaveBeenCalledTimes(1);
    teardownToast();
  });

  it("keeps the theme, and keeps it past the countdown, when Keep is pressed", () => {
    useButtonOf(section, "Hider").click();
    promptButton("Keep theme").click();
    expect(prompt()).toBeNull();
    expect(customThemeTrialFallback()).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    expect(getActiveCustomThemeId()).toBe("hide");
  });

  it("puts the previous theme back when nobody answers within 15 seconds", () => {
    setActiveCustomTheme("calm");
    useButtonOf(section, "Hider").click();
    expect(getActiveCustomThemeId()).toBe("hide");
    vi.advanceTimersByTime(14_000);
    expect(prompt()).not.toBeNull();
    expect(prompt()?.shadowRoot?.textContent).toContain("1 s");
    vi.advanceTimersByTime(1_000);
    expect(getActiveCustomThemeId()).toBe("calm");
    expect(prompt()).toBeNull();
    expect(customThemeTrialFallback()).toBeUndefined();
  });

  it("turns the theme off when there was no previous one", () => {
    useButtonOf(section, "Hider").click();
    vi.advanceTimersByTime(15_000);
    expect(getActiveCustomThemeId()).toBeNull();
    expect(document.getElementById("owncord-custom-theme")).toBeNull();
  });

  it("goes back at once when Go back is pressed", () => {
    useButtonOf(section, "Hider").click();
    promptButton("Go back").click();
    expect(getActiveCustomThemeId()).toBeNull();
    expect(prompt()).toBeNull();
  });

  it("an app restart before Keep starts on the previous theme", () => {
    setActiveCustomTheme("calm");
    useButtonOf(section, "Hider").click();
    // Storage is what a restart sees; the old page's prompt goes when the theme changes.
    expect(getActiveCustomThemeId()).toBe("hide");
    applyStoredCustomTheme();
    expect(getActiveCustomThemeId()).toBe("calm");
    expect(customThemeTrialFallback()).toBeUndefined();
  });

  it("a restart after Keep keeps the theme", () => {
    useButtonOf(section, "Hider").click();
    promptButton("Keep theme").click();
    applyStoredCustomTheme();
    expect(getActiveCustomThemeId()).toBe("hide");
  });

  it("trying a second theme mid-countdown still falls back to the first fallback", () => {
    useButtonOf(section, "Hider").click();
    vi.advanceTimersByTime(5_000);
    useButtonOf(section, "Calm").click();
    expect(getActiveCustomThemeId()).toBe("calm");
    vi.advanceTimersByTime(15_000);
    expect(getActiveCustomThemeId()).toBeNull();
  });

  it("a refused theme does not end a trial an earlier Use started", () => {
    saveCustomThemes([
      ...loadCustomThemes(),
      { id: "bad", name: "Refused", css: "a { background: url(https://x.example/i.png); }" },
    ]);
    section.remove();
    section = buildCustomThemeSection(owner.signal);
    document.body.appendChild(section);
    setActiveCustomTheme("calm");
    useButtonOf(section, "Hider").click();
    expect(customThemeTrialFallback()).toBe("calm");
    useButtonOf(section, "Refused").click();
    expect(customThemeTrialFallback()).toBe("calm");
    expect(getActiveCustomThemeId()).toBe("hide");
    expect(prompt()).not.toBeNull();
  });

  it("turning the theme off while the prompt is up removes it and ends the trial", () => {
    useButtonOf(section, "Hider").click();
    [...section.querySelectorAll("button")].find((b) => b.textContent === "Turn off")!.click();
    expect(prompt()).toBeNull();
    expect(customThemeTrialFallback()).toBeUndefined();
    setActiveCustomTheme("calm");
    vi.advanceTimersByTime(60_000);
    expect(getActiveCustomThemeId()).toBe("calm");
  });
});
