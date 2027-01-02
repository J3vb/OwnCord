import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@lib/api";
import { resetStreamerModeForTest, setStreamerModeAuto } from "@lib/prefs/streamerMode";
import type { DeviceCodePoll } from "@lib/types";
import { createSignInCodePanel, type QrSignInSource } from "./signInCodePanel";

const gone = new ApiClientError(404, "NOT_FOUND", "gone");

function setup(polls: (DeviceCodePoll | Error)[] = [], expiresIn = 120) {
  let opened = 0;
  const source = {
    supported: () => true,
    open: vi.fn<QrSignInSource["open"]>(async () => {
      opened += 1;
      return { code: `code${opened}`, secret: `secret${opened}`, expires_in: expiresIn };
    }),
    claim: vi.fn<QrSignInSource["claim"]>(),
    poll: vi.fn<QrSignInSource["poll"]>(async () => {
      const next = polls.shift() ?? { status: "waiting" as const };
      // Not "instanceof Error": outside a VM worker, jsdom's DOMException has another Error.
      if (!("status" in next) || next instanceof ApiClientError) throw next;
      return next;
    }),
    finish: vi.fn<QrSignInSource["finish"]>(async () => {}),
  };
  const owner = new AbortController();
  const onBack = vi.fn();
  const onApproved = vi.fn();
  const panel = createSignInCodePanel({
    host: "chat.example.com",
    source,
    signal: owner.signal,
    onBack,
    onApproved,
  });
  document.body.append(panel.element);
  const find = (id: string) => panel.element.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  return { source, owner, onBack, onApproved, panel, find, text: () => panel.element.textContent };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  document.body.replaceChildren();
  resetStreamerModeForTest();
  vi.useRealTimers();
});

