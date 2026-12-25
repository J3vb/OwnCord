import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@lib/api";
import type { DeviceCodeRequest } from "@lib/types";
import { createDeferred } from "../../../tests/helpers/deferred";
import { clickOn, pressEnter } from "../../../tests/helpers/keyEvents";
import { openApproveComputer, type ApproveComputerSource } from "./approveComputerDialog";

const scanner = vi.hoisted(() => ({
  read: (_text: string): string | (() => void) => "",
  opened: 0,
}));
vi.mock("./scanDialog", () => ({
  openScanDialog: (options: { onText: typeof scanner.read }) => {
    scanner.read = options.onText;
    scanner.opened += 1;
  },
}));

const CODE = "c".repeat(43);
const gone = new ApiClientError(404, "NOT_FOUND", "gone");
const request = (over: Partial<DeviceCodeRequest> = {}): DeviceCodeRequest => ({
  id: "r1",
  status: "confirm",
  device: "tauri-plugin-http/2.6.0",
  ip: "203.0.113.5",
  same_address: true,
  expires_in: 180,
  ...over,
});
let owner = new AbortController();

const find = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="approve-computer${id}"]`);

function setup(joined: DeviceCodeRequest | Error = request()) {
  let now = request();
  const source = {
    supported: async () => true,
    account: () => ({ host: "chat.example.com", username: "anna" }),
    scan: vi.fn<ApproveComputerSource["scan"]>(async () => {
      if (joined instanceof Error) throw joined;
      return joined;
    }),
    get: vi.fn<ApproveComputerSource["get"]>(async () => now),
    approve: vi.fn<ApproveComputerSource["approve"]>(async () => {}),
    cancel: vi.fn<ApproveComputerSource["cancel"]>(async () => {}),
  };
  const onAdded = vi.fn();
  openApproveComputer({ source, signal: owner.signal, onAdded });
  return {
    source,
    onAdded,
    find,
    text: () => find("")?.textContent,
    async scan(host = "chat.example.com") {
      const answer = scanner.read(`owncord-signin:ok?v=1&h=${host}&c=${CODE}`);
      (answer as () => void)();
      await vi.advanceTimersByTimeAsync(0);
    },
    async type(number: string) {
      find<HTMLInputElement>("-number")!.value = number;
      find("-go")!.click();
      await vi.advanceTimersByTimeAsync(0);
    },
    async become(status: DeviceCodeRequest["status"]) {
      now = request({ status });
      await vi.advanceTimersByTimeAsync(2000);
    },
  };
}

const problem = () => find("-problem")!.textContent;
const field = () => find<HTMLInputElement>("-number")!;
const refusal = new ApiClientError(403, "INVALID_INPUT", "no more");

beforeEach(() => {
  vi.useFakeTimers();
  scanner.opened = 0;
  owner = new AbortController();
});
afterEach(() => {
  owner.abort();
  vi.useRealTimers();
});

describe("signing a computer in from the phone", () => {
  it("takes only a code from a sign-in screen", () => {
    setup();
    expect(scanner.read("hello")).toBe("That is not an OwnCord sign-in code.");
    expect(scanner.read(`owncord-signin:add?v=1&h=a.example&c=${CODE}`)).toContain(
      "signs a phone in",
    );
  });

  it("names the computer, takes its number and says when it is signed in", async () => {
    const s = setup();
    await s.scan();
    expect(s.source.scan).toHaveBeenCalledExactlyOnceWith(CODE);
    expect(s.text()).toContain("OwnCord desktop");
    expect(s.text()).toContain("203.0.113.5");
    expect(s.text()).toContain("Signs in as anna on chat.example.com");
    expect(s.text()).toContain("Did someone send you this code?");

    await s.type("4");
    expect(s.source.approve).not.toHaveBeenCalled();
    await s.type("47");
    expect(s.source.approve).toHaveBeenCalledExactlyOnceWith("r1", "47");
    expect(s.onAdded).not.toHaveBeenCalled();
    await s.become("done");
    expect(s.find("-done")).not.toBeNull();
    expect(s.onAdded).toHaveBeenCalledOnce();
    s.find("-cancel")!.click();
    expect(s.source.cancel).not.toHaveBeenCalled();
  });

  it("warns harder about a computer on another network", async () => {
    const s = setup(request({ same_address: false }));
    await s.scan();
    expect(s.find("-warning")?.textContent).toContain("on another network");
  });

  it("ends the sign-in when it is cancelled, also while the server still answers", async () => {
    const s = setup();
    await s.scan();
    s.find("-cancel")!.click();
    expect(s.source.cancel).toHaveBeenCalledExactlyOnceWith("r1");

    const late = setup();
    let answer!: (r: DeviceCodeRequest) => void;
    late.source.scan.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await late.scan();
    late.find("-cancel")!.click();
    answer(request());
    await vi.advanceTimersByTimeAsync(0);
    expect(late.source.cancel).toHaveBeenCalledExactlyOnceWith("r1");
    expect(late.find("")).toBeNull();
  });

  it("tells a used code from one for another server, and scans again", async () => {
    const used = setup(gone);
    await used.scan("Chat.example.com");
    expect(used.find("-problem")?.textContent).toContain("expired or was already used");
    used.find("-go")!.click();
    expect(used.find("")).toBeNull();
    expect(scanner.opened).toBe(2);

    const other = setup(gone);
    await other.scan("other.example.com");
    expect(other.find("-problem")?.textContent).toContain("signing in to other.example.com");
  });

  it("ends on a wrong number, and keeps the number after a dropped connection", async () => {
    const s = setup();
    await s.scan();
    s.source.approve.mockRejectedValueOnce(new Error("offline"));
    await s.type("47");
    expect(s.find("-problem")?.textContent).toBe("offline");
    expect(s.find<HTMLInputElement>("-number")?.value).toBe("47");
    s.source.approve.mockRejectedValueOnce(new ApiClientError(400, "BAD_REQUEST", "wrong number"));
    await s.type("48");
    expect(s.find("-number")).toBeNull();
    expect(s.find("-go")?.textContent).toBe("Scan again");
    s.find("-cancel")!.click();
    expect(s.source.cancel).not.toHaveBeenCalled();
  });

  it("asks for a newer app for a code it is too old for", () => {
    setup();
    expect(scanner.read("owncord-signin:ok?v=2")).toContain("needs a newer version");
  });

  it("labels the screen and its field, and moves focus with each step", async () => {
    const s = setup();
    const join = createDeferred<DeviceCodeRequest>();
    s.source.scan.mockReturnValueOnce(join.promise);
    await s.scan();
    const dialog = document.querySelector('[role="dialog"]')!;
    const title = document.getElementById(dialog.getAttribute("aria-labelledby")!)!;
    expect(title.textContent).toBe("Sign in on a computer");
    expect(s.find("-checking")!.textContent).toBe("Checking the code…");
    expect(s.find("-checking")!.getAttribute("role")).toBe("status");
    expect(s.find("-go")!.hidden).toBe(true);
    expect(s.find("-cancel")!.textContent).toBe("Cancel");
    join.resolve(request());
    await vi.advanceTimersByTimeAsync(0);

    expect(s.find("-problem")!.getAttribute("role")).toBe("alert");
    expect(s.find("-problem")!.id).not.toBe("");
    expect(problem()).toBe("");
    expect(field().type).toBe("text");
    expect(field().getAttribute("inputmode")).toBe("numeric");
    expect(field().getAttribute("autocomplete")).toBe("off");
    expect(field().getAttribute("maxlength")).toBe("2");
    expect(field().getAttribute("aria-describedby")).toBe(s.find("-problem")!.id);
    expect(field().labels![0]!.textContent).toBe("Type the number on that computer's screen");
    expect(document.activeElement).toBe(field());
    expect([...document.querySelectorAll("[data-sensitive]")].map((el) => el.textContent)).toEqual([
      "203.0.113.5",
      "chat.example.com",
    ]);
    expect(s.text()).toContain("Address 203.0.113.5");
    expect(s.find("-go")!.hidden).toBe(false);
    expect(s.find("-go")!.textContent).toBe("Sign in that computer");
    expect(s.find("-cancel")!.textContent).toBe("Cancel");

    await s.type("47");
    expect(s.find("-finishing")!.textContent).toBe("Waiting for that computer…");
    expect(s.find("-go")!.hidden).toBe(true);
    expect(s.find("-cancel")!.textContent).toBe("Close");
    expect(document.activeElement).toBe(s.find("-cancel"));
    await s.become("confirm");
    expect(s.find("-finishing")).not.toBeNull();
    await s.become("done");
    expect(s.find("-done")!.textContent).toBe("That computer is signed in.");
    expect(s.find("-cancel")!.textContent).toBe("Close");
    expect(document.activeElement).toBe(s.find("-cancel"));
  });

  it("stays open on a click beside it", async () => {
    const s = setup();
    await s.scan();
    clickOn(s.find("")!);
    expect(s.find("")).not.toBeNull();
  });

  it("submits with Enter, once, and not while an input method is composing", async () => {
    const s = setup();
    await s.scan();
    s.source.approve.mockReturnValue(new Promise(() => {}));
    field().value = " 47 ";
    pressEnter(field(), { isComposing: true });
    pressEnter(field(), { key: "a" });
    expect(s.source.approve).not.toHaveBeenCalled();
    expect(pressEnter(field()).defaultPrevented).toBe(true);
    pressEnter(field());
    expect(s.source.approve).toHaveBeenCalledExactlyOnceWith("r1", "47");
    expect(s.find<HTMLButtonElement>("-go")!.disabled).toBe(true);
  });

  it.each(["", "4", "a47", "47a"])("asks for two digits instead of sending %j", async (value) => {
    const s = setup();
    await s.scan();
    s.find("-cancel")!.focus();
    await s.type(value);
    expect(s.source.approve).not.toHaveBeenCalled();
    expect(problem()).toBe("Type the two digits that computer shows.");
    expect(document.activeElement).toBe(field());
    await s.type("47");
    expect(problem()).toBe("");
  });

  it.each([
    [new Error("offline"), "offline"],
    [refusal, "No more"],
  ])("says why the code could not be checked: %s", async (error, message) => {
    const s = setup(error);
    await s.scan();
    expect(problem()).toBe(message);
    expect(document.activeElement).toBe(s.find("-go"));
    expect(s.find("-cancel")!.textContent).toBe("Close");
  });

  it("closes when checking the code is cancelled", async () => {
    const s = setup();
    s.source.scan.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    await s.scan();
    expect(s.find("")).toBeNull();
  });

  it("asks again after a dropped poll", async () => {
    const s = setup();
    await s.scan();
    s.source.get.mockRejectedValueOnce(new Error("offline"));
    await s.become("confirm");
    await s.become("done");
    expect(s.find("-done")).not.toBeNull();
  });

  it.each([
    ["gone", gone, "That took too long, or it was cancelled."],
    ["refused", refusal, "No more"],
  ])("offers the camera again when a poll finds the sign-in %s", async (_, error, message) => {
    const s = setup();
    await s.scan();
    s.source.get.mockRejectedValueOnce(error);
    await s.become("confirm");
    expect(problem()).toBe(message);
    expect(s.find("-go")!.textContent).toBe("Scan again");
    s.find("-cancel")!.click();
    expect(s.source.cancel).not.toHaveBeenCalled();
  });

  it("says so when the sign-in is refused, and closes when a poll is cancelled", async () => {
    const s = setup();
    await s.scan();
    await s.become("refused");
    expect(problem()).toBe("The sign-in was not approved.");
    owner.abort();
    owner = new AbortController();

    const cancelled = setup();
    await cancelled.scan();
    cancelled.source.get.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    await cancelled.become("confirm");
    expect(cancelled.find("")).toBeNull();
  });

  it.each(["answer", "failure"])(
    "ignores a poll %s that arrives after the number was sent",
    async (kind) => {
      const s = setup();
      await s.scan();
      const poll = createDeferred<DeviceCodeRequest>();
      s.source.get.mockReturnValueOnce(poll.promise);
      await s.become("confirm");
      await s.type("47");
      if (kind === "answer") poll.resolve(request({ status: "refused" }));
      else poll.reject(gone);
      await vi.advanceTimersByTimeAsync(0);
      expect(problem()).toBe("");
      expect(s.find("-finishing")).not.toBeNull();
    },
  );

  it.each(["answer", "failure"])(
    "ignores an approval %s that arrives after a refusal",
    async (kind) => {
      const s = setup();
      await s.scan();
      const approval = createDeferred<void>();
      s.source.approve.mockReturnValueOnce(approval.promise);
      await s.type("47");
      await s.become("refused");
      if (kind === "answer") approval.resolve();
      else approval.reject(new Error("offline"));
      await vi.advanceTimersByTimeAsync(0);
      expect(problem()).toBe("The sign-in was not approved.");
      expect(s.find("-finishing")).toBeNull();
    },
  );
});
