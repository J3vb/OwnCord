import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { loggerMock } from "../helpers/loggerMock";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockCheckForUpdate, mockDownloadAndInstall, mockSubscribeToUpdateInstall } = vi.hoisted(
  () => ({
    mockCheckForUpdate: vi.fn(),
    mockDownloadAndInstall: vi.fn(),
    mockSubscribeToUpdateInstall: vi.fn(),
  }),
);

vi.mock("@lib/logger", () => loggerMock());

vi.mock("@lib/net/updater", () => ({
  checkForUpdate: mockCheckForUpdate,
  downloadAndInstallUpdate: mockDownloadAndInstall,
  subscribeToUpdateInstall: mockSubscribeToUpdateInstall,
}));

import { createUpdateNotifier } from "../../src/features/updates/UpdateNotifier";
import { formatDownloadProgress, formatDownloadSize } from "../../src/features/updates/installText";
import {
  getAvailableUpdate,
  subscribeDismissedUpdate,
} from "../../src/features/updates/availableUpdate";
import { createToastContainer, type ToastContainer } from "../../src/lib/ui/toastContainer";
import { initToast, teardownToast } from "../../src/lib/ui/toast";
import { PHONE_LAYOUT_QUERY } from "../../src/lib/ui/phoneLayout";
import { uiStore } from "../../src/stores/ui.store";
import type { UpdateInstallState } from "../../src/lib/net/updater";

let onInstallState: (state: UpdateInstallState) => void;
const unsubscribeInstall = vi.fn();

beforeEach(() => {
  // A put-off version is kept in prefs; each test starts without one.
  localStorage.clear();
  mockSubscribeToUpdateInstall.mockImplementation(
    (listener: (state: UpdateInstallState) => void) => {
      onInstallState = listener;
      listener({ status: "idle" });
      return unsubscribeInstall;
    },
  );
});

// ---------------------------------------------------------------------------
// Pure formatter
// ---------------------------------------------------------------------------

describe("formatDownloadProgress", () => {
  it("shows a percentage when the total size is known", () => {
    expect(formatDownloadProgress({ received: 50, total: 100 })).toBe("Downloading update… 50%");
  });

  it("clamps the percentage to 0..100", () => {
    expect(formatDownloadProgress({ received: 250, total: 100 })).toBe("Downloading update… 100%");
  });

  it("falls back to bytes (MB) when the total is unknown", () => {
    expect(formatDownloadProgress({ received: 5 * 1024 * 1024, total: null })).toBe(
      "Downloading update… 5.0 MB",
    );
  });
});

describe("formatDownloadSize", () => {
  it("shows received of total in MB", () => {
    expect(formatDownloadSize({ received: 38.4 * 1024 * 1024, total: 61.9 * 1024 * 1024 })).toBe(
      "38.4 of 61.9 MB",
    );
  });

  it("has nothing to show while the total is unknown", () => {
    expect(formatDownloadSize({ received: 5, total: null })).toBeNull();
  });
});

/** Registers fake timers and a fresh host element in the document for each test. */
function useBannerHost(bind: (host: HTMLElement) => void): void {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.appendChild(host);
    bind(host);
  });

  afterEach(() => {
    vi.useRealTimers();
    host.remove();
  });
}

// ---------------------------------------------------------------------------
// Banner rendering
// ---------------------------------------------------------------------------

