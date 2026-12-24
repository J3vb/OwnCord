import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@lib/api";
import type { DeviceCodeRequest } from "@lib/types";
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
});
