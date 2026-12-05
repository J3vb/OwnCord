import { describe, it, expect } from "vitest";
import {
  hasPermission,
  currentUserPermissions,
  currentUserHasPermission,
  memberHasPermissionIn,
  permissionsForRoleIn,
  permissionsForMemberIn,
  topPositionFor,
  canManageChannels,
  canViewAuditLog,
  canManageInvites,
  canModerateMembers,
} from "../../src/stores/permissions";
import { Permission } from "../../src/lib/types";
import { channelsStore, setRoles } from "../../src/stores/channels.store";
import { authStore } from "../../src/stores/auth.store";

// Default role permission values (from SCHEMA.md)
const OWNER_PERMS = 0x7fffffff;
const MODERATOR_PERMS = 0x000fffff;
const MEMBER_PERMS = 0x00000663;

describe("hasPermission", () => {
  it("member can SEND_MESSAGES", () => {
    expect(hasPermission(MEMBER_PERMS, Permission.SEND_MESSAGES)).toBe(true);
  });

  it("member cannot MANAGE_MESSAGES", () => {
    expect(hasPermission(MEMBER_PERMS, Permission.MANAGE_MESSAGES)).toBe(false);
  });

  it("ADMINISTRATOR bypass — admin with ADMINISTRATOR can do anything", () => {
    const permsWithAdmin = Permission.ADMINISTRATOR;
    expect(hasPermission(permsWithAdmin, Permission.MANAGE_MESSAGES)).toBe(true);
    expect(hasPermission(permsWithAdmin, Permission.BAN_MEMBERS)).toBe(true);
  });

  it("owner has all permissions", () => {
    expect(hasPermission(OWNER_PERMS, Permission.SEND_MESSAGES)).toBe(true);
    expect(hasPermission(OWNER_PERMS, Permission.MANAGE_SERVER)).toBe(true);
    expect(hasPermission(OWNER_PERMS, Permission.VIEW_AUDIT_LOG)).toBe(true);
    expect(hasPermission(OWNER_PERMS, Permission.ADMINISTRATOR)).toBe(true);
  });
});

describe("edge cases", () => {
  it("hasPermission with zero perms returns false", () => {
    expect(hasPermission(0, Permission.SEND_MESSAGES)).toBe(false);
  });

  it("hasPermission checking ADMINISTRATOR bit directly", () => {
    expect(hasPermission(Permission.ADMINISTRATOR, Permission.ADMINISTRATOR)).toBe(true);
  });

  it("moderator has KICK_MEMBERS", () => {
    expect(hasPermission(MODERATOR_PERMS, Permission.KICK_MEMBERS)).toBe(true);
  });

  it("moderator does not have MANAGE_SERVER", () => {
    expect(hasPermission(MODERATOR_PERMS, Permission.MANAGE_SERVER)).toBe(false);
  });
});

describe("permissionsForRoleIn over the ready role list", () => {
  it("resolves a role's mask case-insensitively from the ready role list", () => {
    const roles = [{ id: 3, name: "Moderator", color: null, permissions: MODERATOR_PERMS }];
    expect(permissionsForRoleIn(roles, "moderator")).toBe(MODERATOR_PERMS);
    expect(permissionsForRoleIn(roles, "MODERATOR")).toBe(MODERATOR_PERMS);
  });

  it("returns null for a role the server did not send", () => {
    const roles = [{ id: 3, name: "Moderator", color: null, permissions: MODERATOR_PERMS }];
    expect(permissionsForRoleIn(roles, "owner")).toBeNull();
    expect(permissionsForRoleIn([], "moderator")).toBeNull();
  });

  it("distinguishes a zero-permission role from an unknown one", () => {
    const roles = [{ id: 9, name: "Muted", color: null, permissions: 0 }];
    expect(permissionsForRoleIn(roles, "muted")).toBe(0);
    expect(permissionsForRoleIn(roles, "nope")).toBeNull();
  });

  it("currentUserPermissions denies by default when the role is unknown", () => {
    setRoles([]);
    authStore.setState(() => ({
      token: "tok",
      user: { role_ids: [], id: 1, username: "A", avatar: null, role: "moderator" },
      serverName: "T",
      motd: null,
      isAuthenticated: true,
    }));
    expect(currentUserPermissions()).toBe(0);
    setRoles([{ id: 3, name: "Moderator", color: null, permissions: MODERATOR_PERMS }]);
    expect(currentUserPermissions()).toBe(MODERATOR_PERMS);
  });

  it("currentUserPermissions denies without throwing when nobody is signed in or the role field is a malformed null", () => {
    setRoles([{ id: 3, name: "Moderator", color: null, permissions: MODERATOR_PERMS }]);

    // No signed-in user at all: authStore.getState().user?.role is undefined.
    authStore.setState(() => ({
      token: null,
      user: null,
      serverName: null,
      motd: null,
      isAuthenticated: false,
    }));
    expect(currentUserPermissions()).toBe(0);

    // Server payload with a malformed null role (bypasses the `string` type at
    // runtime, same as untrusted JSON would): must still deny, not throw.
    authStore.setState(() => ({
      token: "tok",
      user: { role_ids: [], id: 1, username: "A", avatar: null, role: null as unknown as string },
      serverName: "T",
      motd: null,
      isAuthenticated: true,
    }));
    expect(currentUserPermissions()).toBe(0);
  });
});