describe("createUpdateNotifier download progress", () => {
  let host: HTMLElement;
  useBannerHost((created) => {
    host = created;
  });

  async function mountWithAvailableUpdate(): Promise<ReturnType<typeof createUpdateNotifier>> {
    mockCheckForUpdate.mockResolvedValue({ available: true, version: "1.2.0", body: "" });
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);
    await vi.advanceTimersByTimeAsync(3000); // fire the delayed check + resolve
    return notifier;
  }

  function bannerText(): string | null | undefined {
    return host.querySelector(".update-banner-text")?.textContent;
  }

  it("updates the banner from the shared install subscription", async () => {
    mockDownloadAndInstall.mockImplementation(() => {
      onInstallState({ status: "downloading", progress: null });
      return new Promise<void>(() => {}); // never resolves — stays "downloading"
    });

    const notifier = await mountWithAvailableUpdate();
    (host.querySelector(".update-banner-install") as HTMLButtonElement).click();

    // Initial state before any progress event.
    expect(bannerText()).toBe("Downloading update…");
    expect(mockDownloadAndInstall).toHaveBeenCalledWith("https://s.example", "1.2.0");

    onInstallState({ status: "downloading", progress: { received: 25, total: 100 } });
    expect(bannerText()).toBe("Downloading update… 25%");

    onInstallState({ status: "downloading", progress: { received: 2 * 1024 * 1024, total: null } });
    expect(bannerText()).toBe("Downloading update… 2.0 MB");
    notifier.destroy?.();
    expect(unsubscribeInstall).toHaveBeenCalledTimes(1);
  });

  it("shows a failure message when the download rejects", async () => {
    mockDownloadAndInstall.mockImplementation(() => {
      onInstallState({ status: "failed", restartRequired: false });
      return Promise.reject(new Error("boom"));
    });

    await mountWithAvailableUpdate();
    (host.querySelector(".update-banner-install") as HTMLButtonElement).click();

    // Let the rejected install promise settle and the catch run.
    await Promise.resolve();
    await Promise.resolve();

    expect(bannerText()).toBe("Update failed. Please try again later.");
    expect(host.querySelector(".update-banner-install")?.textContent).toBe("Retry");
  });

  it("shows an existing install immediately without offering another update", async () => {
    mockSubscribeToUpdateInstall.mockImplementation(
      (listener: (state: UpdateInstallState) => void) => {
        listener({ status: "downloading", progress: { received: 60, total: 100 } });
        return unsubscribeInstall;
      },
    );
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);
    expect(bannerText()).toBe("Downloading update… 60%");
    expect(host.querySelector(".update-banner-install")).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mockCheckForUpdate).not.toHaveBeenCalled();
    notifier.destroy?.();
  });

  it("asks for a manual restart after installation succeeds but relaunch fails", async () => {
    const notifier = await mountWithAvailableUpdate();
    onInstallState({ status: "restarting" });
    expect(bannerText()).toBe("Update installed. Restarting…");
    onInstallState({ status: "failed", restartRequired: true });
    expect(bannerText()).toBe("Update installed. Please restart OwnCord to finish.");
    expect(host.querySelector(".update-banner-install")).toBeNull();
    notifier.destroy?.();
  });

  it("announces each install phase once through a live region, never the progress tick", async () => {
    mockDownloadAndInstall.mockImplementation(() => {
      onInstallState({ status: "downloading", progress: null });
      return new Promise<void>(() => {});
    });

    const notifier = await mountWithAvailableUpdate();
    const live = host.querySelector("[data-testid='update-announce']") as HTMLElement;
    expect(live.getAttribute("role")).toBe("status");

    (host.querySelector(".update-banner-install") as HTMLButtonElement).click();
    expect(host.querySelector(".update-banner-text")?.textContent).toBe("Downloading update…");
    expect(live.textContent).toBe("Downloading update…");

    // A percentage tick changes the visible text but not the announcement.
    onInstallState({ status: "downloading", progress: { received: 47, total: 100 } });
    expect(host.querySelector(".update-banner-text")?.textContent).toBe("Downloading update… 47%");
    expect(live.textContent).toBe("Downloading update…");

    onInstallState({ status: "failed", restartRequired: false });
    expect(live.textContent).toBe("Update failed. Please try again later.");
    notifier.destroy?.();
  });

  it("renders the installing text once", async () => {
    const notifier = await mountWithAvailableUpdate();
    const live = host.querySelector("[data-testid='update-announce']") as HTMLElement;

    onInstallState({ status: "installing" });
    expect(bannerText()).toBe("Installing update… Enter your password to continue.");
    expect(live.textContent).toBe("Installing update… Enter your password to continue.");
    // No progress bar, nothing to retry or dismiss while the prompt is open.
    expect(host.querySelector(".update-banner-progress")).toBeNull();
    expect(host.querySelector(".update-banner-install")).toBeNull();
    expect(host.querySelectorAll(".update-banner")).toHaveLength(1);

    onInstallState({ status: "installing" });
    expect(live.textContent).toBe("Installing update… Enter your password to continue.");
    notifier.destroy?.();
  });

  it("cancelled shows Retry and the cancelled text", async () => {
    const notifier = await mountWithAvailableUpdate();
    onInstallState({ status: "failed", restartRequired: false, reason: "cancelled" });

    expect(bannerText()).toBe("Update cancelled.");
    expect(host.querySelector(".update-banner-install")?.textContent).toBe("Retry");
    notifier.destroy?.();
  });

  it("not authorized shows Retry and the by-hand text", async () => {
    const notifier = await mountWithAvailableUpdate();
    onInstallState({ status: "failed", restartRequired: false, reason: "not-authorized" });

    expect(bannerText()).toBe(
      "OwnCord could not get permission to install the update. Install the new .deb by hand.",
    );
    expect(host.querySelector(".update-banner-install")?.textContent).toBe("Retry");
    notifier.destroy?.();
  });

  it("an AppImage in a folder it cannot write says to move it or download by hand", async () => {
    const notifier = await mountWithAvailableUpdate();
    onInstallState({ status: "failed", restartRequired: false, reason: "location-readonly" });

    expect(bannerText()).toBe(
      "OwnCord cannot replace its AppImage in this folder. Move it to a folder you own, such as ~/Applications, or download the new AppImage by hand.",
    );
    // A retry would fail the same way until the AppImage moves: Dismiss only.
    expect(host.querySelector(".update-banner-install")).toBeNull();
    expect(host.querySelector(".update-banner-later")).not.toBeNull();
    notifier.destroy?.();
  });

  it("an opened Android installer asks for the Install tap and keeps Retry", async () => {
    const notifier = await mountWithAvailableUpdate();
    onInstallState({ status: "failed", restartRequired: false, reason: "android-confirm" });

    expect(bannerText()).toBe(
      "Tap Install in the Android prompt to finish the update. Closed it? Tap Retry.",
    );
    expect(host.querySelector(".update-banner-install")?.textContent).toBe("Retry");
    notifier.destroy?.();
  });

  it("a version change whose recheck fails leaves Retry and Dismiss", async () => {
    const notifier = await mountWithAvailableUpdate();
    mockCheckForUpdate.mockResolvedValue({
      available: false,
      version: null,
      body: null,
      manual_upgrade: false,
      failed: true,
    });
    onInstallState({ status: "downloading", progress: null });
    onInstallState({ status: "failed", restartRequired: false, reason: "version-changed" });
    onInstallState({ status: "idle" });
    await vi.advanceTimersByTimeAsync(0);

    expect(bannerText()).toBe("A newer update was published. Checking for it now.");
    expect(host.querySelector(".update-banner-install")?.textContent).toBe("Retry");
    expect(host.querySelector(".update-banner-later")).not.toBeNull();
    notifier.destroy?.();
  });

  it("a version change since the banner checks again and shows the new version", async () => {
    const notifier = await mountWithAvailableUpdate();
    mockCheckForUpdate.mockResolvedValue({ available: true, version: "1.2.1", body: "" });
    onInstallState({ status: "failed", restartRequired: false, reason: "version-changed" });
    await vi.waitFor(() => expect(bannerText()).toBe("OwnCord 1.2.1 is ready to install"));

    (host.querySelector(".update-banner-install") as HTMLButtonElement).click();
    expect(mockDownloadAndInstall).toHaveBeenLastCalledWith("https://s.example", "1.2.1");
    notifier.destroy?.();
  });

  it("a missing Android install permission says where to allow it", async () => {
    const notifier = await mountWithAvailableUpdate();
    onInstallState({ status: "failed", restartRequired: false, reason: "android-permission" });

    expect(bannerText()).toBe(
      "Allow OwnCord to install apps on the settings page that opened, then tap Retry.",
    );
    expect(host.querySelector(".update-banner-install")?.textContent).toBe("Retry");
    notifier.destroy?.();
  });

  it("announces an available update when the banner first appears", async () => {
    const notifier = await mountWithAvailableUpdate();
    const live = host.querySelector("[data-testid='update-announce']") as HTMLElement;
    expect(live.textContent).toBe("OwnCord 1.2.0 is ready to install");
    notifier.destroy?.();
  });

  it("shares the offer, notes included, and opens About from See what's new", async () => {
    mockCheckForUpdate.mockResolvedValue({ available: true, version: "1.2.0", body: "- Fixes" });
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);
    await vi.advanceTimersByTimeAsync(3000);
    expect(getAvailableUpdate()).toEqual({
      version: "1.2.0",
      body: "- Fixes",
      serverUrl: "https://s.example",
    });

    const link = host.querySelector<HTMLButtonElement>(".update-banner-link")!;
    expect(link.textContent).toBe("See what's new");
    link.click();
    expect(uiStore.getState().settingsOpen).toBe(true);
    expect(uiStore.getState().settingsTab).toBe("About");

    // Dismissing the banner keeps the offer for the About tab.
    (host.querySelector(".update-banner-later") as HTMLButtonElement).click();
    expect(getAvailableUpdate()?.version).toBe("1.2.0");

    // A page that goes away forgets it: the next server may offer another.
    notifier.destroy?.();
    expect(getAvailableUpdate()).toBeNull();
  });

  it("draws a progress bar with the size while the download size is known", async () => {
    mockDownloadAndInstall.mockImplementation(() => new Promise<void>(() => {}));
    const notifier = await mountWithAvailableUpdate();
    onInstallState({ status: "downloading", progress: null });
    expect(host.querySelector(".update-banner-progress")).toBeNull();

    onInstallState({
      status: "downloading",
      progress: { received: 25 * 1024 * 1024, total: 100 * 1024 * 1024 },
    });
    const fill = host.querySelector<HTMLElement>(".update-banner-progress-fill")!;
    expect(fill.style.width).toBe("25%");
    expect(host.querySelector(".update-banner-size")?.textContent).toBe("25.0 of 100.0 MB");
    expect(host.querySelector(".update-banner-progress")?.getAttribute("aria-hidden")).toBe("true");
    notifier.destroy?.();
  });

  it("warns on Windows that the unsigned installer triggers SmartScreen", async () => {
    const ua = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0",
      );
    const notifier = await mountWithAvailableUpdate();
    const warning = host.querySelector(".update-banner-warning");
    expect(warning?.textContent).toContain("Windows protected your PC");
    const describedBy = host
      .querySelector(".update-banner-install")
      ?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(host.querySelector(`#${describedBy}`)).toBe(warning);
    notifier.destroy?.();
    ua.mockRestore();
  });

  it("shows no SmartScreen warning off Windows", async () => {
    const ua = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
      );
    const notifier = await mountWithAvailableUpdate();
    expect(host.querySelector(".update-banner-warning")).toBeNull();
    expect(host.querySelector(".update-banner-install")?.hasAttribute("aria-describedby")).toBe(
      false,
    );
    notifier.destroy?.();
    ua.mockRestore();
  });

  it("does not throw (unhandled rejection) when destroyed mid-download and the download later fails", async () => {
    let rejectDownload: (err: Error) => void = () => {};
    mockDownloadAndInstall.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDownload = reject;
        }),
    );

    const notifier = await mountWithAvailableUpdate();
    (host.querySelector(".update-banner-install") as HTMLButtonElement).click();

    // Page swap / logout tears the component down while the download is
    // still in flight -- the banner element is now null.
    notifier.destroy?.();

    // Real timers so the unhandledRejection check (a macrotask under Node)
    // can actually run before the assertion. No @types/node in this project
    // (tsconfig has no "node" lib), so reach the global the same untyped way
    // other suites reach a browser-only global jsdom doesn't type either
    // (see audio-pipeline-vad-worklet.test.ts's globalThis casts).
    vi.useRealTimers();
    const unhandled = vi.fn();
    (globalThis as any).process.once("unhandledRejection", unhandled);
    rejectDownload(new Error("boom"));
    await new Promise((r) => setTimeout(r, 0));

    expect(unhandled).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Deferred check timer lifecycle
