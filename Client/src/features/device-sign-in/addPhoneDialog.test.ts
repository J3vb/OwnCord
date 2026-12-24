import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@lib/api";
import { resetStreamerModeForTest, setStreamerModeAuto } from "@lib/prefs/streamerMode";
import type { DeviceCodeRequest } from "@lib/types";
import { openAddPhoneDialog, type AddPhoneSource } from "./addPhoneDialog";

const request = (status: DeviceCodeRequest["status"]): DeviceCodeRequest => ({
  id: "r1",
  status,
  device: status === "waiting" ? "" : "tauri-plugin-http/2.6.0",
  ip: status === "waiting" ? "" : "203.0.113.5",
  same_address: true,
  expires_in: 120,
});

let owner = new AbortController();

const find = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="${id}"]`);

function setup(host = "chat.example.com") {
  let status: DeviceCodeRequest["status"] = "waiting";
  const source = {
    supported: async () => true,
    server: () => ({ host, fingerprint: "ab".repeat(32) }),
    open: vi.fn<AddPhoneSource["open"]>(async () => ({ id: "r1", code: "c", expires_in: 120 })),
    get: vi.fn<AddPhoneSource["get"]>(async () => request(status)),
    approve: vi.fn<AddPhoneSource["approve"]>(async () => {}),
    cancel: vi.fn<AddPhoneSource["cancel"]>(async () => {}),
  };
  const onAdded = vi.fn();
  const modal = openAddPhoneDialog({ source, signal: owner.signal, onAdded });
  const type = (id: string, value: string) => {
    find<HTMLInputElement>(id)!.value = value;
    find("add-phone-next")!.click();
    return vi.advanceTimersByTimeAsync(0);
  };
  return {
    source,
    onAdded,
    modal,
    find,
    type,
    text: () => modal.modal.textContent,
    now: (next: DeviceCodeRequest["status"]) => {
      status = next;
      return vi.advanceTimersByTimeAsync(2000);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  owner = new AbortController();
});
afterEach(() => {
  owner.abort();
  resetStreamerModeForTest();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Add a phone", () => {
  it("goes from the password to the code, the number and the signed-in phone", async () => {
    const s = setup();
    expect(s.find("qr-code")).toBeNull();
    await s.type("add-phone-password", "hunter22");
    expect(s.source.open).toHaveBeenCalledExactlyOnceWith("hunter22");
    expect(s.find("qr-code")).not.toBeNull();
    expect(s.text()).toContain("Works once, for 2:00 more");

    await s.now("confirm");
    expect(s.find("qr-code")).toBeNull();
    expect(s.text()).toContain("OwnCord app at 203.0.113.5");
    await s.type("add-phone-number", "7");
    expect(s.source.approve).not.toHaveBeenCalled();
    await s.type("add-phone-number", "47");
    expect(s.source.approve).toHaveBeenCalledExactlyOnceWith("r1", "47");
    expect(s.onAdded).not.toHaveBeenCalled();

    await s.now("done");
    expect(s.find("add-phone-done")).not.toBeNull();
    expect(s.onAdded).toHaveBeenCalledOnce();
    s.modal.close();
    expect(s.source.cancel).not.toHaveBeenCalled();
  });

  it("keeps the password step on a wrong password", async () => {
    const s = setup();
    await s.type("add-phone-password", "");
    expect(s.source.open).not.toHaveBeenCalled();
    s.source.open.mockRejectedValueOnce(
      new ApiClientError(400, "INVALID_INPUT", "password confirmation failed"),
    );
    await s.type("add-phone-password", "nope");
    expect(s.find("add-phone-problem")!.textContent).toBe("Password confirmation failed");
    await s.type("add-phone-password", "hunter22");
    expect(s.find("qr-code")).not.toBeNull();
  });

  it("starts over after a wrong number", async () => {
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    await s.now("confirm");
    s.source.approve.mockRejectedValueOnce(
      new ApiClientError(400, "INVALID_INPUT", "that number does not match"),
    );
    await s.type("add-phone-number", "11");
    expect(s.find("add-phone-password")).not.toBeNull();
    expect(s.find("add-phone-problem")!.textContent).toBe("That number does not match");
  });

  it("lets the number be sent again after a dropped connection", async () => {
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    await s.now("confirm");
    s.source.approve.mockRejectedValueOnce(new TypeError("offline"));
    await s.type("add-phone-number", "47");
    expect(s.find("add-phone-number")).not.toBeNull();
    await s.type("add-phone-number", "47");
    expect(s.source.approve).toHaveBeenCalledTimes(2);
    expect(s.text()).toContain("Waiting for your phone");
  });

  it("ends the sign-in when the dialog closes before it is approved", async () => {
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    s.modal.close();
    expect(s.source.cancel).toHaveBeenCalledExactlyOnceWith("r1");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.source.get).not.toHaveBeenCalled();
  });

  it("ends a sign-in that opened after the dialog closed", async () => {
    const s = setup();
    let answer!: () => void;
    s.source.open.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ id: "late", code: "c", expires_in: 120 });
        }),
    );
    await s.type("add-phone-password", "hunter22");
    s.modal.close();
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.source.cancel).toHaveBeenCalledExactlyOnceWith("late");
  });

  it("asks for the password again once the code expired", async () => {
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    await vi.advanceTimersByTimeAsync(121_000);
    expect(s.find("qr-code")).toBeNull();
    expect(s.find("add-phone-password")).not.toBeNull();
    expect(s.text()).toContain("The code expired.");
  });

  it("covers the code in the background and in streamer mode", async () => {
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    const stage = s.find("qr-code")!.parentElement!;
    expect(stage.hidden).toBe(false);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(stage.hidden).toBe(true);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(stage.hidden).toBe(false);
    setStreamerModeAuto(true);
    expect(stage.hidden).toBe(true);
  });

  it("explains a server address that only this computer can reach", () => {
    const s = setup("localhost:8443");
    expect(s.text()).toContain("localhost:8443, which a phone cannot reach");
    expect(s.find("add-phone-password")).toBeNull();
    expect(s.find("add-phone-next")!.hidden).toBe(true);
  });
});
