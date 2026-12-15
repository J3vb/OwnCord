package admin_test

import (
	"net/http"
	"testing"

	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// Clients key a member's role by name, not id — a name-only PATCH leaves
// every member of the role holding a name that no longer resolves against
// the post-rename role list until a member_update re-keys them (v040).
func TestAdminAPI_PatchRole_RenameBroadcastsMemberUpdate(t *testing.T) {
	database := testdb.Open(t)
	handler, hub, _, token := newRolesHandler(t, database)

	// role id 4 is the seeded "Member" role; give it a holder before renaming.
	createUserWithRole(t, database, "renametest", 4)

	w := doRequest(t, handler, http.MethodPatch, "/roles/4", token, map[string]any{
		"name": "Mods",
	})
	requireStatus(t, w, http.StatusOK)

	// The enqueue names the holder; the worker reads the committed name when
	// it sends, so a coalesced or overtaken rename announces the final one.
	if len(hub.memberUpdateIDs()) != 1 {
		t.Fatalf("expected a member_update for the one holder of the renamed role, got %+v", hub.roleRefreshes)
	}
}

// A PATCH that changes nothing about the name must not emit a spurious
// member_update — only permission changes (handled separately) or a rename
// should.
func TestAdminAPI_PatchRole_NoRenameNoMemberUpdate(t *testing.T) {
	database := testdb.Open(t)
	handler, hub, _, token := newRolesHandler(t, database)

	createUserWithRole(t, database, "norenametest", 4)

	w := doRequest(t, handler, http.MethodPatch, "/roles/4", token, map[string]any{
		"color": "#abcdef",
	})
	requireStatus(t, w, http.StatusOK)

	if len(hub.memberUpdateIDs()) != 0 {
		t.Fatalf("expected no member_update for a color-only patch, got %+v", hub.roleRefreshes)
	}
}
