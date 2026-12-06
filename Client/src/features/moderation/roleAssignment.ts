/**
 * Changing a member's roles from the profile popup's chips: which roles the
 * signed-in user may add or remove, whether they may act on a given member at
 * all, and the requests (with their toasts) that do it.
 *
 * Everything here drives affordances only; the server is still the authority
 * on the permission bit and on rank.
 */

import { errorText, type ApiClient } from "@lib/api";
import { Permission } from "@lib/types";
import { memberHasPermissionIn, topPositionFor } from "@stores/permissions";
import type { ProfileRolesState } from "../profiles/userProfilePopup";
import { authStore } from "@stores/auth.store";
import { channelsStore } from "@stores/channels.store";
import type { ToastType } from "@lib/ui/toastContainer";
import { shellText } from "../../i18n/shell";

/** Whether a role at `actorPosition` ranks above one at `targetPosition`.
 *  Unknown positions (an older server) leave the decision to the server. */
export function outranksPosition(
  actorPosition: number | undefined,
  targetPosition: number | undefined,
): boolean {
  return (
    actorPosition === undefined || targetPosition === undefined || actorPosition > targetPosition
  );
}

/**
 * The chips and "+" list for `targetUserId` on a multi-role server: every held
 * role, highest position first (the cached `role_ids` tail may keep an older
 * order after a reorder), and, when the viewer holds MANAGE_ROLES and outranks
 * the member, which chips they may remove and which roles they may add.
 * Everything else is read-only chips. Read live; the server stays the authority.
 */
export function memberRolesState(
  targetUserId: number,
  targetRole: string,
  targetRoleIds: readonly number[] | undefined,
): ProfileRolesState {
  const roles = channelsStore.getState().roles;
  const me = authStore.getState().user;
  const actorPosition = me === null ? undefined : topPositionFor(roles, me.role_ids, me.role);
  const mayManage =
    me !== null &&
    me.id !== targetUserId &&
    memberHasPermissionIn(roles, me.role_ids, me.role, Permission.MANAGE_ROLES) &&
    outranksPosition(actorPosition, topPositionFor(roles, targetRoleIds, targetRole));
  // Below the actor's own top role; unknown positions leave it to the server.
  const below = (position: number | undefined): boolean =>
    actorPosition === undefined || position === undefined || position < actorPosition;

  const heldIds = new Set(targetRoleIds ?? []);
  const held = roles
    .filter((r) => heldIds.has(r.id))
    .toSorted((a, b) => (b.position ?? 0) - (a.position ?? 0));
  const byName = targetRoleIds === undefined || held.length === 0;
  const named = byName
    ? roles.filter((r) => r.name.toLowerCase() === targetRole.toLowerCase())
    : held;
  const chips = named.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    removable: mayManage && below(r.position),
  }));
  const addable = mayManage
    ? roles
        .filter((r) => r.name.toLowerCase() !== "owner" && !heldIds.has(r.id) && below(r.position))
        .map((r) => ({ id: r.id, name: r.name }))
    : [];
  return { chips, addable };
}

/** The two multi-role requests. */
export interface RoleMembershipDeps {
  readonly api: Pick<ApiClient, "adminAddMemberRole" | "adminRemoveMemberRole">;
  readonly notify: (message: string, type: ToastType) => void;
}

/** PUT one more role onto the member and toast the outcome. Never rejects; the
 *  roster changes only when the server's `member_update` echo arrives. */
export async function addMemberRole(
  deps: RoleMembershipDeps,
  userId: number,
  username: string,
  roleId: number,
): Promise<void> {
  const role = channelsStore.getState().roles.find((r) => r.id === roleId)?.name;
  if (role === undefined) {
    deps.notify(shellText("members.unknownRole", { role: String(roleId) }), "error");
    return;
  }
  try {
    await deps.api.adminAddMemberRole(userId, roleId);
    deps.notify(shellText("members.roleAdded", { username, role }), "success");
  } catch (err) {
    deps.notify(errorText(err, shellText("members.roleAddFailed")), "error");
  }
}

/** DELETE one role from the member and toast the outcome. Never rejects; the
 *  roster changes only on the server's echo. */
export async function removeMemberRole(
  deps: RoleMembershipDeps,
  userId: number,
  username: string,
  roleId: number,
): Promise<void> {
  const role = channelsStore.getState().roles.find((r) => r.id === roleId)?.name;
  if (role === undefined) {
    deps.notify(shellText("members.unknownRole", { role: String(roleId) }), "error");
    return;
  }
  try {
    await deps.api.adminRemoveMemberRole(userId, roleId);
    deps.notify(shellText("members.roleRemoved", { username, role }), "success");
  } catch (err) {
    deps.notify(errorText(err, shellText("members.roleRemoveFailed")), "error");
  }
}
