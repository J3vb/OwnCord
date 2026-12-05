import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  createUserProfilePopup,
  type ProfileRolesState,
} from "../../src/features/profiles/userProfilePopup";
import {
  type ProfileRolesControl,
  type UserProfileData,
} from "../../src/features/profiles/userProfileTypes";
import { createNoteBinding, type NotesApi } from "../../src/features/profiles/userNotes";
import { useMountContainer } from "../helpers/mountContainer";
import { pickAvatarColor } from "../../src/features/profiles/avatar";

function makeUser(overrides?: Partial<UserProfileData>): UserProfileData {
  return {
    id: 42,
    username: "testuser",
    avatar: null,
    role: "member",
    status: "online",
    about: "Hello there!",
    joinDate: "2024-01-15",
    isDeleted: false,
    ...overrides,
  };
}

describe("UserProfilePopup", () => {
  let container: HTMLDivElement;
  useMountContainer((mounted) => {
    container = mounted;
  });

  it("paints a banner colour on the strip and leaves the gradient without one", () => {
    const first = createUserProfilePopup({
      user: makeUser({ banner: null, banner_color: "#336699" }),
      anchorX: 1,
      anchorY: 1,
    });
    first.mount(container);
    const strip = container.querySelector<HTMLElement>(".upp-banner")!;
    expect(strip.style.background).toContain("rgb(51, 102, 153)");
    first.destroy?.();

    const second = createUserProfilePopup({ user: makeUser(), anchorX: 1, anchorY: 1 });
    second.mount(container);
    expect(container.querySelector<HTMLElement>(".upp-banner")!.style.background).toBe("");
    second.destroy?.();
  });

  it("click trigger opens popup with correct content", () => {
    const user = makeUser({ username: "alice", role: "admin" });
    const popup = createUserProfilePopup({
      user,
      anchorX: 200,
      anchorY: 300,
    });
    popup.mount(container);

    const popupEl = container.querySelector('[data-testid="user-profile-popup"]');
    expect(popupEl).not.toBeNull();

    // Check username displayed
    const nameEl = container.querySelector(".upp-username");
    expect(nameEl?.textContent).toBe("alice");

    // Check role badge
    const roleBadge = container.querySelector(".upp-role-badge");
    expect(roleBadge?.textContent).toContain("Admin");

    // Check about section
    const about = container.querySelector(".upp-about-text");
    expect(about?.textContent).toBe("Hello there!");

    // Check dialog role
    expect(popupEl?.getAttribute("role")).toBe("dialog");
    expect(popupEl?.getAttribute("aria-label")).toBe("User profile");

    popup.destroy?.();
  });

  it("displays content correctly including status and join date", () => {
    const user = makeUser({
      username: "bob",
      status: "dnd",
      joinDate: "2023-06-01",
    });
    const popup = createUserProfilePopup({
      user,
      anchorX: 100,
      anchorY: 100,
      onMessage: () => {},
      onCall: () => {},
    });
    popup.mount(container);

    // Status label should show "Do Not Disturb"
    const statusLine = container.querySelector(".upp-status-line");
    expect(statusLine?.textContent).toContain("Do Not Disturb");

    // Join date
    const joinText = container.querySelector(".upp-join-text");
    expect(joinText?.textContent).toBe("2023-06-01");

    // Avatar initial for "bob" should be "B"
    const avatar = container.querySelector(".upp-avatar span");
    expect(avatar?.textContent).toBe("B");
    // On the same colour as everywhere else in the app.
    const probe = document.createElement("div");
    probe.style.background = pickAvatarColor("bob");
    expect(container.querySelector<HTMLElement>(".upp-avatar")!.style.background).toBe(
      probe.style.background,
    );

    // Message and Call buttons render when handlers are wired
    const msgBtn = container.querySelector('[data-testid="upp-message-btn"]');
    expect(msgBtn).not.toBeNull();
    const callBtn = container.querySelector('[data-testid="upp-call-btn"]');
    expect(callBtn).not.toBeNull();

    popup.destroy?.();
  });

  it("colors the status dot with design tokens, never a literal hex", () => {
    const cases: Array<[UserProfileData["status"], string]> = [
      ["online", "var(--green)"],
      ["idle", "var(--yellow)"],
      ["dnd", "var(--red)"],
      ["invisible", "var(--text-micro)"],
      ["offline", "var(--text-micro)"],
    ];
    for (const [status, token] of cases) {
      const popup = createUserProfilePopup({
        user: makeUser({ status }),
        anchorX: 100,
        anchorY: 100,
      });
      popup.mount(container);

      const dot = container.querySelector<HTMLElement>(".upp-status-dot");
      expect(dot?.style.background, status).toBe(token);
      const inline = container.querySelector<HTMLElement>(".upp-status-dot-inline");
      expect(inline?.style.background, status).toBe(token);

      popup.destroy?.();
      container.replaceChildren();
    }
  });

  it("omits action buttons that have no handler", () => {
    const popup = createUserProfilePopup({
      user: makeUser(),
      anchorX: 100,
      anchorY: 100,
    });
    popup.mount(container);

    expect(container.querySelector('[data-testid="upp-message-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="upp-call-btn"]')).toBeNull();

    popup.destroy?.();
  });

  it("ranks the actions like the phone sheet: Message, then Call, then Report and Block quiet", () => {
    const popup = createUserProfilePopup({
      user: makeUser({ id: 9 }),
      anchorX: 100,
      anchorY: 100,
      onMessage: vi.fn(),
      onCall: vi.fn(),
      onReport: vi.fn(),
      onToggleBlock: vi.fn(),
    });
    popup.mount(container);
    const cls = (id: string): string[] =>
      Array.from(container.querySelector(`[data-testid="${id}"]`)!.classList);
    expect(cls("upp-message-btn")).toEqual(["upp-action-btn"]);
    expect(cls("upp-call-btn")).toContain("upp-action-btn--secondary");
    expect(cls("upp-report-btn")).toContain("upp-action-btn--quiet");
    expect(cls("upp-block-btn")).toEqual(
      expect.arrayContaining(["upp-action-btn--quiet", "upp-action-btn--danger"]),
    );

    // Two rows: Message and Call, then the quiet row under them.
    const rows = Array.from(container.querySelectorAll(".upp-actions"));
    expect(
      rows.map((r) => Array.from(r.children).map((b) => b.getAttribute("data-testid"))),
    ).toEqual([
      ["upp-message-btn", "upp-call-btn"],
      ["upp-report-btn", "upp-block-btn"],
    ]);
    expect(rows[1]!.classList.contains("upp-actions--quiet")).toBe(true);
    popup.destroy?.();
  });

  it("Report closes the popup, returns focus, then reports the user", () => {
    const opener = document.createElement("button");
    container.appendChild(opener);
    opener.focus();
    const onReport = vi.fn(() => {
      // The report dialog opens from where the popup put focus back.
      expect(document.activeElement).toBe(opener);
      expect(container.querySelector(".upp-popup")).toBeNull();
    });
    const popup = createUserProfilePopup({
      user: makeUser({ id: 9 }),
      anchorX: 100,
      anchorY: 100,
      onReport,
    });
    popup.mount(container);
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="upp-report-btn"]');
    expect(btn?.textContent?.trim()).toBe("Report");
    expect(btn?.getAttribute("aria-haspopup")).toBe("dialog");
    btn?.click();
    expect(onReport).toHaveBeenCalledWith(9);
  });

  it("outside click closes the popup", () => {
    const user = makeUser();
    const popup = createUserProfilePopup({
      user,
      anchorX: 200,
      anchorY: 200,
    });
    popup.mount(container);

    expect(popup.isOpen()).toBe(true);

    // Simulate a mousedown on the overlay (outside the popup)
    const overlay = container.querySelector('[data-testid="user-profile-overlay"]') as HTMLElement;
    expect(overlay).not.toBeNull();

    const event = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      clientX: 1,
      clientY: 1,
    });
    overlay.dispatchEvent(event);

    expect(popup.isOpen()).toBe(false);
    expect(container.querySelector('[data-testid="user-profile-popup"]')).toBeNull();
  });

  it("handles deleted users with [deleted] name and gray avatar", () => {
    const user = makeUser({
      username: "removed",
      isDeleted: true,
    });
    const popup = createUserProfilePopup({
      user,
      anchorX: 100,
      anchorY: 100,
    });
    popup.mount(container);

    const nameEl = container.querySelector(".upp-username");
    expect(nameEl?.textContent).toBe("[deleted]");

    // Avatar should have gray background
    const avatar = container.querySelector(".upp-avatar") as HTMLElement;
    expect(avatar.style.background).toBe("rgb(78, 80, 88)"); // #4e5058

    popup.destroy?.();
  });

  it("traps Tab inside the dialog even when the popup container itself still holds focus", () => {
    // popup.focus() (mount) leaves document.activeElement === the popup
    // container, not one of its buttons — Shift+Tab from there must still be
    // caught, not fall through to the page behind the overlay.
    const popup = createUserProfilePopup({
      user: makeUser(),
      anchorX: 200,
      anchorY: 200,
      onMessage: () => {},
      onCall: () => {},
    });
    popup.mount(container);

    const popupEl = container.querySelector('[data-testid="user-profile-popup"]') as HTMLElement;
    expect(document.activeElement).toBe(popupEl);

    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    const prevented = !popupEl.dispatchEvent(event);
    expect(prevented).toBe(true);

    const callBtn = container.querySelector('[data-testid="upp-call-btn"]') as HTMLElement;
    expect(document.activeElement).toBe(callBtn);

    popup.destroy?.();
  });

  it("traps Tab even when the popup has no focusable control (own-row popup)", () => {
    // MemberList omits both handlers for the actor's own row, so focusable
    // is empty — Tab must still be swallowed instead of escaping to the page.
    const popup = createUserProfilePopup({
      user: makeUser(),
      anchorX: 200,
      anchorY: 200,
    });
    popup.mount(container);

    const popupEl = container.querySelector('[data-testid="user-profile-popup"]') as HTMLElement;
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    const prevented = !popupEl.dispatchEvent(event);
    expect(prevented).toBe(true);

    popup.destroy?.();
  });

  it("Escape key closes the popup", () => {
    const user = makeUser();
    const popup = createUserProfilePopup({
      user,
      anchorX: 200,
      anchorY: 200,
    });
    popup.mount(container);

    expect(popup.isOpen()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(popup.isOpen()).toBe(false);
  });
});

