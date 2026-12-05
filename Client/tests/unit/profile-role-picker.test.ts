/**
 * The profile popup's role chips (WP 3C-5c, P11): an x on each removable role
 * and a "+" list of the roles below the viewer's own, for a viewer who holds
 * MANAGE_ROLES and outranks the member. They follow the stores while the card
 * is open.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Loaded up front: the opener imports it lazily, and its module-level window
// listeners would otherwise be counted against the first test.
import "../../src/features/profiles/userProfilePopup";
import {
  openUserProfilePopup,
  closeUserProfilePopup,
} from "../../src/features/profiles/openUserProfilePopup";
import { addMemberRole, removeMemberRole } from "../../src/features/moderation/roleAssignment";
import { authStore } from "@stores/auth.store";
import { membersStore, updateMemberRoles } from "@stores/members.store";
import { channelsStore, setRoles } from "@stores/channels.store";
import { Permission, type ReadyRole } from "@lib/types";

const ROLES: readonly ReadyRole[] = [
  { id: 1, name: "owner", color: null, permissions: Permission.ADMINISTRATOR, position: 100 },
  { id: 2, name: "admin", color: null, permissions: Permission.MANAGE_ROLES, position: 80 },
  { id: 3, name: "moderator", color: null, permissions: Permission.KICK_MEMBERS, position: 50 },
  { id: 4, name: "member", color: null, permissions: 0, position: 10 },
];

function setViewer(id: number, role: string): void {
  authStore.setState((p) => ({ ...p, user: { id, username: "me", avatar: null, role } as never }));
}

function setMember(id: number, role: string): void {
  membersStore.setState((p) => ({
    ...p,
    members: new Map([
      ...p.members,
      [id, { id, username: `user${id}`, avatar: null, role, status: "online" as const }],
    ]),
  }));
}

const options = (): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".upp-role-option"));
const key = (target: Element, k: string): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
};

describe("profile popup role chips", () => {
  const chipEls = (): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>(".upp-chip"));
  const xs = (): HTMLButtonElement[] =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(".upp-chip-x"));

  async function openMulti(
    onAddRole = vi.fn(async () => {}),
    onRemoveRole = vi.fn(async () => {}),
  ): Promise<void> {
    openUserProfilePopup({
      userId: 7,
      anchorX: 10,
      anchorY: 10,
      callbacks: { onAddRole, onRemoveRole },
    });
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="user-profile-popup"]')).not.toBeNull(),
    );
  }

  beforeEach(() => {
    setRoles(ROLES);
    setViewer(1, "admin");
    authStore.setState((p) => ({ ...p, user: { ...p.user!, role_ids: [2] } }));
    membersStore.setState((p) => ({ ...p, members: new Map() }));
    setMember(1, "admin");
    setMember(7, "moderator");
    updateMemberRoles([{ userId: 7, role: "moderator", roleIds: [4, 3] }]);
  });

  afterEach(() => {
    closeUserProfilePopup();
    document.body.replaceChildren();
  });

  it("shows the held roles by position, an x on each (two held), and no plus when nothing is left", async () => {
    await openMulti();
    expect(chipEls().map((c) => c.textContent?.replace("\u00d7", ""))).toEqual([
      "moderator",
      "member",
    ]);
    expect(xs()).toHaveLength(2);
    // Everything below the viewer (moderator, member) is held already: no plus.
    expect(document.querySelector('[data-testid="upp-chip-add"]')).toBeNull();
  });

  it("offers roles below the viewer that are not yet held, and sends the chosen id", async () => {
    updateMemberRoles([{ userId: 7, role: "member", roleIds: [4] }]);
    const add = vi.fn(async () => {});
    await openMulti(add);
    expect(xs()).toHaveLength(0);
    document.querySelector<HTMLElement>('[data-testid="upp-chip-add"]')!.click();
    expect(options().map((o) => o.dataset["role"])).toEqual(["moderator"]);
    options()[0]!.click();
    expect(add).toHaveBeenCalledWith(7, "user7", 3);
  });

  it("moves the chips when a member_update echo changes the held roles", async () => {
    await openMulti();
    updateMemberRoles([{ userId: 7, role: "member", roleIds: [4] }]);
    await vi.waitFor(() => expect(chipEls()).toHaveLength(1));
  });

  describe("the add list", () => {
    const plus = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-testid="upp-chip-add"]')!;
    const addable = (): (string | undefined)[] => options().map((o) => o.dataset["role"]);

    beforeEach(() => {
      // Two roles below the viewer that the member does not hold.
      setRoles([...ROLES, { id: 5, name: "helper", color: null, permissions: 0, position: 20 }]);
      updateMemberRoles([{ userId: 7, role: "member", roleIds: [4] }]);
    });

    it("opens with ArrowDown on the plus, focusing the first role", async () => {
      await openMulti();
      plus().focus();
      key(plus(), "ArrowDown");
      expect(addable()).toEqual(["moderator", "helper"]);
      expect(document.activeElement).toBe(options()[0]);
    });

    it("opens with ArrowUp on the plus, focusing the last role", async () => {
      await openMulti();
      plus().focus();
      key(plus(), "ArrowUp");
      expect(document.activeElement).toBe(options()[1]);
    });

    it("moves with arrows, Home and End, wrapping at the ends", async () => {
      await openMulti();
      plus().click();
      expect(document.activeElement).toBe(options()[0]);
      key(document.activeElement!, "ArrowUp");
      expect(document.activeElement).toBe(options()[1]);
      key(document.activeElement!, "ArrowDown");
      expect(document.activeElement).toBe(options()[0]);
      key(document.activeElement!, "End");
      expect(document.activeElement).toBe(options()[1]);
      key(document.activeElement!, "Home");
      expect(document.activeElement).toBe(options()[0]);
    });

    it("activating the focused role adds it", async () => {
      const add = vi.fn(async () => {});
      await openMulti(add);
      plus().click();
      key(document.activeElement!, "End");
      (document.activeElement as HTMLElement).click();
      expect(add).toHaveBeenCalledExactlyOnceWith(7, "user7", 5);
    });

    it("Escape closes the list and returns focus to the plus, not the card", async () => {
      await openMulti();
      plus().click();
      key(document.activeElement!, "Escape");
      expect(options()).toHaveLength(0);
      expect(document.activeElement).toBe(plus());
      expect(document.querySelector('[data-testid="user-profile-popup"]')).not.toBeNull();
      // A second Escape, now with the list closed, closes the card.
      key(document.activeElement!, "Escape");
      expect(document.querySelector('[data-testid="user-profile-popup"]')).toBeNull();
    });

    it("re-filters the list when a role moves up to the viewer's rank", async () => {
      await openMulti();
      plus().click();
      expect(addable()).toEqual(["moderator", "helper"]);
      setRoles(
        [...ROLES, { id: 5, name: "helper", color: null, permissions: 0, position: 20 }].map((r) =>
          r.name === "moderator" ? { ...r, position: 80 } : r,
        ),
      );
      await vi.waitFor(() => expect(addable()).toEqual(["helper"]));
      expect(channelsStore.getState().roles).toHaveLength(5);
    });
  });
});

describe("addMemberRole / removeMemberRole", () => {
  beforeEach(() => setRoles(ROLES));

  it("toasts the outcome and never rejects", async () => {
    const notify = vi.fn();
    const api = {
      adminAddMemberRole: vi.fn(async () => {}),
      adminRemoveMemberRole: vi.fn(async () => {
        throw new Error("boom");
      }),
    };
    await addMemberRole({ api, notify }, 7, "user7", 3);
    expect(api.adminAddMemberRole).toHaveBeenCalledWith(7, 3);
    expect(notify).toHaveBeenLastCalledWith("Added moderator to user7", "success");
    await removeMemberRole({ api, notify }, 7, "user7", 3);
    expect(notify).toHaveBeenLastCalledWith("boom", "error");
  });

  it("says so when the role vanished from the roster", async () => {
    const notify = vi.fn();
    const api = { adminAddMemberRole: vi.fn(), adminRemoveMemberRole: vi.fn() };
    await addMemberRole({ api, notify }, 7, "user7", 99);
    expect(api.adminAddMemberRole).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Unknown role"), "error");
  });
});

describe("LAST_ROLE refusal text", () => {
  it("reads as a sentence, not a raw code", async () => {
    const { serverErrorText } = await import("@lib/api");
    expect(serverErrorText("LAST_ROLE", "cannot remove last role", "x")).toBe(
      "A member must keep at least one role.",
    );
  });
});
