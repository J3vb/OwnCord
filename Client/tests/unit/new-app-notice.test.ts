// The one-time notice about the new OwnCord app: its text and link, every way
// to close it, and where it shows.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNewAppNotice } from "../../src/features/new-app-notice/newAppNotice";
import { clearLocalStoragePreservingUserData } from "../../src/features/settings/AdvancedCache";
import { hasInstallEvidence } from "../../src/lib/prefs/installEvidence";
import { clearHost, hostAndroidApp, hostDesktopApp, hostLinuxApp } from "../helpers/androidHost";
import { buildNoticePage, noticeByTestId, type NoticePage } from "../helpers/startupNotice";

const SEEN_KEY = "owncord:settings:newAppNoticeSeen";
const notice = (): HTMLElement | null => noticeByTestId("new-app-notice");
const button = (name: string): HTMLElement =>
  [...notice()!.querySelectorAll<HTMLElement>("button, a")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === name,
  )!;

describe("the new app's notice", () => {
  let page: NoticePage;
  let component: ReturnType<typeof createNewAppNotice>;

  beforeEach(() => {
    localStorage.clear();
    hostDesktopApp();
    page = buildNoticePage("new-app-notice");
    component = createNewAppNotice();
  });
  afterEach(() => {
    component.destroy?.();
    page.remove();
    clearHost();
  });

  const shown = (): Promise<HTMLElement> => page.shown(component);
  const expectNothingShown = (): Promise<void> => page.expectNothingShown(component);

  it("says what changes and links to the download page", async () => {
    const dialog = await shown();
    const modal = dialog.querySelector(".modal")!;
    expect(modal.getAttribute("role")).toBe("dialog");
    expect(modal.getAttribute("aria-labelledby")).toBe(dialog.querySelector("h3")!.id);
    expect(modal.contains(document.activeElement)).toBe(true);
    expect(dialog.querySelector(".whats-new-eyebrow")!.textContent).toBe("OwnCord");
    expect(dialog.querySelector("h3")!.textContent).toBe("There is a new OwnCord app");
    expect([...dialog.querySelectorAll(".modal-body p")].map((p) => p.textContent)).toEqual([
      "It looks and works like this one. It does not work with a screen reader.",
      "Your servers and settings can come along. You only sign in again.",
      "This app keeps working, but it only gets security fixes from now on.",
    ]);
    const link = button("Download the new app") as HTMLAnchorElement;
    expect(link.href).toBe("https://github.com/J3vb/OwnCord-GPUI/releases/latest");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
  });

  it.each([
    ["the ✕", () => button("Close").click()],
    ["Later", () => button("Later").click()],
    ["the download button", () => button("Download the new app").click()],
    [
      "Esc",
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    ],
    ["the backdrop", () => notice()!.click()],
  ])("closes for good on %s and gives focus back", async (_name, close) => {
    await shown();
    close();
    expect(notice()).toBeNull();
    expect(document.activeElement).toBe(page.opener);
    component = createNewAppNotice();
    await expectNothingShown();
  });

  it("a page torn down under it, as signing out does, leaves it for the next page", async () => {
    await shown();
    component.destroy?.();
    expect(notice()).toBeNull();
    component = createNewAppNotice();
    await shown();
  });

  it("a page torn down before the dialog loads shows nothing", async () => {
    await page.expectNothingAfterTeardown(component);
  });

  it("shows on Linux with an Intel or AMD chip", async () => {
    hostLinuxApp("Linux x86_64");
    await shown();
  });

  it.each([
    ["Linux on ARM", () => hostLinuxApp("Linux aarch64")],
    ["the Android app", hostAndroidApp],
    ["a browser", clearHost],
  ])("shows nothing in %s, which has no new app", async (_name, host) => {
    host();
    await expectNothingShown();
  });

  it("stays away after Clear all cache", async () => {
    await shown();
    button("Later").click();
    clearLocalStoragePreservingUserData();
    component = createNewAppNotice();
    await expectNothingShown();
  });

  it("its marker alone does not count as an earlier install", () => {
    localStorage.setItem(SEEN_KEY, "true");
    expect(hasInstallEvidence()).toBe(false);
  });
});