describe("UserProfilePopup positioning", () => {
  let container: HTMLDivElement;
  let originalInnerWidth: number;
  let originalInnerHeight: number;
  let offsetHeightDescriptor: PropertyDescriptor | undefined;

  useMountContainer(
    (c) => {
      container = c;
    },
    () => {
      window.innerWidth = originalInnerWidth;
      window.innerHeight = originalInnerHeight;
      if (offsetHeightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeightDescriptor);
        offsetHeightDescriptor = undefined;
      }
    },
  );

  beforeEach(() => {
    originalInnerWidth = window.innerWidth;
    originalInnerHeight = window.innerHeight;
  });

  function getPopupEl(): HTMLElement {
    return container.querySelector('[data-testid="user-profile-popup"]') as HTMLElement;
  }

  it("places the card to the right of the anchor, offset by the gap, when it fits", () => {
    window.innerWidth = 800;
    window.innerHeight = 600;
    const popup = createUserProfilePopup({ user: makeUser(), anchorX: 100, anchorY: 100 });
    popup.mount(container);

    // 100 + 8 (gap) = 108, and 108 + 300 (width) = 408 fits inside 800 - 8, so
    // no flip. jsdom never lays anything out (offsetHeight is 0), so nothing
    // overflows the bottom either and top stays at the anchor.
    expect(getPopupEl().style.left).toBe("108px");
    expect(getPopupEl().style.top).toBe("100px");

    popup.destroy?.();
  });

  it("flips the card to the left of the anchor when there is no room on the right", () => {
    window.innerWidth = 1024;
    window.innerHeight = 768;
    const popup = createUserProfilePopup({ user: makeUser(), anchorX: 1020, anchorY: 100 });
    popup.mount(container);

    // 1020 + 8 + 300 = 1328 overflows the 1016px right bound, so it flips to
    // sit left of the anchor instead: 1020 - 300 - 8 = 712.
    expect(getPopupEl().style.left).toBe("712px");

    popup.destroy?.();
  });

  it("clamps the left edge to the viewport margin when even the flipped position runs off both edges", () => {
    window.innerWidth = 200;
    window.innerHeight = 600;
    const popup = createUserProfilePopup({ user: makeUser(), anchorX: 50, anchorY: 100 });
    popup.mount(container);

    // The 300px-wide card can't fit on either side of a 200px-wide window, so
    // the flip still overflows negative and gets clamped to the margin.
    expect(getPopupEl().style.left).toBe("8px");

    popup.destroy?.();
  });

  it("lifts the card above the anchor so it fits when it would run off the bottom of the window", () => {
    window.innerWidth = 1024;
    window.innerHeight = 500;
    // jsdom never lays anything out, so offsetHeight is always 0. Stub the
    // popup card's measured height so the overflow branch actually triggers.
    offsetHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.testid === "user-profile-popup" ? 400 : 0;
      },
    });
    const popup = createUserProfilePopup({ user: makeUser(), anchorX: 10, anchorY: 450 });
    popup.mount(container);

    // 450 + 400 (measured height) = 850 overflows the 492px bottom bound, so
    // the card is lifted to 500 - 400 - 8 = 92.
    expect(getPopupEl().style.top).toBe("92px");

    popup.destroy?.();
  });

  it("clamps the top edge to the viewport margin when the anchor is near the top edge", () => {
    window.innerWidth = 1024;
    window.innerHeight = 768;
    const popup = createUserProfilePopup({ user: makeUser(), anchorX: 10, anchorY: 2 });
    popup.mount(container);

    expect(getPopupEl().style.top).toBe("8px");

    popup.destroy?.();
  });
});