describe("memberHasPermissionIn", () => {
  it("uses the server mask when the ready role list has the role", () => {
    const roles = [{ id: 3, name: "Moderator", color: null, permissions: MODERATOR_PERMS }];
    expect(memberHasPermissionIn(roles, undefined, "moderator", Permission.KICK_MEMBERS)).toBe(
      true,
    );
    expect(memberHasPermissionIn(roles, undefined, "moderator", Permission.MANAGE_SERVER)).toBe(
      false,
    );
  });

  it("lets the ADMINISTRATOR bit pass every permission", () => {
    const roles = [{ id: 1, name: "Owner", color: null, permissions: OWNER_PERMS }];
    expect(memberHasPermissionIn(roles, [1], "owner", Permission.MUTE_MEMBERS)).toBe(true);
    expect(memberHasPermissionIn(roles, [1], "owner", Permission.MANAGE_SERVER)).toBe(true);
  });

  it("prefers the mask over the role name — a renamed 'admin' with no bits is denied", () => {
    const roles = [{ id: 7, name: "Admin", color: null, permissions: 0 }];
    expect(memberHasPermissionIn(roles, undefined, "admin", Permission.KICK_MEMBERS)).toBe(false);
  });

  it("denies every role name, owner and admin included, before the role list arrives", () => {
    for (const role of ["owner", "Admin", "moderator", "member", ""]) {
      for (const perm of [Permission.MUTE_MEMBERS, Permission.KICK_MEMBERS]) {
        expect(memberHasPermissionIn([], undefined, role, perm), `${role}/${perm}`).toBe(false);
        expect(memberHasPermissionIn([], [1], role, perm), `${role}/${perm} ids`).toBe(false);
      }
    }
  });
});

// ─── Channel management / audit-log gates ────────────────────────────────────
//
// Both are derived from the permission BIT, not from a role name: a custom role
// granted MANAGE_CHANNELS could edit channels through the API while the client
// hid the affordance, because the old check asked whether the role was called
// "owner" or "admin".

