// The sign-in form's QR code: when the button shows, how the code takes the
// form's place, and what ends it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../helpers/connectPageMocks";
import { mountPage, useConnectPageContainer } from "../helpers/connectPageHarness";
import type { QrSignInSource } from "../../src/features/device-sign-in/signInCodePanel";
import { ApiClientError, TLS_CERT_CODE } from "@lib/api";

vi.mock("../../src/features/connection/credentials", () => mocks.netCredentialsMock());
vi.mock("../../src/features/settings/SettingsOverlay", () => mocks.settingsOverlayMock());
const host = vi.hoisted(() => ({ android: false }));
vi.mock("@lib/hostPlatform", async (original) => ({
  ...(await original<typeof import("@lib/hostPlatform")>()),
  isAndroidHost: () => host.android,
}));

const scanner = vi.hoisted(() => ({
  read: null as ((text: string) => string | (() => void)) | null,
}));
vi.mock("../../src/features/device-sign-in/scanDialog", () => ({
  openScanDialog: (options: { onText: (text: string) => string | (() => void) }) => {
    scanner.read = options.onText;
  },
}));

describe("signing in with a QR code from the form", () => {
  let container: HTMLDivElement;
  useConnectPageContainer((mounted) => {
    container = mounted;
  });
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    host.android = false;
    scanner.read = null;
    vi.useRealTimers();
  });

  function source() {
    return {
      supported: vi.fn<QrSignInSource["supported"]>(() => true),
      open: vi.fn<QrSignInSource["open"]>(async () => ({
        code: "c",
        secret: "s",
        expires_in: 120,
      })),
      claim: vi.fn<QrSignInSource["claim"]>(async () => ({
        secret: "s",
        number: "42",
        username: "anna",
      })),
      poll: vi.fn<QrSignInSource["poll"]>(async () => ({ status: "waiting" })),
      finish: vi.fn<QrSignInSource["finish"]>(async () => {}),
    };
  }
  const button = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="qr-sign-in-open"]');
  const form = () => container.querySelector<HTMLFormElement>("form.connect-form")!;
  const panel = () => container.querySelector<HTMLElement>('[data-testid="qr-sign-in"]');
  const banner = () => container.querySelector(".error-banner")!;

  /** Mount with a server picked and the code open. */
  async function openCode(qrSignIn = source()) {
    const page = mountPage(container, { qrSignIn });
    page.selectServer("chat.example.com");
    button()!.click();
    await vi.waitFor(() => expect(panel()).not.toBeNull());
    await vi.advanceTimersByTimeAsync(0);
    return { page, qrSignIn };
  }

  it("takes the form's place and gives it back", async () => {
    const { page, qrSignIn } = await openCode();
    expect(qrSignIn.open).toHaveBeenCalledExactlyOnceWith("chat.example.com");
    expect(form().hidden).toBe(true);
    container.querySelector<HTMLElement>('[data-testid="qr-sign-in-back"]')!.focus();
    container.querySelector<HTMLElement>('[data-testid="qr-sign-in-back"]')!.click();
    expect(panel()).toBeNull();
    expect(form().hidden).toBe(false);
    expect(document.activeElement).toBe(button());
    page.destroy?.();
  });

  it("asks for a server address first", async () => {
    const qrSignIn = source();
    const page = mountPage(container, { qrSignIn });
    button()!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(banner().classList.contains("visible")).toBe(true);
    expect(document.activeElement).toBe(container.querySelector("#host"));
    expect(qrSignIn.open).not.toHaveBeenCalled();
    page.destroy?.();
  });

  it("shows the button for signing in only, and not for a server that is too old", () => {
    const qrSignIn = source();
    const page = mountPage(container, { qrSignIn });
    expect(button()!.hidden).toBe(false);
    container.querySelector<HTMLElement>(".form-switch button")!.click();
    expect(button()!.hidden).toBe(true);
    container.querySelector<HTMLElement>(".form-switch button")!.click();
    qrSignIn.supported.mockReturnValue(false);
    page.selectServer("old.example.com");
    expect(button()!.hidden).toBe(true);
    qrSignIn.supported.mockReturnValue(undefined);
    page.selectServer("unknown.example.com");
    expect(button()!.hidden).toBe(false);
    page.destroy?.();
  });

  it("ends the code when another server is picked", async () => {
    const { page, qrSignIn } = await openCode();
    page.selectServer("other.example.com");
    expect(panel()).toBeNull();
    expect(form().hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(qrSignIn.poll).not.toHaveBeenCalled();
    page.destroy?.();
  });

  it("starts the session once approved, and shows the form with the reason when that fails", async () => {
    const qrSignIn = source();
    qrSignIn.poll.mockResolvedValue({
      status: "approved",
      token: "tok",
      user: { id: 1, username: "anna" },
    });
    qrSignIn.finish.mockRejectedValue(new Error("The server went away"));
    const { page } = await openCode(qrSignIn);
    await vi.advanceTimersByTimeAsync(2000);
    expect(qrSignIn.finish).toHaveBeenCalledExactlyOnceWith("chat.example.com", "anna", "tok");
    expect(panel()).toBeNull();
    expect(form().hidden).toBe(false);
    expect(banner().textContent).toBe("The server went away");
    page.destroy?.();
  });

  it("asks for the code again once the server's certificate is accepted", async () => {
    const qrSignIn = source();
    qrSignIn.open.mockRejectedValueOnce(new ApiClientError(502, TLS_CERT_CODE, "certificate"));
    const { page } = await openCode(qrSignIn);
    expect(container.querySelector('[data-testid="qr-code"]')).toBeNull();
    page.resubmitAfterCertAccept("chat.example.com");
    await vi.advanceTimersByTimeAsync(0);
    expect(qrSignIn.open).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="qr-code"]')).not.toBeNull();
    page.destroy?.();
  });

  describe("in the phone app", () => {
    const scanned =
      `owncord-signin:add?v=1&h=home.example.com%3A8443&c=${"c".repeat(43)}` +
      `&fp=${"ab".repeat(32)}`;
    const phone = (id: string) =>
      container.querySelector<HTMLElement>(`[data-testid="phone-sign-in${id}"]`);

    async function scan(qrSignIn = source()) {
      host.android = true;
      const page = mountPage(container, { qrSignIn });
      button()!.click();
      await vi.waitFor(() => expect(scanner.read).not.toBeNull());
      const answer = scanner.read!(scanned);
      if (typeof answer === "string") throw new Error(answer);
      answer();
      await vi.advanceTimersByTimeAsync(0);
      return { page, qrSignIn };
    }

    it("scans a computer's code and signs in to the server it names", async () => {
      const qrSignIn = source();
      qrSignIn.supported.mockReturnValue(false);
      qrSignIn.poll.mockResolvedValue({
        status: "approved",
        token: "tok",
        user: { id: 1, username: "anna" },
      });
      const { page } = await scan(qrSignIn);
      expect(button()!.textContent).toBe("Scan QR code");
      expect(button()!.hidden).toBe(false);
      expect(qrSignIn.claim).toHaveBeenCalledExactlyOnceWith(
        "home.example.com:8443",
        "c".repeat(43),
      );
      expect(form().hidden).toBe(true);
      phone("-continue")!.click();
      await vi.advanceTimersByTimeAsync(2000);
      expect(qrSignIn.finish).toHaveBeenCalledExactlyOnceWith(
        "home.example.com:8443",
        "anna",
        "tok",
      );
      page.destroy?.();
    });

    it("answers the code again once the server's certificate is accepted", async () => {
      const qrSignIn = source();
      qrSignIn.claim.mockRejectedValueOnce(new ApiClientError(502, TLS_CERT_CODE, "certificate"));
      const { page } = await scan(qrSignIn);
      page.resubmitAfterCertAccept("home.example.com:8443");
      await vi.advanceTimersByTimeAsync(0);
      expect(qrSignIn.claim).toHaveBeenCalledTimes(2);
      expect(phone("")!.textContent).toContain("Sign in as anna?");
      page.destroy?.();
    });

    it("goes back to the form without the scanned server", async () => {
      const { page } = await scan();
      expect(phone("")!.textContent).toContain("On home.example.com:8443.");
      phone("-back")!.click();
      expect(container.querySelector<HTMLInputElement>("#host")!.value).toBe("");
      expect(phone("")).toBeNull();
      expect(form().hidden).toBe(false);
      page.destroy?.();
    });
  });
});