// ─── Phase 6: display name, about, custom status ─────────────────────────────

describe("UserProfilePopup profile fields", () => {
  let container: HTMLDivElement;
  useMountContainer((mounted) => {
    container = mounted;
  });

  it("shows the display name as the heading and the username as an @handle", () => {
    const popup = createUserProfilePopup({
      user: makeUser({ username: "alice", displayName: "Alice A." }),
      anchorX: 10,
      anchorY: 10,
    });
    popup.mount(container);

    expect(container.querySelector(".upp-username")?.textContent).toBe("Alice A.");
    // The username is still the handle you @mention, so the popup keeps
    // telling you what to type.
    expect(container.querySelector(".upp-username-handle")?.textContent).toBe("@alice");

    popup.destroy?.();
  });

  it("omits the @handle when there is no display name", () => {
    const popup = createUserProfilePopup({
      user: makeUser({ username: "alice", displayName: null }),
      anchorX: 10,
      anchorY: 10,
    });
    popup.mount(container);

    expect(container.querySelector(".upp-username")?.textContent).toBe("alice");
    expect(container.querySelector(".upp-username-handle")?.textContent).toBe("");

    popup.destroy?.();
  });

  it("renders the about section from real data", () => {
    const popup = createUserProfilePopup({
      user: makeUser({ about: "Writes tests for a living." }),
      anchorX: 10,
      anchorY: 10,
    });
    popup.mount(container);

    // The section used to be dead code — `about` was hardcoded null at every
    // call site until phase 6 gave the column somewhere to come from.
    expect(container.querySelector(".upp-about-text")?.textContent).toBe(
      "Writes tests for a living.",
    );

    popup.destroy?.();
  });

  it("renders the custom status line, and nothing when there is none", () => {
    const withStatus = createUserProfilePopup({
      user: makeUser({ customStatus: "shipping phase 6" }),
      anchorX: 10,
      anchorY: 10,
    });
    withStatus.mount(container);
    expect(container.querySelector(".upp-custom-status")?.textContent).toBe("shipping phase 6");
    withStatus.destroy?.();

    const without = createUserProfilePopup({ user: makeUser(), anchorX: 10, anchorY: 10 });
    without.mount(container);
    expect(container.querySelector(".upp-custom-status")?.textContent).toBe("");
    without.destroy?.();
  });

  it("labels the owner's own invisible status", () => {
    // Only ever reachable for the signed-in user: everyone else is mapped to
    // offline before the payload leaves the server.
    const popup = createUserProfilePopup({
      user: makeUser({ status: "invisible" }),
      anchorX: 10,
      anchorY: 10,
    });
    popup.mount(container);

    const statusText = container.querySelector(".upp-status-line")?.textContent ?? "";
    expect(statusText).toContain("Invisible");

    popup.destroy?.();
  });

  it("uses the display name's initial for the letter fallback", () => {
    const popup = createUserProfilePopup({
      user: makeUser({ username: "alice", displayName: "Zoe", avatar: null }),
      anchorX: 10,
      anchorY: 10,
    });
    popup.mount(container);

    expect(container.querySelector(".upp-avatar .avatar-initial")?.textContent).toBe("Z");

    popup.destroy?.();
  });

  describe("block and availability", () => {
    const mountPopup = (extra: Partial<Parameters<typeof createUserProfilePopup>[0]> = {}) => {
      const popup = createUserProfilePopup({
        user: makeUser(),
        anchorX: 10,
        anchorY: 10,
        onMessage: vi.fn(),
        onCall: vi.fn(),
        ...extra,
      });
      popup.mount(container);
      return popup;
    };
    const btn = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

    it("shows Block, or Unblock when blocked, and calls onToggleBlock once", () => {
      const onToggleBlock = vi.fn();
      const popup = mountPopup({ onToggleBlock, blocked: false });
      expect(btn("upp-block-btn")?.textContent).toContain("Block");
      btn("upp-block-btn")?.click();
      expect(onToggleBlock).toHaveBeenCalledExactlyOnceWith(42, true);
      popup.destroy?.();

      const again = vi.fn();
      const popup2 = mountPopup({ onToggleBlock: again, blocked: true });
      expect(btn("upp-block-btn")?.textContent).toContain("Unblock");
      btn("upp-block-btn")?.click();
      expect(again).toHaveBeenCalledExactlyOnceWith(42, false);
      popup2.destroy?.();
    });

    it("has no Block button without a handler", () => {
      const popup = mountPopup();
      expect(btn("upp-block-btn")).toBeNull();
      popup.destroy?.();
    });

    it("disables Message and Call with the reason as their tooltip", () => {
      const onMessage = vi.fn();
      const onCall = vi.fn();
      const popup = mountPopup({ onMessage, onCall, unavailableReason: "Offline right now" });
      for (const id of ["upp-message-btn", "upp-call-btn"]) {
        expect(btn(id)?.getAttribute("aria-disabled")).toBe("true");
        expect(btn(id)?.getAttribute("aria-describedby")).toBeTruthy();
        expect(btn(id)?.title).toBe("Offline right now");
        btn(id)?.click();
      }
      expect(onMessage).not.toHaveBeenCalled();
      expect(onCall).not.toHaveBeenCalled();
      popup.destroy?.();
    });

    it("leaves Message and Call enabled with no reason", () => {
      const popup = mountPopup();
      expect(btn("upp-message-btn")?.hasAttribute("aria-disabled")).toBe(false);
      expect(btn("upp-call-btn")?.title).toBe("");
      popup.destroy?.();
    });
  });

  describe("private note", () => {
    const localNote = () =>
      createNoteBinding(
        {
          api: {
            getUserNote: vi.fn(async () => ({ note: "" })),
            putUserNote: vi.fn(async () => ({ note: "" })),
          } as unknown as NotesApi,
          host: "a.example.com",
          sessionSignal: new AbortController().signal,
        },
        42,
      );

    it("note hidden on own card", () => {
      // The opener passes no binding for the viewer's own card.
      const popup = createUserProfilePopup({ user: makeUser(), anchorX: 10, anchorY: 10 });
      popup.mount(container);
      expect(container.querySelector('[data-testid="upp-note"]')).toBeNull();
      expect(container.querySelector(".upp-note")?.childElementCount).toBe(0);
      popup.destroy?.();
    });

    it("maxlength 256", () => {
      const note = localNote();
      const popup = createUserProfilePopup({
        user: makeUser(),
        anchorX: 10,
        anchorY: 10,
        note,
        onNoteFlush: () => note.destroy(),
      });
      popup.mount(container);
      const input = container.querySelector<HTMLTextAreaElement>('[data-testid="upp-note"]');
      expect(input?.maxLength).toBe(256);
      popup.destroy?.();
    });

    it("flushes the note on destroy", () => {
      const onNoteFlush = vi.fn();
      const popup = createUserProfilePopup({
        user: makeUser(),
        anchorX: 10,
        anchorY: 10,
        note: localNote(),
        onNoteFlush,
      });
      popup.mount(container);
      popup.destroy?.();
      expect(onNoteFlush).toHaveBeenCalledOnce();
    });
  });
});

