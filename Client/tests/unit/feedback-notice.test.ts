// The one-time feedback card after an update: how it shows and closes, and
// what a torn-down page leaves for the next start. Its place in the startup
// order is pinned in layout-notice.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ value: false }));
const dock = vi.hoisted(() => vi.fn<(el: HTMLElement) => boolean>());
vi.mock("../../src/lib/ui/phoneLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/ui/phoneLayout")>()),
  isPhoneLayout: () => phone.value,
}));
vi.mock("../../src/lib/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/ui/toast")>()),
  dockNotice: dock,
}));

import { feedbackNoticeText as t } from "../../src/i18n/feedbackNotice";
import {
  createFeedbackNotice,
  feedbackPending,
  markFeedbackPending,
} from "../../src/features/feedback-notice/feedbackNotice";
import { REDDIT_URL } from "../../src/features/feedback-notice/FeedbackNoticeCard";
import { REPO_URL } from "../../src/features/whats-new/changelog";

const PREF_KEY = "owncord:settings:feedbackNotice";
const card = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-testid=feedback-notice]");

describe("the feedback card", () => {
  let container: HTMLDivElement;
  let component: ReturnType<typeof createFeedbackNotice>;

  beforeEach(() => {
    localStorage.clear();
    phone.value = false;
    dock.mockReset().mockReturnValue(false);
    container = document.createElement("div");
    document.body.appendChild(container);
    component = createFeedbackNotice();
  });
  afterEach(() => {
    component.destroy?.();
    container.remove();
  });

  async function shown(): Promise<HTMLElement> {
    markFeedbackPending();
    component.mount(container);
    await vi.waitFor(() => expect(card()).not.toBeNull());
    return card()!;
  }

  it("shows the ask with Reddit and GitHub links that open outside the app", async () => {
    const el = await shown();
    expect(el.parentElement).toBe(container);
    expect(el.querySelector("h3")!.textContent).toBe(t("card.title"));
    expect(el.querySelector("p")!.textContent).toBe(t("card.body"));
    const links = [...el.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links.map((a) => [a.textContent?.trim(), a.getAttribute("href")])).toEqual([
      ["Reddit", REDDIT_URL],
      ["GitHub", REPO_URL],
    ]);
    expect(REDDIT_URL).toBe("https://www.reddit.com/r/OwnCord/");
    for (const a of links) {
      expect(a.target).toBe("_blank");
      expect(a.rel).toBe("noopener noreferrer");
    }
    expect(el.querySelector("button")!.getAttribute("aria-label")).toBe("Close");
    expect(el.getAttribute("aria-labelledby")).toBe("feedback-notice-title");
  });

  it.each([
    ["the ✕", () => card()!.querySelector<HTMLElement>(".feedback-notice-close")!.click()],
    ["the Reddit link", () => card()!.querySelectorAll<HTMLElement>("a")[0]!.click()],
    ["the GitHub link", () => card()!.querySelectorAll<HTMLElement>("a")[1]!.click()],
  ])("closes on %s and never asks again", async (_name, close) => {
    await shown();
    close();
    expect(card()).toBeNull();
    expect(feedbackPending()).toBe(false);
    markFeedbackPending();
    expect(feedbackPending()).toBe(false);
    const again = createFeedbackNotice();
    again.mount(container);
    await vi.dynamicImportSettled();
    expect(card()).toBeNull();
    again.destroy?.();
  });

  it("shows nothing when no update asked for it", async () => {
    component.mount(container);
    await vi.dynamicImportSettled();
    expect(card()).toBeNull();
    expect(localStorage.getItem(PREF_KEY)).toBeNull();
  });

  it("a page torn down under it keeps the ask for the next start", async () => {
    await shown();
    component.destroy?.();
    expect(card()).toBeNull();
    expect(feedbackPending()).toBe(true);
  });

  it("a page torn down before the card loads shows nothing", async () => {
    markFeedbackPending();
    component.mount(container);
    component.destroy?.();
    await vi.dynamicImportSettled();
    expect(card()).toBeNull();
    expect(feedbackPending()).toBe(true);
  });

  it("docks above the composer on a phone", async () => {
    phone.value = true;
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    dock.mockImplementation((el) => {
      slot.replaceChildren(el);
      return true;
    });
    const el = await shown();
    expect(dock).toHaveBeenCalledWith(el);
    expect(el.classList.contains("feedback-notice--docked")).toBe(true);
    expect(el.parentElement).toBe(slot);
    component.destroy?.();
    expect(slot.childElementCount).toBe(0);
    slot.remove();
  });

  it("keeps out of a phone dock another notice holds", async () => {
    phone.value = true;
    const busy = document.createElement("div");
    busy.className = "toast-dock";
    busy.appendChild(document.createElement("div"));
    document.body.appendChild(busy);
    const el = await shown();
    expect(dock).not.toHaveBeenCalled();
    expect(el.parentElement).toBe(container);
    busy.remove();
  });

  it("treats a corrupted pref as never asked", () => {
    localStorage.setItem(PREF_KEY, JSON.stringify("bogus"));
    expect(feedbackPending()).toBe(false);
    markFeedbackPending();
    expect(feedbackPending()).toBe(true);
  });
});