// ---------------------------------------------------------------------------

describe("createUpdateNotifier deferred check timer", () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockCheckForUpdate.mockResolvedValue({ available: false, version: null, body: null });
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    vi.useRealTimers();
    host.remove();
  });

  it("does not check for updates when destroyed before the delayed check fires", async () => {
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);

    // Page swap / logout tears the component down inside the 3s window.
    notifier.destroy?.();
    await vi.advanceTimersByTimeAsync(3000);

    expect(mockCheckForUpdate).not.toHaveBeenCalled();
  });

  it("still checks for updates when the component stays mounted", async () => {
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);

    await vi.advanceTimersByTimeAsync(3000);

    expect(mockCheckForUpdate).toHaveBeenCalledWith("https://s.example");
    notifier.destroy?.();
  });
});

// ---------------------------------------------------------------------------
// The connected path must not turn silence into "update required" (B7-12,
// Decision 5). A 204 from /client-update is either "already latest" or the
// server withholding a release NEWER than itself — the latter protects this
// compatible client from updating into a refusal. A failed check resolves the
// no-update default. Both must yield no notice of any kind.
// ---------------------------------------------------------------------------

describe("createUpdateNotifier connected-path silence", () => {
  let host: HTMLElement;
  useBannerHost((created) => {
    host = created;
  });

  it("shows no notice when the server answers 204 / no update", async () => {
    mockCheckForUpdate.mockResolvedValue({
      available: false,
      version: null,
      body: null,
      manual_upgrade: false,
    });
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);
    await vi.advanceTimersByTimeAsync(3000);

    expect(host.querySelector(".update-banner")).toBeNull();
    expect(host.querySelector(".incompatible-notice")).toBeNull();
    notifier.destroy?.();
  });

  it("shows no notice when the check is offline (resolves the no-update default)", async () => {
    mockCheckForUpdate.mockRejectedValue(new Error("network error"));
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);
    await vi.advanceTimersByTimeAsync(3000);

    expect(host.querySelector(".update-banner")).toBeNull();
    expect(host.querySelector(".incompatible-notice")).toBeNull();
    notifier.destroy?.();
  });
});

