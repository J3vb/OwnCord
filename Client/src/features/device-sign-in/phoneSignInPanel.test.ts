import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@lib/api";
import { refuseOtherCert, scannedCertFor } from "@lib/net/scannedCert";
import type { DeviceCodePoll } from "@lib/types";
import { createPhoneSignInPanel, scanToSignIn } from "./phoneSignInPanel";
import type { QrSignInSource } from "./signInCodePanel";

const scanner = vi.hoisted(() => ({
  read: (_text: string): string | (() => void) => "",
}));
vi.mock("./scanDialog", () => ({
  openScanDialog: (options: { onText: typeof scanner.read }) => {
    scanner.read = options.onText;
  },
}));

const CODE = "c".repeat(43);
const gone = new ApiClientError(404, "NOT_FOUND", "gone");
let owner = new AbortController();

const find = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="phone-sign-in${id}"]`)!;

function setup(polls: (DeviceCodePoll | Error)[] = []) {
  const source = {
    supported: () => undefined,
    open: vi.fn<QrSignInSource["open"]>(),
    claim: vi.fn<QrSignInSource["claim"]>(async () => ({
      secret: "s",
      number: "42",
      username: "anna",
    })),
    poll: vi.fn<QrSignInSource["poll"]>(async () => {
      const next = polls.shift() ?? { status: "confirm" as const };
      if (next instanceof Error) throw next;
      return next;
    }),
    finish: vi.fn<QrSignInSource["finish"]>(async () => {}),
  };
  const calls = { onBack: vi.fn(), onScanAgain: vi.fn(), onApproved: vi.fn() };
  const start = () => {
    const panel = createPhoneSignInPanel({
      code: {
        kind: "add",
        host: "home.example.com:8443",
        code: CODE,
        fingerprint: "ab".repeat(32),
        text: "scanned",
      },
      source,
      signal: owner.signal,
      ...calls,
    });
    document.body.replaceChildren(panel.element);
    return panel;
  };
  return { source, start, find, ...calls, text: () => find("").textContent };
}

beforeEach(() => {
  vi.useFakeTimers();
  owner = new AbortController();
});
afterEach(() => {
  owner.abort();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("scanning a computer's code on the phone", () => {
  it("takes only an Add a phone code", () => {
    const onCode = vi.fn();
    scanToSignIn(owner.signal, onCode);
    expect(scanner.read("https://example.com")).toBe("That is not an OwnCord sign-in code.");
    expect(scanner.read(`owncord-signin:add?v=2&h=a.example&c=${CODE}`)).toContain("Update");
    expect(scanner.read(`owncord-signin:ok?v=1&h=a.example&c=${CODE}`)).toContain(
      "signs a computer in",
    );
    const take = scanner.read(`owncord-signin:add?v=1&h=a.example&c=${CODE}`);
    expect(onCode).not.toHaveBeenCalled();
    (take as () => void)();
    expect(onCode).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "add", host: "a.example", code: CODE }),
    );
  });

  it("asks whose account it is before the number shows, then hands the session over once", async () => {
    const s = setup([
      { status: "confirm" },
      { status: "approved", token: "tok", user: { id: 1, username: "anna" } },
    ]);
    s.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.source.claim).toHaveBeenCalledExactlyOnceWith("home.example.com:8443", CODE);
    expect(s.text()).toContain("Sign in as anna?");
    expect(s.text()).toContain("home.example.com:8443");
    expect(s.text()).not.toContain("42");
    expect(s.source.poll).not.toHaveBeenCalled();

    s.find("-continue").click();
    expect(s.find("-number").textContent).toBe("42");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.onApproved).toHaveBeenCalledExactlyOnceWith("anna", "tok");
    expect(s.source.poll).toHaveBeenCalledTimes(2);
  });

  it("expects the code's certificate for as long as it runs", async () => {
    const s = setup();
    const panel = s.start();
    expect(scannedCertFor("home.example.com:8443")).toMatchObject({
      fingerprint: Array(32).fill("ab").join(":"),
      text: "scanned",
    });
    expect(scannedCertFor("other.example.com")).toBeNull();
    panel.destroy();
    expect(scannedCertFor("home.example.com:8443")).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
  });

  it("stops when the server shows another certificate than the code names", async () => {
    const s = setup();
    let fail!: (err: Error) => void;
    s.source.claim.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    s.start();
    expect(refuseOtherCert(scannedCertFor("home.example.com:8443")!)).toBe(true);
    fail(new ApiClientError(502, "TLS_CERT_UNVERIFIED", "certificate"));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.text()).toContain("another certificate than the one in the code");
    expect(s.find("-again").hidden).toBe(false);
  });

  it("offers to scan again when the code was used", async () => {
    const s = setup();
    s.source.claim.mockRejectedValue(gone);
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.text()).toContain("The code expired or was already used.");
    s.find("-again").click();
    expect(s.onScanAgain).toHaveBeenCalledOnce();
  });

  it.each<[string, DeviceCodePoll | Error, string]>([
    ["refused", { status: "refused" }, "The sign-in was not approved."],
    ["approved for nobody", { status: "approved", token: "tok" }, "The sign-in was not approved."],
    ["over", gone, "That took too long, or it was cancelled."],
  ])("offers to scan again when the sign-in is %s", async (_name, answer, message) => {
    const s = setup([answer]);
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    s.find("-continue").click();
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.text()).toContain(message);
    expect(s.find("-again").hidden).toBe(false);
    expect(s.onApproved).not.toHaveBeenCalled();
  });
});