describe("UserProfilePopup role chips", () => {
  let container: HTMLDivElement;
  useMountContainer((mounted) => {
    container = mounted;
  });

  function controlFor(
    state: ProfileRolesState,
  ): ProfileRolesControl & { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> } {
    return {
      read: () => state,
      subscribe: () => () => undefined,
      add: vi.fn(() => Promise.resolve()),
      remove: vi.fn(() => Promise.resolve()),
    };
  }
  const xButtons = (): HTMLButtonElement[] =>
    Array.from(container.querySelectorAll<HTMLButtonElement>(".upp-chip-x"));

  it("removes a chip only for roles below the viewer", () => {
    const control = controlFor({
      chips: [
        { id: 2, name: "Staff", color: "#3498db", removable: false },
        { id: 3, name: "Helper", color: null, removable: true },
        { id: 4, name: "Member", color: null, removable: true },
      ],
      addable: [],
    });
    const popup = createUserProfilePopup({
      user: makeUser(),
      anchorX: 1,
      anchorY: 1,
      rolesControl: control,
    });
    popup.mount(container);

    const chips = Array.from(container.querySelectorAll(".upp-chip"));
    expect(chips.map((c) => c.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining("Staff")]),
    );
    expect(chips).toHaveLength(3);
    expect(xButtons().map((b) => b.dataset["roleId"])).toEqual(["3", "4"]);
    xButtons()[0]!.click();
    expect(control.remove).toHaveBeenCalledWith(3);
    popup.destroy?.();
  });

  it("last chip has no x", () => {
    const control = controlFor({
      chips: [{ id: 4, name: "Member", color: null, removable: true }],
      addable: [{ id: 3, name: "Helper" }],
    });
    const popup = createUserProfilePopup({
      user: makeUser(),
      anchorX: 1,
      anchorY: 1,
      rolesControl: control,
    });
    popup.mount(container);
    expect(container.querySelectorAll(".upp-chip")).toHaveLength(1);
    expect(xButtons()).toHaveLength(0);
    popup.destroy?.();
  });

  it("the plus menu lists the assignable roles and adds the chosen one", () => {
    const control = controlFor({
      chips: [{ id: 4, name: "Member", color: null, removable: true }],
      addable: [
        { id: 3, name: "Helper" },
        { id: 5, name: "Artist" },
      ],
    });
    const popup = createUserProfilePopup({
      user: makeUser(),
      anchorX: 1,
      anchorY: 1,
      rolesControl: control,
    });
    popup.mount(container);
    container.querySelector<HTMLElement>('[data-testid="upp-chip-add"]')!.click();
    const items = Array.from(container.querySelectorAll<HTMLElement>(".upp-role-option"));
    expect(items.map((i) => i.dataset["role"])).toEqual(["Helper", "Artist"]);
    items[1]!.click();
    expect(control.add).toHaveBeenCalledWith(5);
    popup.destroy?.();
  });

  it("shows no plus when nothing is assignable", () => {
    const popup = createUserProfilePopup({
      user: makeUser(),
      anchorX: 1,
      anchorY: 1,
      rolesControl: controlFor({
        chips: [{ id: 4, name: "Member", color: null, removable: false }],
        addable: [],
      }),
    });
    popup.mount(container);
    expect(container.querySelector('[data-testid="upp-chip-add"]')).toBeNull();
    popup.destroy?.();
  });
});