describe("createUpdateNotifier on a .deb install the server gave no offer", () => {
  let host: HTMLElement;
  useBannerHost((created) => {
    host = created;
  });

  it("says the server offered nothing instead of claiming the install cannot update itself", async () => {
    mockCheckForUpdate.mockResolvedValue({
      available: false,
      version: null,
      body: null,
      manual_upgrade: true,
      unconfirmed: true,
    });
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);
    await vi.advanceTimersByTimeAsync(3000);

    const text = host.querySelector(".update-banner-text")?.textContent;
    expect(text).toBe(
      "The server offered no update for this install. If one exists, ask your server administrator.",
    );
    expect(text).not.toContain("cannot update itself");
    expect(host.querySelector(".update-banner-install")).toBeNull();
    notifier.destroy?.();
  });
});

describe("createUpdateNotifier on a phone", () => {
  let host: HTMLElement;
  let phone = true;
  let toasts: ToastContainer;
  useBannerHost((created) => {
    host = created;
    phone = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q: string) => ({ matches: phone && q === PHONE_LAYOUT_QUERY })),
    );
    toasts = createToastContainer();
    toasts.mount(document.body);
    initToast(toasts);
  });
  afterEach(() => {
    teardownToast();
    toasts.destroy?.();
    vi.unstubAllGlobals();
  });

  async function mountOnPhone(): Promise<ReturnType<typeof createUpdateNotifier>> {
    mockCheckForUpdate.mockResolvedValue({ available: true, version: "1.2.0", body: "" });
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example", dockOnPhone: true });
    notifier.mount(host);
    await vi.advanceTimersByTimeAsync(3000);
    return notifier;
  }
  const dock = (): HTMLElement => document.querySelector<HTMLElement>(".toast-dock")!;
  const rotate = (toPhone: boolean): void => {
    phone = toPhone;
    window.dispatchEvent(new Event("resize"));
  };

  it("docks the card in the toast stack instead of the top of the page", async () => {
    const notifier = await mountOnPhone();
    const banner = dock().querySelector(".update-banner")!;
    expect(banner.classList.contains("update-banner--docked")).toBe(true);
    expect(host.querySelector(".update-banner")).toBeNull();
    // The notifier's own live region still announces it, once.
    expect(host.querySelector("[data-testid='update-announce']")?.textContent).toBe(
      "OwnCord 1.2.0 is ready to install",
    );
    notifier.destroy?.();
    expect(dock().childElementCount).toBe(0);
  });

  it("keeps the top banner where it is told not to dock (the connect page)", async () => {
    mockCheckForUpdate.mockResolvedValue({ available: true, version: "1.2.0", body: "" });
    const notifier = createUpdateNotifier({ serverUrl: "https://s.example" });
    notifier.mount(host);
    await vi.advanceTimersByTimeAsync(3000);
    expect(host.firstElementChild?.classList.contains("update-banner")).toBe(true);
    expect(document.querySelector(".toast-dock")).toBeNull();
    notifier.destroy?.();
  });

  it("falls back to the top of the page while there is no toast stack", async () => {
    teardownToast();
    const notifier = await mountOnPhone();
    const banner = host.querySelector(".update-banner")!;
    expect(banner.classList.contains("update-banner--docked")).toBe(false);
    notifier.destroy?.();
  });

  it("moves one card between the dock and the top as the layout changes, mid-download", async () => {
    mockDownloadAndInstall.mockImplementation(() => {
      onInstallState({ status: "downloading", progress: { received: 25, total: 100 } });
      return new Promise(() => {});
    });
    const notifier = await mountOnPhone();
    dock().querySelector<HTMLButtonElement>(".update-banner-install")!.click();
    const card = dock().querySelector(".update-banner")!;
    expect(card.querySelector(".update-banner-text")?.textContent).toBe("Downloading update… 25%");

    rotate(false);
    expect(host.firstElementChild).toBe(card);
    expect(card.classList.contains("update-banner--docked")).toBe(false);
    expect(document.querySelectorAll(".update-banner")).toHaveLength(1);

    onInstallState({ status: "downloading", progress: { received: 50, total: 100 } });
    rotate(true);
    expect(dock().firstElementChild).toBe(card);
    expect(card.querySelector(".update-banner-text")?.textContent).toBe("Downloading update… 50%");
    expect(document.querySelectorAll(".update-banner")).toHaveLength(1);
    notifier.destroy?.();
  });

  it("records Later as putting the offer off, until the page goes", async () => {
    const putOff = vi.fn();
    const unsubscribe = subscribeDismissedUpdate(putOff);
    const notifier = await mountOnPhone();
    expect(putOff).toHaveBeenLastCalledWith(null);
    dock().querySelector<HTMLButtonElement>(".update-banner-later")!.click();
    expect(document.querySelector(".update-banner")).toBeNull();
    expect(putOff).toHaveBeenLastCalledWith(expect.objectContaining({ version: "1.2.0" }));

    notifier.destroy?.();
    expect(putOff).toHaveBeenLastCalledWith(null);
    unsubscribe();
  });

  it("shows the card again, no longer put off, once an install starts from About", async () => {
    const putOff = vi.fn();
    const unsubscribe = subscribeDismissedUpdate(putOff);
    const notifier = await mountOnPhone();
    dock().querySelector<HTMLButtonElement>(".update-banner-later")!.click();
    onInstallState({ status: "downloading", progress: null });
    expect(dock().querySelector(".update-banner-text")?.textContent).toBe("Downloading update…");
    expect(putOff).toHaveBeenLastCalledWith(null);
    notifier.destroy?.();
    unsubscribe();
  });

  it("keeps Later for that version across a restart, and points at it from the menu", async () => {
    const first = await mountOnPhone();
    dock().querySelector<HTMLButtonElement>(".update-banner-later")!.click();
    first.destroy?.();

    // A fresh page (cold start, or another server) gets the same offer.
    const putOff = vi.fn();
    const unsubscribe = subscribeDismissedUpdate(putOff);
    const second = await mountOnPhone();
    expect(document.querySelector(".update-banner")).toBeNull();
    expect(putOff).toHaveBeenLastCalledWith(expect.objectContaining({ version: "1.2.0" }));
    second.destroy?.();

    // A newer version is a new offer.
    mockCheckForUpdate.mockResolvedValue({ available: true, version: "1.3.0", body: "" });
    const third = createUpdateNotifier({ serverUrl: "https://s.example", dockOnPhone: true });
    third.mount(host);
    await vi.advanceTimersByTimeAsync(3000);
    expect(dock().querySelector(".update-banner-text")?.textContent).toContain("1.3.0");
    third.destroy?.();
    unsubscribe();
  });

  it("keeps Later for this page only while the window is not phone-sized", async () => {
    const first = await mountOnPhone();
    rotate(false);
    host.querySelector<HTMLButtonElement>(".update-banner-later")!.click();
    expect(document.querySelector(".update-banner")).toBeNull();
    first.destroy?.();

    rotate(true);
    const second = await mountOnPhone();
    expect(dock().querySelector(".update-banner-text")?.textContent).toContain("1.2.0");
    second.destroy?.();
  });

  it("dismissing an install started from Settings keeps the earlier Later", async () => {
    const first = await mountOnPhone();
    dock().querySelector<HTMLButtonElement>(".update-banner-later")!.click();
    first.destroy?.();

    // Next start: the offer stays put off; the user installs from About and
    // backs out of Android's prompt, then dismisses that banner.
    const second = await mountOnPhone();
    onInstallState({ status: "failed", restartRequired: false, reason: "android-confirm" });
    dock().querySelector<HTMLButtonElement>(".update-banner-later")!.click();
    expect(document.querySelector(".update-banner")).toBeNull();
    second.destroy?.();

    const third = await mountOnPhone();
    expect(document.querySelector(".update-banner")).toBeNull();
    third.destroy?.();
  });

  it("stops following the layout once destroyed", async () => {
    const notifier = await mountOnPhone();
    notifier.destroy?.();
    rotate(false);
    expect(host.querySelector(".update-banner")).toBeNull();
  });
});
