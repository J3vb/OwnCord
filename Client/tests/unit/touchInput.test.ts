import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTouchInput } from "../../src/lib/ui/touchInput";
import { listSessionResets, runSessionResets } from "../../src/lib/net/sessionRegistry";
import { usePhone } from "../helpers/phoneMedia";

type VV = EventTarget & { height: number; scale: number; pageTop: number; offsetTop: number };

let ctrl: AbortController;
let vv: VV;
let scrollTo: ReturnType<typeof vi.fn>;
let menus: MouseEvent[];

function touch(type: string, target: Element, x = 20, y = 20, isPrimary = true): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerType: "touch",
      isPrimary,
      clientX: x,
      clientY: y,
    }),
  );
}

function el(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

beforeEach(() => {
  vi.useFakeTimers();
  ctrl = new AbortController();
  vv = Object.assign(new EventTarget(), { height: 500, scale: 1, pageTop: 0, offsetTop: 0 });
  Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
  scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  menus = [];
  document.addEventListener("contextmenu", (e) => menus.push(e), { signal: ctrl.signal });
  installTouchInput(ctrl.signal);
});

afterEach(() => {
  ctrl.abort();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty("--app-height");
});

describe("long-press", () => {
  it("dispatches one contextmenu at the finger on the original target after 500 ms", () => {
    const host = el('<div class="message"><span id="t">hi</span></div>');
    const t = host.querySelector("#t")!;
    touch("pointerdown", t, 33, 44);
    vi.advanceTimersByTime(499);
    expect(menus).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(menus).toHaveLength(1);
    expect(menus[0]!.target).toBe(t);
    expect(menus[0]!.clientX).toBe(33);
    expect(menus[0]!.clientY).toBe(44);
    expect(menus[0]!.bubbles).toBe(true);
    expect(menus[0]!.cancelable).toBe(true);
  });

  it("ignores mouse pointers", () => {
    const host = el('<div class="message"></div>');
    host.firstElementChild!.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
    );
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
  });

  it("does not fire on text fields", () => {
    const host = el("<textarea></textarea>");
    touch("pointerdown", host.firstElementChild!);
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
  });

  it("is cancelled by a move over 10 px but not by a smaller one", () => {
    const t = el('<div class="message"></div>').firstElementChild!;
    touch("pointerdown", t, 0, 0);
    touch("pointermove", t, 6, 6);
    vi.advanceTimersByTime(500);
    expect(menus).toHaveLength(1);
    touch("pointerup", t);
    touch("pointerdown", t, 0, 0);
    touch("pointermove", t, 11, 0);
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(1);
  });

  it("is cancelled by pointerup", () => {
    const t = el('<div class="message"></div>').firstElementChild!;
    touch("pointerdown", t);
    vi.advanceTimersByTime(300);
    touch("pointerup", t);
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
  });

  it("is cancelled by pointercancel", () => {
    const t = el('<div class="message"></div>').firstElementChild!;
    touch("pointerdown", t);
    touch("pointercancel", t);
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
  });

  it("is cancelled by a scroll", () => {
    const t = el('<div class="message"></div>').firstElementChild!;
    touch("pointerdown", t);
    t.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
  });
});

describe("native contextmenu dedupe", () => {
  function native(target: Element): MouseEvent {
    const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  }

  it("a native event during the pending timer means no synthetic one", () => {
    const t = el('<div class="message"></div>').firstElementChild!;
    touch("pointerdown", t);
    vi.advanceTimersByTime(400);
    native(t);
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(1);
    expect(menus[0]!.clientX).toBe(0);
  });

  it("a late native event after a synthetic one is cancelled and stopped", () => {
    const t = el('<div class="message"></div>').firstElementChild!;
    const bubbled = vi.fn();
    document.body.addEventListener("contextmenu", bubbled);
    touch("pointerdown", t);
    vi.advanceTimersByTime(500);
    expect(bubbled).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    const late = native(t);
    expect(late.defaultPrevented).toBe(true);
    expect(bubbled).toHaveBeenCalledTimes(1);
    document.body.removeEventListener("contextmenu", bubbled);
  });

  it("a native event well after the synthetic one and the lift passes through", () => {
    const t = el('<div class="message"></div>').firstElementChild!;
    touch("pointerdown", t);
    vi.advanceTimersByTime(500);
    touch("pointerup", t);
    vi.advanceTimersByTime(1000);
    const later = native(t);
    expect(later.defaultPrevented).toBe(false);
  });
});