describe("canManageChannels / canViewAuditLog / canManageInvites / canModerateMembers", () => {
  function signInAs(role: string): void {
    authStore.setState(() => ({
      token: "tok",
      user: { role_ids: [], id: 1, username: "A", avatar: null, role },
      serverName: "T",
      motd: null,
      isAuthenticated: true,
    }));
  }

  it("grants channel management to a custom role holding the bit", () => {
    setRoles([{ id: 9, name: "Curator", color: null, permissions: Permission.MANAGE_CHANNELS }]);
    signInAs("Curator");
    expect(canManageChannels()).toBe(true);
  });

  it("denies channel management to a role without the bit", () => {
    setRoles([{ id: 4, name: "Member", color: null, permissions: MEMBER_PERMS }]);
    signInAs("Member");
    expect(canManageChannels()).toBe(false);
  });

  it("lets the ADMINISTRATOR bit pass channel management", () => {
    setRoles([{ id: 1, name: "Owner", color: null, permissions: OWNER_PERMS }]);
    signInAs("Owner");
    expect(canManageChannels()).toBe(true);
  });

  // Before `ready` there is no role list to check the bit against, so every
  // gate stays closed — even for a role named "owner" — and opens as soon as
  // `ready` delivers the masks.
  it("keeps an owner's gates closed until ready delivers the role list", () => {
    setRoles([]);
    signInAs("owner");
    expect(canManageChannels()).toBe(false);
    expect(canModerateMembers()).toBe(false);
    expect(canViewAuditLog()).toBe(false);
    expect(canManageInvites()).toBe(false);
    setRoles([{ id: 1, name: "Owner", color: null, permissions: OWNER_PERMS }]);
    expect(canManageChannels()).toBe(true);
    expect(canModerateMembers()).toBe(true);
    expect(canViewAuditLog()).toBe(true);
    expect(canManageInvites()).toBe(true);
  });

  it("gates the audit-log entry on VIEW_AUDIT_LOG", () => {
    setRoles([
      { id: 3, name: "Moderator", color: null, permissions: Permission.VIEW_AUDIT_LOG },
      { id: 4, name: "Member", color: null, permissions: MEMBER_PERMS },
    ]);
    signInAs("Moderator");
    expect(canViewAuditLog()).toBe(true);
    signInAs("Member");
    expect(canViewAuditLog()).toBe(false);
  });

  // The two gates are independent: an auditor who may read the log need not be
  // able to edit channels, and vice versa.
  it("keeps the two gates independent", () => {
    setRoles([
      { id: 9, name: "Auditor", color: null, permissions: Permission.VIEW_AUDIT_LOG },
      { id: 10, name: "Curator", color: null, permissions: Permission.MANAGE_CHANNELS },
    ]);
    signInAs("Auditor");
    expect(canViewAuditLog()).toBe(true);
    expect(canManageChannels()).toBe(false);
    signInAs("Curator");
    expect(canViewAuditLog()).toBe(false);
    expect(canManageChannels()).toBe(true);
  });

  it("denies every gate when nobody is signed in, even against a role named the empty string", () => {
    // No signed-in user has no role at all: a role list that happens to
    // include an entry literally named "" must not stand in for one.
    setRoles([
      {
        id: 20,
        name: "",
        color: null,
        permissions:
          Permission.MANAGE_CHANNELS |
          Permission.VIEW_AUDIT_LOG |
          Permission.MANAGE_INVITES |
          Permission.MODERATE_MEMBERS,
      },
    ]);
    authStore.setState(() => ({
      token: null,
      user: null,
      serverName: null,
      motd: null,
      isAuthenticated: false,
    }));
    expect(canManageChannels()).toBe(false);
    expect(canViewAuditLog()).toBe(false);
    expect(canManageInvites()).toBe(false);
    expect(canModerateMembers()).toBe(false);
  });

  it("gates the Invite button on MANAGE_INVITES", () => {
    setRoles([
      { id: 11, name: "Recruiter", color: null, permissions: Permission.MANAGE_INVITES },
      { id: 4, name: "Member", color: null, permissions: MEMBER_PERMS },
    ]);
    signInAs("Recruiter");
    expect(canManageInvites()).toBe(true);
    signInAs("Member");
    expect(canManageInvites()).toBe(false);
  });

  it("gates the Moderation Center on MODERATE_MEMBERS", () => {
    setRoles([
      { id: 12, name: "Warden", color: null, permissions: Permission.MODERATE_MEMBERS },
      { id: 4, name: "Member", color: null, permissions: MEMBER_PERMS },
    ]);
    signInAs("Warden");
    expect(canModerateMembers()).toBe(true);
    signInAs("Member");
    expect(canModerateMembers()).toBe(false);
  });
});

describe("pure role variants", () => {
  const ROLES = [
    { id: 1, name: "Owner", color: null, permissions: OWNER_PERMS },
    { id: 3, name: "Moderator", color: null, permissions: MODERATOR_PERMS },
    { id: 4, name: "Muted", color: null, permissions: 0 },
  ];
  const PERMS = [
    Permission.MANAGE_CHANNELS,
    Permission.MANAGE_MESSAGES,
    Permission.MANAGE_INVITES,
    Permission.KICK_MEMBERS,
    Permission.MANAGE_SERVER,
  ];

  it("memberHasPermissionIn agrees with currentUserHasPermission over the store's roles", () => {
    setRoles(ROLES);
    // "admin" is absent from the list: both must deny it alike.
    for (const role of ["owner", "Moderator", "muted", "admin", "member"]) {
      authStore.setState(() => ({
        token: "tok",
        user: { role_ids: [], id: 1, username: "A", avatar: null, role },
        serverName: "T",
        motd: null,
        isAuthenticated: true,
      }));
      for (const perm of PERMS) {
        expect(
          memberHasPermissionIn(channelsStore.getState().roles, undefined, role, perm),
          `${role}/${perm}`,
        ).toBe(currentUserHasPermission(perm));
      }
    }
  });

  it("permissionsForRoleIn matches case-insensitively", () => {
    expect(permissionsForRoleIn(ROLES, "mOdErAtOr")).toBe(MODERATOR_PERMS);
    expect(permissionsForRoleIn(ROLES, "MUTED")).toBe(0);
    expect(permissionsForRoleIn(ROLES, "nobody")).toBeNull();
    expect(permissionsForRoleIn([], "owner")).toBeNull();
  });
});

