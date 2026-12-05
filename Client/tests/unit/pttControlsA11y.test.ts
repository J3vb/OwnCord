// The Push to talk key button tells assistive tech what it shows: its name
// carries the bound key (WCAG 2.5.3 Label in Name, 4.1.2 Name/Value), and a
// status region speaks each capture prompt, result and cancel.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.fn<() => Promise<number>>();
vi.mock("@lib/voice/ptt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lib/voice/ptt")>()),
  vkName: (vk: number) => `F${vk - 0x6f}`,
}));
vi.mock("../../src/platform/desktop/pushToTalk", () => ({
  pushToTalk: {
    captureKeyPress: () => capture(),
    updateKey: vi.fn(async () => {}),
    supported: async () => true,
  },
}));
vi.mock("../../src/platform/desktop/globalShortcuts", () => ({
  globalShortcuts: {
    status: async () => ({
      backend: "polling",
      portalVersion: 0,
      triggers: { ptt: null, mute: null, deafen: null },
      canConfigure: false,
      triggersUnnamed: false,
      sessionRefused: false,
    }),
    onStatusChange: () => () => {},
  },
}));

import { buildPttControls } from "../../src/features/settings/pttControls";

const F13 = 0x7c;
let ctrl: AbortController;
let host: HTMLElement;

function mount(): { key: HTMLButtonElement; status: HTMLElement; clear: HTMLButtonElement } {
  host = document.createElement("div");
  host.append(...buildPttControls(ctrl.signal));
  document.body.appendChild(host);
  return {
    key: host.querySelector<HTMLButtonElement>('[data-testid="ptt-key"]')!,
    status: host.querySelector<HTMLElement>('[data-testid="ptt-capture-status"]')!,
    clear: host.querySelector<HTMLButtonElement>(".ac-btn")!,
  };
}

beforeEach(() => {
  ctrl = new AbortController();
  localStorage.clear();
});

afterEach(() => {
  ctrl.abort();
  host.remove();
  capture.mockReset();
});

describe("the Push to talk key button's name", () => {
  it("says Not set when no key is bound", () => {
    const { key } = mount();
    expect(key.textContent).toBe("Not set");
    expect(key.getAttribute("aria-label")).toBe("Push to talk: Not set");
  });

  it("carries the bound key", () => {
    localStorage.setItem("owncord:settings:pttVk", String(F13));
    const { key } = mount();
    expect(key.textContent).toBe("F13");
    expect(key.getAttribute("aria-label")).toBe("Push to talk: F13");
  });

  it("follows the capture prompt and the new key", async () => {
    capture.mockResolvedValue(F13);
    const { key } = mount();
    key.click();
    expect(key.getAttribute("aria-label")).toBe("Push to talk: Press a supported key...");
    await vi.waitFor(() => expect(key.getAttribute("aria-label")).toBe("Push to talk: F13"));
  });
});

describe("the capture status", () => {
  it("is a polite status region, hidden on screen", () => {
    const { status } = mount();
    expect(status.getAttribute("role")).toBe("status");
    expect(status.classList.contains("sr-only")).toBe(true);
    expect(status.textContent).toBe("");
  });

  it("speaks the prompt, then the new key", async () => {
    let finish!: (vk: number) => void;
    capture.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { key, status } = mount();
    key.click();
    expect(status.textContent).toBe("Press a supported key...");
    finish(F13);
    await vi.waitFor(() => expect(status.textContent).toBe("Push to talk is now F13."));
  });

  it("says nothing changed when the capture times out", async () => {
    localStorage.setItem("owncord:settings:pttVk", String(F13));
    capture.mockResolvedValue(0);
    const { key, status } = mount();
    key.click();
    await vi.waitFor(() => expect(status.textContent).toBe("Push to talk key not changed."));
    expect(key.getAttribute("aria-label")).toBe("Push to talk: F13");
  });

  it("says the key was cleared", () => {
    localStorage.setItem("owncord:settings:pttVk", String(F13));
    const { key, status, clear } = mount();
    clear.click();
    expect(status.textContent).toBe("Push to talk key cleared.");
    expect(key.getAttribute("aria-label")).toBe("Push to talk: Not set");
  });
});

describe("the capture colour", () => {
  it("draws the prompt in the accent's text colour and clears it after", async () => {
    capture.mockResolvedValue(F13);
    const { key } = mount();
    key.click();
    expect(key.style.color).toBe("var(--accent-text)");
    await vi.waitFor(() => expect(key.style.color).toBe(""));
  });
});