describe("the QR code on the sign-in form", () => {
  it("shows a code, then the number, then hands the session over once", async () => {
    const s = setup([
      { status: "waiting" },
      { status: "confirm", number: "47", username: "anna" },
      { status: "approved", token: "tok", user: { id: 1, username: "anna" } },
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.find("qr-code")?.querySelector("svg")).not.toBeNull();
    expect(s.text()).toContain("chat.example.com · new code in 2:00");

    await vi.advanceTimersByTimeAsync(4000);
    expect(s.find("qr-code")).toBeNull();
    expect(s.find("qr-sign-in-number")?.textContent).toBe("47");
    expect(s.text()).toContain("anna");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.onApproved).toHaveBeenCalledExactlyOnceWith("anna", "tok");
    expect(s.source.poll).toHaveBeenCalledTimes(3);
    expect(s.source.poll).toHaveBeenCalledWith("secret1");
  });

  it("never has two polls out at once", async () => {
    const s = setup();
    let answer!: (poll: DeviceCodePoll) => void;
    s.source.poll.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.source.poll).toHaveBeenCalledTimes(1);
    answer({ status: "waiting" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.source.poll).toHaveBeenCalledTimes(2);
  });

  it("renews an expired code by itself for ten minutes, then waits for a click", async () => {
    const s = setup();
    await vi.advanceTimersByTimeAsync(121_000);
    expect(s.source.open).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(s.source.open).toHaveBeenCalledTimes(5);
    expect(s.text()).toContain("The code expired.");
    s.find("qr-sign-in-again")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.source.open).toHaveBeenCalledTimes(6);
    expect(s.find("qr-code")).not.toBeNull();
  });

  it("shows the number to a phone that scanned just before the code ran out", async () => {
    const s = setup([], 121);
    await vi.advanceTimersByTimeAsync(120_500);
    s.source.poll.mockResolvedValue({ status: "confirm", number: "47", username: "anna" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.find("qr-sign-in-number")?.textContent).toBe("47");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.source.open).toHaveBeenCalledOnce();
  });

  it("keeps an approved sign-in the server still writes after the code ran out", async () => {
    const s = setup(
      [
        { status: "confirm", number: "47", username: "anna" },
        new TypeError("offline"),
        { status: "waiting" },
        { status: "approved", token: "tok", user: { id: 1, username: "anna" } },
      ],
      3,
    );
    await vi.advanceTimersByTimeAsync(9000);
    expect(s.text()).not.toContain("That took too long");
    expect(s.onApproved).toHaveBeenCalledExactlyOnceWith("anna", "tok");
  });

  it("shows a new code when the server stays silent after the old one ran out", async () => {
    const s = setup();
    s.source.poll.mockReturnValue(new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(154_000);
    expect(s.source.open).toHaveBeenCalledOnce();
    expect(s.text()).toContain("new code in 0:00");
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.source.open).toHaveBeenCalledTimes(2);
  });

  it("keeps asking through a dropped connection", async () => {
    const s = setup([
      new TypeError("offline"),
      { status: "confirm", number: "05", username: "anna" },
      new TypeError("offline"),
      { status: "approved", token: "tok", user: { id: 1, username: "anna" } },
    ]);
    await vi.advanceTimersByTimeAsync(9000);
    expect(s.onApproved).toHaveBeenCalledOnce();
  });

  it.each([
    [{ status: "refused" } as const, "The sign-in was not approved."],
    [gone, "That took too long, or it was cancelled."],
  ])("ends after the number on %s", async (last, message) => {
    const s = setup([{ status: "confirm", number: "47", username: "anna" }, last]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.text()).toContain(message);
    expect(s.find("qr-sign-in-number")).toBeNull();
    expect(s.find("qr-sign-in-again")!.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.source.poll).toHaveBeenCalledTimes(2);
  });

  it("says so when the server is too old, and can try again", async () => {
    const source: QrSignInSource = {
      supported: () => undefined,
      claim: vi.fn<QrSignInSource["claim"]>(),
      open: vi
        .fn<QrSignInSource["open"]>()
        .mockRejectedValueOnce(gone)
        .mockResolvedValue({ code: "c", secret: "s", expires_in: 120 }),
      poll: async () => ({ status: "waiting" }),
      finish: async () => {},
    };
    const owner = new AbortController();
    const panel = createSignInCodePanel({
      host: "h",
      source,
      signal: owner.signal,
      onBack: () => {},
      onApproved: () => {},
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(panel.element.textContent).toContain("does not support signing in with a QR code yet");
    panel.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(panel.element.querySelector("svg")).not.toBeNull();
    owner.abort();
  });

  it("stops asking when the form goes away or the user goes back", async () => {
    const s = setup();
    await vi.advanceTimersByTimeAsync(0);
    s.owner.abort();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.source.poll).not.toHaveBeenCalled();

    const other = setup();
    await vi.advanceTimersByTimeAsync(0);
    other.find("qr-sign-in-back")!.click();
    expect(other.onBack).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(other.source.poll).not.toHaveBeenCalled();
  });

  it("covers the code in streamer mode, also the next one, and still shows the number", async () => {
    const s = setup();
    await vi.advanceTimersByTimeAsync(0);
    const stage = s.find("qr-code")!.parentElement!;
    const note = s.find("qr-sign-in-covered")!;
    expect([stage.hidden, note.hidden]).toEqual([false, true]);

    setStreamerModeAuto(true);
    expect([stage.hidden, note.hidden]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(121_000);
    expect(s.source.open).toHaveBeenCalledTimes(2);
    expect(s.find("qr-code")!.parentElement).toBe(stage);
    expect([stage.hidden, note.hidden]).toEqual([true, false]);

    setStreamerModeAuto(false);
    expect([stage.hidden, note.hidden]).toEqual([false, true]);

    setStreamerModeAuto(true);
    s.source.poll.mockResolvedValue({ status: "confirm", number: "47", username: "anna" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.find("qr-sign-in-number")?.textContent).toBe("47");
    expect([stage.hidden, note.hidden]).toEqual([false, true]);
  });

  it("starts covered when streamer mode is already on", async () => {
    setStreamerModeAuto(true);
    const s = setup();
    const note = s.find("qr-sign-in-covered")!;
    expect(note.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.find("qr-code")!.parentElement!.hidden).toBe(true);
    expect(note.hidden).toBe(false);
    s.owner.abort();
    setStreamerModeAuto(false);
    expect(note.hidden).toBe(false);
  });

  it("goes back when another sign-in took over", async () => {
    const s = setup([new DOMException("ended", "AbortError")]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.onBack).toHaveBeenCalledOnce();
  });
});