// ─── Several roles per member (WP 6.3d) ──────────────────────────────────────

describe("permissionsForMemberIn", () => {
  const ROLES = [
    { id: 1, name: "Owner", color: null, permissions: Permission.MANAGE_SERVER, position: 30 },
    { id: 2, name: "Helper", color: null, permissions: Permission.KICK_MEMBERS, position: 20 },
    { id: 3, name: "Member", color: null, permissions: MEMBER_PERMS, position: 10 },
  ];

  it("is the OR of held roles", () => {
    const got = permissionsForMemberIn(ROLES, [2, 3], "helper");
    expect(got).toBe(Permission.KICK_MEMBERS | MEMBER_PERMS);
    expect(hasPermission(got ?? 0, Permission.KICK_MEMBERS)).toBe(true);
    expect(hasPermission(got ?? 0, Permission.SEND_MESSAGES)).toBe(true);
    expect(hasPermission(got ?? 0, Permission.MANAGE_SERVER)).toBe(false);
  });

  it("falls back to role name without role_ids", () => {
    expect(permissionsForMemberIn(ROLES, undefined, "helper")).toBe(Permission.KICK_MEMBERS);
    expect(permissionsForMemberIn(ROLES, [], "member")).toBe(MEMBER_PERMS);
    // ids the cached roster does not know either: the name still answers
    expect(permissionsForMemberIn(ROLES, [99], "helper")).toBe(Permission.KICK_MEMBERS);
    expect(permissionsForMemberIn(ROLES, undefined, "ghost")).toBeNull();
  });

  it("ignores a held id the roster lacks while others resolve", () => {
    expect(permissionsForMemberIn(ROLES, [99, 2], "helper")).toBe(Permission.KICK_MEMBERS);
  });
});

describe("topPositionFor", () => {
  const ROLES = [
    { id: 1, name: "Owner", color: null, permissions: 0, position: 30 },
    { id: 2, name: "Helper", color: null, permissions: 0, position: 20 },
    { id: 3, name: "Member", color: null, permissions: 0, position: 10 },
  ];

  it("takes the highest position among held ids, not array order", () => {
    expect(topPositionFor(ROLES, [3, 2], "member")).toBe(20);
    expect(topPositionFor(ROLES, [2, 3], "member")).toBe(20);
  });

  it("skips held ids the roster lacks", () => {
    expect(topPositionFor(ROLES, [99, 2], "member")).toBe(20);
    expect(topPositionFor(ROLES, [2, 99], "member")).toBe(20);
  });

  it("falls back to the role name when no held id resolves", () => {
    expect(topPositionFor(ROLES, [99], "member")).toBe(10);
    expect(topPositionFor(ROLES, [], "helper")).toBe(20);
  });

  it("falls back to the role name, then to undefined", () => {
    expect(topPositionFor(ROLES, undefined, "member")).toBe(10);
    expect(topPositionFor(ROLES, undefined, "ghost")).toBeUndefined();
  });
});

describe("current user gates over held roles", () => {
  it("grants a gate that only a lower held role provides", () => {
    setRoles([
      { id: 2, name: "Helper", color: null, permissions: 0, position: 20 },
      {
        id: 3,
        name: "Curator",
        color: null,
        permissions: Permission.MANAGE_CHANNELS,
        position: 10,
      },
    ]);
    authStore.setState(() => ({
      token: "tok",
      user: { id: 1, username: "A", avatar: null, role: "helper", role_ids: [2, 3] },
      serverName: "T",
      motd: null,
      isAuthenticated: true,
    }));
    expect(canManageChannels()).toBe(true);
    expect(currentUserPermissions()).toBe(Permission.MANAGE_CHANNELS);
  });
});