describe("click after a long-press", () => {
  it("cancels the first click within 600 ms, once", () => {
    const t = el('<button class="row">x</button>').firstElementChild as HTMLElement;
    const onClick = vi.fn();
    t.addEventListener("click", onClick);
    touch("pointerdown", t);
    vi.advanceTimersByTime(500);
    touch("pointerup", t);
    vi.advanceTimersByTime(100);
    const first = new MouseEvent("click", { bubbles: true, cancelable: true });
    t.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
    t.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("lets a click through after the 600 ms window", () => {
    const t = el('<button class="row">x</button>').firstElementChild as HTMLElement;
    const onClick = vi.fn();
    t.addEventListener("click", onClick);
    touch("pointerdown", t);
    vi.advanceTimersByTime(500);
    touch("pointerup", t);
    vi.advanceTimersByTime(601);
    t.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not touch clicks when no long-press fired", () => {
    const t = el('<button class="row">x</button>').firstElementChild as HTMLElement;
    const onClick = vi.fn();
    t.addEventListener("click", onClick);
    touch("pointerdown", t);
    touch("pointerup", t);
    t.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("a tap on a message", () => {
  function tap(target: Element): void {
    touch("pointerdown", target);
    touch("pointerup", target);
  }
  const rows =
    '<div class="message" id="a"><span class="body">a</span><button class="b">b</button></div>' +
    '<div class="message" id="b2"><span class="body">b</span></div><div id="outside">o</div>';

  it("marks nothing and opens no menu: the hold is the only way to the actions", () => {
    const host = el(rows);
    tap(host.querySelector("#a .body")!);
    tap(host.querySelector("#b2 .body")!);
    vi.advanceTimersByTime(600);
    expect(host.querySelectorAll(".msg-touch-active")).toHaveLength(0);
    expect(host.querySelectorAll("[class*='active']")).toHaveLength(0);
    expect(menus).toHaveLength(0);
  });

  it("lets the tap's click through untouched", () => {
    const host = el(rows);
    const onClick = vi.fn();
    const t = host.querySelector("#a .body")!;
    t.addEventListener("click", onClick);
    tap(t);
    (t as HTMLElement).click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("a press under the hold time on a message opens no menu", () => {
    const host = el(rows);
    const t = host.querySelector("#a .body")!;
    touch("pointerdown", t);
    vi.advanceTimersByTime(499);
    touch("pointerup", t);
    vi.advanceTimersByTime(200);
    expect(menus).toHaveLength(0);
  });
});

describe("review fixes", () => {
  it("lets the first tap on a menu item through when the lift sent no click", () => {
    const host = el(
      '<div class="message"><span id="t">hi</span></div><button id="item">x</button>',
    );
    const t = host.querySelector("#t")!;
    const item = host.querySelector("#item")!;
    touch("pointerdown", t);
    vi.advanceTimersByTime(500);
    touch("pointerup", t);
    touch("pointerdown", item);
    touch("pointerup", item);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    item.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it("swallows the lift's compatibility mousedown after a long-press, not a later one", () => {
    const host = el('<div class="message"><span id="t">hi</span></div>');
    const t = host.querySelector("#t")!;
    const seen: string[] = [];
    document.addEventListener("mousedown", () => seen.push("down"), { signal: ctrl.signal });
    touch("pointerdown", t);
    vi.advanceTimersByTime(500);
    touch("pointerup", t);
    t.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(seen).toEqual([]);
    touch("pointerdown", t);
    t.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(seen).toEqual(["down"]);
  });

  it("cancels a pending long-press when a second finger lands", () => {
    const host = el('<div class="message"><span id="t">hi</span></div>');
    const t = host.querySelector("#t")!;
    touch("pointerdown", t);
    touch("pointerdown", t, 80, 80, false);
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
  });

  it("swallows the lift's click when the webview's own menu opened during the hold", () => {
    const host = el('<div class="message" id="a"><span class="body">a</span></div>');
    const t = host.querySelector(".body")!;
    const onClick = vi.fn();
    t.addEventListener("click", onClick);
    touch("pointerdown", t);
    t.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    touch("pointerup", t);
    (t as HTMLElement).click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("leaves #app its own height while pinch-zoomed", () => {
    vv.height = 300;
    vv.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("300px");
    vv.scale = 2;
    vv.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("");
  });
});

describe("keyboard height", () => {
  it("writes --app-height and scrolls to the top on visualViewport resize and scroll", () => {
    vv.height = 312;
    vv.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("312px");
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    vv.height = 400;
    scrollTo.mockClear();
    vv.dispatchEvent(new Event("scroll"));
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("400px");
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  /** A focused text field whose bottom edge sits `bottom` px down the layout viewport. */
  function focusField(bottom: number): HTMLTextAreaElement {
    const field = el("<textarea></textarea>").querySelector("textarea")!;
    field.getBoundingClientRect = () => new DOMRect(0, bottom - 40, 300, 40);
    field.focus();
    return field;
  }

  it("still lines the page up when the focused field fits above the keyboard", () => {
    focusField(300);
    scrollTo.mockClear();
    vv.height = 312;
    vv.offsetTop = 200;
    vv.pageTop = 200;
    vv.dispatchEvent(new Event("scroll"));
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("keeps the WebView's pan to a focused field that would be under the keyboard", () => {
    focusField(600);
    scrollTo.mockClear();
    vv.height = 312;
    vv.offsetTop = 300;
    vv.pageTop = 300;
    vv.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("scroll"));
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("312px");
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("counts the layout viewport's own scroll in where the field sits", () => {
    focusField(250);
    scrollTo.mockClear();
    vv.height = 312;
    vv.pageTop = 100;
    vv.offsetTop = 0;
    vv.dispatchEvent(new Event("resize"));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe("abort", () => {
  it("removes the property, the pending timer and every listener", () => {
    const host = el('<div class="message" id="a"><span class="body">a</span></div>');
    const t = host.querySelector(".body")!;
    vv.dispatchEvent(new Event("resize"));
    touch("pointerdown", t);
    ctrl.abort();
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("");
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
    vv.height = 99;
    vv.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("");
    touch("pointerdown", t);
    vi.advanceTimersByTime(600);
    expect(menus).toHaveLength(0);
  });
});

describe("the typing class", () => {
  const typing = (): boolean => document.body.classList.contains("composer-typing");

  /** The chat's message box, a top-bar search field and a message to tap. */
  function page(): { box: HTMLElement; text: HTMLTextAreaElement; send: HTMLButtonElement } {
    const host = el(
      '<input class="deck-search-field" aria-label="Search">' +
        '<div class="message" id="m">hi</div>' +
        '<div data-testid="message-input"><div class="message-input-box">' +
        '<textarea class="msg-textarea" data-testid="msg-textarea"></textarea>' +
        '<button class="send-btn">Send</button></div></div>',
    );
    return {
      box: host.querySelector<HTMLElement>(".message-input-box")!,
      text: host.querySelector<HTMLTextAreaElement>("textarea")!,
      send: host.querySelector<HTMLButtonElement>(".send-btn")!,
    };
  }

  /** Lets the focusout microtask run. */
  const settle = (): Promise<void> => Promise.resolve();

  it("is set while the chat's message box has focus on a phone", () => {
    usePhone();
    page().text.focus();
    expect(typing()).toBe(true);
  });

  it("is not set off a phone", () => {
    usePhone(false);
    page().text.focus();
    expect(typing()).toBe(false);
  });

  it("stays when focus moves to Send in the box", async () => {
    usePhone();
    const { text, send } = page();
    text.focus();
    send.focus();
    await settle();
    expect(typing()).toBe(true);
  });

  /** The status bar with Mute, and a call widget shown or not. */
  function bar(inCall: boolean): HTMLButtonElement {
    const host = el(
      '<div class="deck-status-bar"><button data-testid="ub-mute">Mute</button>' +
        `<div class="voice-widget${inCall ? " visible" : ""}"></div></div>`,
    );
    return host.querySelector<HTMLButtonElement>("button")!;
  }

  const press = (target: Element): MouseEvent => {
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

  it("in a call, a press on a status-bar button keeps focus in the box", () => {
    usePhone();
    const { text } = page();
    const mute = bar(true);
    text.focus();
    expect(press(mute).defaultPrevented).toBe(true);
    expect(typing()).toBe(true);
  });

  it("out of a call, or not typing, a press on the status bar moves focus as usual", async () => {
    usePhone();
    const { text } = page();
    const mute = bar(false);
    text.focus();
    expect(press(mute).defaultPrevented).toBe(false);
    text.blur();
    await settle();
    const inCall = bar(true);
    expect(press(inCall).defaultPrevented).toBe(false);
  });

  it("is not started by a button in the box: only the text field starts it", () => {
    usePhone();
    page().send.focus();
    expect(typing()).toBe(false);
  });

  it("is not set by the top-bar search field", () => {
    usePhone();
    page();
    document.querySelector<HTMLInputElement>(".deck-search-field")!.focus();
    expect(typing()).toBe(false);
  });

  it("clears when a tap on the chat takes focus out of the box", async () => {
    usePhone();
    const { text } = page();
    text.focus();
    touch("pointerdown", document.getElementById("m")!);
    text.blur();
    await settle();
    expect(typing()).toBe(false);
  });

  /** The keyboard opening or closing: the visual viewport shrinks or grows back. */
  const keyboardTo = (height: number): void => {
    vv.height = height;
    vv.dispatchEvent(new Event("resize"));
  };

  it("clears, and lets go of the box, when Back closes the keyboard and leaves focus in it", async () => {
    usePhone();
    const { text } = page();
    text.focus();
    keyboardTo(260);
    expect(typing()).toBe(true);
    keyboardTo(500);
    await settle();
    expect(document.activeElement).not.toBe(text);
    expect(typing()).toBe(false);
  });

  it("keeps the box while the keyboard only changes height", async () => {
    usePhone();
    const { text } = page();
    text.focus();
    keyboardTo(260);
    keyboardTo(300);
    await settle();
    expect(document.activeElement).toBe(text);
    expect(typing()).toBe(true);
  });

  it("keeps the box when the screen grows with no keyboard having been open", async () => {
    usePhone();
    const { text } = page();
    text.focus();
    keyboardTo(560);
    await settle();
    expect(document.activeElement).toBe(text);
    expect(typing()).toBe(true);
  });

  it("measures a phone turned on its side afresh instead of reading a keyboard closing", async () => {
    usePhone();
    const { text } = page();
    text.focus();
    keyboardTo(260);
    const width = window.innerWidth;
    try {
      Object.defineProperty(window, "innerWidth", { value: width + 300, configurable: true });
      keyboardTo(400);
      await settle();
      expect(document.activeElement).toBe(text);
      expect(typing()).toBe(true);
    } finally {
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    }
  });

  it("keeps the box when the keyboard closing also leaves the phone layout (a tablet)", async () => {
    usePhone();
    const { text } = page();
    text.focus();
    keyboardTo(260);
    usePhone(false);
    keyboardTo(500);
    await settle();
    expect(document.activeElement).toBe(text);
  });

  it("does not read a window shrunk before the box had focus as its keyboard", async () => {
    usePhone();
    const { text } = page();
    keyboardTo(260);
    text.focus();
    keyboardTo(500);
    await settle();
    expect(document.activeElement).toBe(text);
    expect(typing()).toBe(true);
  });

  it("leaves another focused field alone when the keyboard closes", async () => {
    usePhone();
    page();
    const search = document.querySelector<HTMLInputElement>(".deck-search-field")!;
    search.focus();
    keyboardTo(260);
    keyboardTo(500);
    await settle();
    expect(document.activeElement).toBe(search);
  });

  it("clears at the next press when the focused box was removed without a focusout", () => {
    usePhone();
    const { box, text } = page();
    text.focus();
    expect(typing()).toBe(true);
    // WebKit sends no focusout for a removed element; stop jsdom's here.
    document.addEventListener("focusout", (e) => e.stopImmediatePropagation(), {
      capture: true,
      once: true,
    });
    box.remove();
    expect(typing()).toBe(true);
    touch("pointerdown", document.getElementById("m")!);
    expect(typing()).toBe(false);
  });

  it("clears when the window leaves the phone layout", () => {
    usePhone();
    const own = new AbortController();
    installTouchInput(own.signal);
    try {
      page().text.focus();
      expect(typing()).toBe(true);
      usePhone(false);
      window.dispatchEvent(new Event("resize"));
      expect(typing()).toBe(false);
    } finally {
      own.abort();
    }
  });

  it("is cleared, and its session reset removed, when the install's signal aborts", () => {
    usePhone();
    page().text.focus();
    expect(typing()).toBe(true);
    expect(listSessionResets()).toContain("touchInput:typing");
    ctrl.abort();
    expect(typing()).toBe(false);
    expect(listSessionResets()).not.toContain("touchInput:typing");
  });

  it("is cleared by a session reset", () => {
    usePhone();
    page().text.focus();
    expect(typing()).toBe(true);
    runSessionResets("user");
    expect(typing()).toBe(false);
  });
});
