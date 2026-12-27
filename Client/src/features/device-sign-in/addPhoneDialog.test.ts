import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@lib/api";
import { resetStreamerModeForTest, setStreamerModeAuto } from "@lib/prefs/streamerMode";
import type { DeviceCodeRequest } from "@lib/types";
import { createDeferred } from "../../../tests/helpers/deferred";
import { clickOn, pressEnter } from "../../../tests/helpers/keyEvents";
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

const offline = () => new Error("offline");

/** Up to the number step. */
async function numberStep() {
  const s = setup();
  await s.type("add-phone-password", "hunter22");
  await s.now("confirm");
  return s;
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

  it("asks for the number of a phone that scanned just before the code ran out", async () => {
    const s = setup();
    s.source.open.mockResolvedValueOnce({ id: "r1", code: "c", expires_in: 121 });
    await s.type("add-phone-password", "hunter22");
    await vi.advanceTimersByTimeAsync(120_500);
    expect(s.find("qr-code")).not.toBeNull();
    await s.now("confirm");
    expect(s.find("add-phone-number")).not.toBeNull();
    expect(s.source.cancel).not.toHaveBeenCalled();
  });

  it("says the code expired when the server answers so", async () => {
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    await vi.advanceTimersByTimeAsync(119_500);
    s.source.get.mockRejectedValueOnce(new ApiClientError(404, "NOT_FOUND", "gone"));
    await s.now("waiting");
    expect(s.find("add-phone-problem")!.textContent).toBe("The code expired.");
    expect(s.source.cancel).not.toHaveBeenCalled();
  });

  it("covers the code in the background and in streamer mode", async () => {
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    const stage = s.find("qr-code")!.parentElement!;
    expect(stage.hidden).toBe(false);
    expect((stage.nextElementSibling as HTMLElement).hidden).toBe(true);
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

  it("labels the dialog and its fields, and focuses each step's field or button", async () => {
    const s = setup();
    const dialog = document.querySelector('[role="dialog"]')!;
    const title = document.getElementById(dialog.getAttribute("aria-labelledby")!)!;
    expect(title.textContent).toBe("Add a phone");
    const problem = s.find("add-phone-problem")!;
    expect(problem.getAttribute("role")).toBe("alert");
    expect(problem.id).not.toBe("");
    expect(problem.textContent).toBe("");
    const password = find<HTMLInputElement>("add-phone-password")!;
    expect(password.type).toBe("password");
    expect(password.getAttribute("autocomplete")).toBe("current-password");
    expect(password.getAttribute("aria-describedby")).toBe(problem.id);
    expect(password.labels![0]!.textContent).toBe("Password");
    expect(document.activeElement).toBe(password);
    expect(s.text()).toContain("enter your password first");
    expect(s.find("add-phone-next")!.textContent).toBe("Continue");
    expect(s.find("add-phone-cancel")!.textContent).toBe("Cancel");

    await s.type("add-phone-password", "hunter22");
    expect(s.text()).toContain("tap Scan QR code");
    expect(s.text()).toContain("The code is hidden while OwnCord is in the background");
    expect(problem.textContent).toBe("");
    expect(s.find("add-phone-next")!.hidden).toBe(true);
    expect(s.find("qr-code")!.querySelector("svg")!.outerHTML).toContain("QR code to sign a phone");
    expect(document.activeElement).toBe(s.find("add-phone-cancel"));

    await s.now("confirm");
    const number = find<HTMLInputElement>("add-phone-number")!;
    expect(problem.textContent).toBe("");
    expect(number.type).toBe("text");
    expect(number.getAttribute("inputmode")).toBe("numeric");
    expect(number.getAttribute("autocomplete")).toBe("off");
    expect(number.getAttribute("maxlength")).toBe("2");
    expect(number.getAttribute("aria-describedby")).toBe(problem.id);
    expect(number.labels![0]!.textContent).toBe("Number your phone shows");
    expect(document.activeElement).toBe(number);
    expect(document.querySelector("[data-sensitive]")!.textContent).toBe("203.0.113.5");
    expect(s.text()).toContain("Your phone shows no number? Then cancel");
    expect(s.find("add-phone-next")!.hidden).toBe(false);
    expect(s.find("add-phone-next")!.textContent).toBe("Sign in that phone");

    await s.type("add-phone-number", "47");
    expect(document.querySelector('[role="status"]')!.textContent).toBe("Waiting for your phone…");
    expect(s.find("add-phone-next")!.hidden).toBe(true);
    expect(s.find("add-phone-cancel")!.textContent).toBe("Close");
    expect(document.activeElement).toBe(s.find("add-phone-cancel"));
    await s.now("confirm");
    expect(s.text()).toContain("Waiting for your phone");

    await s.now("done");
    expect(s.find("add-phone-done")!.getAttribute("role")).toBe("status");
    expect(s.find("add-phone-done")!.textContent).toBe("Your phone is signed in.");
    expect(s.find("add-phone-cancel")!.textContent).toBe("Close");
    expect(document.activeElement).toBe(s.find("add-phone-cancel"));
  });

  it("closes from its button but not from a click beside it", () => {
    const s = setup();
    const overlay = s.find("add-phone-dialog")!;
    clickOn(overlay);
    expect(s.find("add-phone-dialog")).not.toBeNull();
    s.find("add-phone-cancel")!.click();
    expect(s.find("add-phone-dialog")).toBeNull();
  });

  it("submits with Enter, once, and not while an input method is composing", async () => {
    const s = setup();
    const opening = createDeferred<Awaited<ReturnType<AddPhoneSource["open"]>>>();
    s.source.open.mockReturnValueOnce(opening.promise);
    const password = find<HTMLInputElement>("add-phone-password")!;
    password.value = "hunter22";
    pressEnter(password, { isComposing: true });
    pressEnter(password, { key: "a" });
    expect(s.source.open).not.toHaveBeenCalled();
    expect(pressEnter(password).defaultPrevented).toBe(true);
    pressEnter(password);
    expect(s.source.open).toHaveBeenCalledOnce();
    expect(s.find<HTMLButtonElement>("add-phone-next")!.disabled).toBe(true);
    opening.resolve({ id: "r1", code: "c", expires_in: 120 });
    await s.now("confirm");

    s.source.approve.mockReturnValueOnce(createDeferred<void>().promise);
    const number = find<HTMLInputElement>("add-phone-number")!;
    number.value = " 47 ";
    pressEnter(number);
    pressEnter(number);
    expect(s.source.approve).toHaveBeenCalledExactlyOnceWith("r1", "47");
    expect(s.find<HTMLButtonElement>("add-phone-next")!.disabled).toBe(true);
  });

  it.each(["", "4", "a47", "47a"])("asks for two digits instead of sending %j", async (value) => {
    const s = await numberStep();
    s.find("add-phone-cancel")!.focus();
    await s.type("add-phone-number", value);
    await s.now("confirm");
    expect(s.find("add-phone-done")).toBeNull();
    expect(s.source.approve).not.toHaveBeenCalled();
    expect(s.find("add-phone-problem")!.textContent).toBe("Type the two digits your phone shows.");
    expect(document.activeElement).toBe(s.find("add-phone-number"));
    await s.type("add-phone-number", "47");
    expect(s.find("add-phone-problem")!.textContent).toBe("");
  });

  it.each([
    [new ApiClientError(404, "NOT_FOUND", "gone"), "does not support signing in with a QR code"],
    [offline(), "offline"],
  ])("says why no code was opened: %s", async (error, message) => {
    const s = setup();
    s.source.open.mockRejectedValueOnce(error);
    s.find("add-phone-cancel")!.focus();
    await s.type("add-phone-password", "hunter22");
    expect(s.find("add-phone-problem")!.textContent).toContain(message);
    const password = find<HTMLInputElement>("add-phone-password")!;
    expect(document.activeElement).toBe(password);
    expect(password.selectionEnd! - password.selectionStart!).toBe(8);
  });

  it("asks for the password before anything is sent", async () => {
    const s = setup();
    s.find("add-phone-cancel")!.focus();
    await s.type("add-phone-password", "");
    expect(s.find("add-phone-problem")!.textContent).toBe("Password is required.");
    expect(document.activeElement).toBe(s.find("add-phone-password"));
  });

  it("goes back to the password when the code cannot be drawn", async () => {
    const s = setup();
    s.source.open.mockResolvedValueOnce({ id: "r1", code: "c".repeat(8000), expires_in: 120 });
    await s.type("add-phone-password", "hunter22");
    expect(s.find("add-phone-problem")!.textContent).toBe("The QR code could not be drawn.");
    expect(s.source.cancel).toHaveBeenCalledExactlyOnceWith("r1");
    expect(s.find("add-phone-next")!.hidden).toBe(false);
  });

  it("covers a code that opens while the app is in the background", async () => {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const s = setup();
    await s.type("add-phone-password", "hunter22");
    expect(s.find("qr-code")!.parentElement!.hidden).toBe(true);
  });

  it("asks again after a dropped poll, as late as the server asks", async () => {
    const s = setup();
    s.source.get.mockRejectedValueOnce(new ApiClientError(429, "RATE_LIMITED", "slow", 10_000));
    await s.type("add-phone-password", "hunter22");
    await vi.advanceTimersByTimeAsync(11_000);
    expect(s.source.get).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.source.get).toHaveBeenCalledTimes(2);
    expect(s.find("qr-code")).not.toBeNull();
  });

  it.each([
    ["gone", new ApiClientError(404, "NOT_FOUND", "gone"), "That took too long"],
    ["refused", new ApiClientError(403, "INVALID_INPUT", "no more"), "No more"],
  ])("returns to the password when a poll finds the sign-in %s", async (_, error, message) => {
    const s = setup();
    s.source.get.mockRejectedValueOnce(error);
    await s.type("add-phone-password", "hunter22");
    await s.now("waiting");
    expect(s.find("add-phone-problem")!.textContent).toContain(message);
    expect(s.find("add-phone-password")).not.toBeNull();
    s.modal.close();
    expect(s.source.cancel).not.toHaveBeenCalled();
  });

  it("says so when the phone's sign-in is refused", async () => {
    const s = await numberStep();
    await s.now("refused");
    expect(s.find("add-phone-problem")!.textContent).toBe("The sign-in was not approved.");
    expect(s.find("add-phone-password")).not.toBeNull();
  });

  it("closes when a poll is cancelled", async () => {
    const s = setup();
    s.source.get.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    await s.type("add-phone-password", "hunter22");
    await s.now("waiting");
    expect(s.find("add-phone-dialog")).toBeNull();
  });

  it.each(["answer", "failure"])(
    "ignores a poll %s that arrives after the code expired",
    async (kind) => {
      const s = setup();
      const poll = createDeferred<DeviceCodeRequest>();
      s.source.open.mockResolvedValueOnce({ id: "r1", code: "c", expires_in: 3 });
      s.source.get.mockReturnValueOnce(poll.promise);
      await s.type("add-phone-password", "hunter22");
      await vi.advanceTimersByTimeAsync(38_000);
      if (kind === "answer") poll.resolve(request("confirm"));
      else poll.reject(new ApiClientError(404, "NOT_FOUND", "gone"));
      await vi.advanceTimersByTimeAsync(0);
      expect(s.find("add-phone-problem")!.textContent).toBe("The code expired.");
      expect(s.find("add-phone-number")).toBeNull();
    },
  );

  it.each(["answer", "failure"])(
    "ignores an approval %s that arrives after a refusal",
    async (kind) => {
      const s = await numberStep();
      const approval = createDeferred<void>();
      s.source.approve.mockReturnValueOnce(approval.promise);
      await s.type("add-phone-number", "47");
      await s.now("refused");
      if (kind === "answer") approval.resolve();
      else approval.reject(offline());
      await vi.advanceTimersByTimeAsync(0);
      expect(s.find("add-phone-problem")!.textContent).toBe("The sign-in was not approved.");
      expect(s.find("add-phone-password")).not.toBeNull();
    },
  );

  it("says why a number could not be sent", async () => {
    const s = await numberStep();
    s.source.approve.mockRejectedValueOnce(offline());
    await s.type("add-phone-number", "47");
    expect(s.find("add-phone-problem")!.textContent).toBe("offline");
    expect(s.find<HTMLButtonElement>("add-phone-next")!.disabled).toBe(false);
    // It had arrived after all.
    await s.now("done");
    expect(s.find("add-phone-done")).not.toBeNull();
    expect(document.activeElement).toBe(s.find("add-phone-cancel"));
  });
});
