import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrameInfo } from "../../../src/platform/contracts/windowFrame";
import { authStore } from "../../../src/stores/auth.store";
import { resetAuthState } from "../../helpers/storeSeeds";
import {
  attachTitleBar,
  installTitleBar,
  removeTitleBarForTest,
} from "../../../src/features/window-frame/titleBar";

const info = vi.fn<() => Promise<FrameInfo>>();

vi.mock("../../../src/platform/desktop", () => ({
  desktop: {
    windowFrame: {
      info: () => info(),
      minimize: vi.fn(async () => undefined),
      toggleMaximize: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      state: vi.fn(async () => ({ maximized: false, fullscreen: false })),
      watch: vi.fn(),
      setSnapTarget: vi.fn(async () => undefined),
      onSnapPointer: vi.fn(),
    },
  },
}));

const HOST = "chat.example:8443";
const ICON = { hash: "0123456789abcdef", dataUrl: "data:image/png;base64,AAAA" };

function asDesktop(os: "Windows NT 10.0" | "X11; Linux x86_64" | "Linux; Android 14"): void {
  (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"] = {};
  Object.defineProperty(navigator, "userAgent", {
    value: `Mozilla/5.0 (${os})`,
    configurable: true,
  });
}

function deckBar(): HTMLDivElement {
  const bar = document.createElement("div");
  bar.className = "deck-top-bar";
  const name = document.createElement("div");
  name.className = "deck-top-name";
  name.appendChild(document.createElement("span"));
  bar.appendChild(name);
  document.body.appendChild(bar);
  return bar;
}

const detachers: Array<() => void> = [];
const keep = (detach: () => void): (() => void) => {
  detachers.push(detach);
  return detach;
};

describe("the app's own title bar", () => {
  const ua = navigator.userAgent;

  beforeEach(() => {
    resetAuthState();
    info.mockResolvedValue({ frameless: true, tiling: false });
    document.body.replaceChildren(Object.assign(document.createElement("div"), { id: "app" }));
    localStorage.clear();
  });

  afterEach(() => {
    detachers.splice(0).forEach((d) => d());
    removeTitleBarForTest();
    Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });
    delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
    document.documentElement.className = "";
    document.body.replaceChildren();
  });

  const bar = (): HTMLElement | null => document.querySelector("[data-testid='title-bar']");

  it("is drawn above #app on Windows when the host says the window is frameless", async () => {
    asDesktop("Windows NT 10.0");
    await installTitleBar();
    expect(document.body.firstElementChild).toBe(bar());
    expect(bar()?.getAttribute("data-tauri-drag-region")).toBe("deep");
    expect(bar()?.querySelector(".oc-app-icon")).not.toBeNull();
    expect(bar()?.querySelector("[data-testid='window-controls']")?.children).toHaveLength(3);
    expect(document.documentElement.classList.contains("window-frameless")).toBe(true);
    // A second call draws nothing more.
    await installTitleBar();
    expect(document.querySelectorAll("[data-testid='title-bar']")).toHaveLength(1);
  });

  it("is not drawn when the host keeps the system frame, nor on Android or the web", async () => {
    info.mockResolvedValue({ frameless: false, tiling: false });
    asDesktop("X11; Linux x86_64");
    await installTitleBar();
    expect(bar()).toBeNull();
    info.mockResolvedValue({ frameless: true, tiling: false });
    asDesktop("Linux; Android 14");
    await installTitleBar();
    expect(bar()).toBeNull();
    delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
    await installTitleBar();
    expect(bar()).toBeNull();
    expect(info).toHaveBeenCalledOnce();
    expect(document.documentElement.classList.contains("window-frameless")).toBe(false);
  });

  it("keeps only Close on a tiling window manager", async () => {
    info.mockResolvedValue({ frameless: true, tiling: true });
    asDesktop("X11; Linux x86_64");
    await installTitleBar();
    const ids = Array.from(bar()!.querySelectorAll("button")).map((b) => b.dataset["testid"]);
    expect(ids).toEqual(["window-close"]);
    expect(document.documentElement.classList.contains("window-tiling")).toBe(true);
  });

  it("shows the server's icon and name once signed in, and the app again after", async () => {
    asDesktop("Windows NT 10.0");
    localStorage.setItem("owncord:server-icons", JSON.stringify([{ host: HOST, ...ICON }]));
    authStore.setState((s) => ({ ...s, serverName: "Harbour" }));
    await installTitleBar();
    const detach = keep(attachTitleBar({ serverHost: HOST }));
    expect(bar()?.querySelector<HTMLImageElement>(".title-bar-server-icon")?.src).toBe(
      ICON.dataUrl,
    );
    expect(bar()?.querySelector("[data-testid='title-bar-title']")?.textContent).toBe("Harbour");
    detach();
    expect(bar()?.querySelector(".title-bar-server-icon")).toBeNull();
    expect(bar()?.querySelector(".oc-app-icon")).not.toBeNull();
    expect(bar()?.querySelector("[data-testid='title-bar-title']")?.textContent).toBe("OwnCord");
  });

  it("falls back to the app icon for a server with no icon", async () => {
    asDesktop("Windows NT 10.0");
    await installTitleBar();
    keep(attachTitleBar({ serverHost: HOST }));
    expect(bar()?.querySelector(".oc-app-icon")).not.toBeNull();
  });

  it("under Command Deck merges into the top bar and puts everything back when it goes", async () => {
    asDesktop("Windows NT 10.0");
    await installTitleBar();
    const top = deckBar();
    const detach = keep(attachTitleBar({ serverHost: HOST, bar: top }));
    const name = top.querySelector(".deck-top-name")!;
    expect(name.firstElementChild?.className).toBe("title-bar-icon");
    expect(top.lastElementChild?.getAttribute("data-testid")).toBe("window-controls");
    expect(top.getAttribute("data-tauri-drag-region")).toBe("deep");
    expect(top.classList.contains("has-window-controls")).toBe(true);
    expect(document.documentElement.classList.contains("title-bar-merged")).toBe(true);
    detach();
    expect(top.querySelector(".title-bar-icon, [data-testid='window-controls']")).toBeNull();
    expect(top.hasAttribute("data-tauri-drag-region")).toBe(false);
    expect(document.documentElement.classList.contains("title-bar-merged")).toBe(false);
    const kids = Array.from(bar()!.children).map(
      (c) => c.className || c.getAttribute("data-testid"),
    );
    expect(kids).toEqual(["title-bar-icon", "title-bar-title", "window-controls"]);
  });

  it("an attach that comes before the host answers waits for the bar", async () => {
    asDesktop("Windows NT 10.0");
    let answer: (value: FrameInfo) => void = () => undefined;
    info.mockReturnValue(new Promise<FrameInfo>((resolve) => (answer = resolve)));
    const installing = installTitleBar();
    const top = deckBar();
    keep(attachTitleBar({ serverHost: HOST, bar: top }));
    expect(top.children).toHaveLength(1);
    answer({ frameless: true, tiling: false });
    await installing;
    expect(top.lastElementChild?.getAttribute("data-testid")).toBe("window-controls");
    expect(document.documentElement.classList.contains("title-bar-merged")).toBe(true);
  });

  it("an attach torn down before the bar is drawn is not applied", async () => {
    asDesktop("Windows NT 10.0");
    let answer: (value: FrameInfo) => void = () => undefined;
    info.mockReturnValue(new Promise<FrameInfo>((resolve) => (answer = resolve)));
    const installing = installTitleBar();
    const top = deckBar();
    attachTitleBar({ serverHost: HOST, bar: top })();
    answer({ frameless: true, tiling: false });
    await installing;
    expect(top.children).toHaveLength(1);
    expect(document.documentElement.classList.contains("title-bar-merged")).toBe(false);
    expect(bar()?.querySelector("[data-testid='window-controls']")).not.toBeNull();
  });

  it("attaching where no bar is ever drawn does nothing", async () => {
    const top = deckBar();
    attachTitleBar({ serverHost: HOST, bar: top })();
    expect(top.children).toHaveLength(1);
  });
});
