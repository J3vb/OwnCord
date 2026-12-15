package ws

// role_set_handshake_internal_test.go — WP 6.3c. The handshake's role-change
// detection used to compare only the users.role_id mirror, which follows the
// member's TOP role. Adding or removing a lower role changes what the member
// may read without moving it, so those checks compare the held-role set.

import (
	"context"
	"slices"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// topOnlyRoleID outranks the harvest voice role and grants nothing, so a member
// holding both keeps the voice role as a NON-top role.
const topOnlyRoleID = int64(202)

func TestRefreshUserSnapshot_TracksHeldRoleSet(t *testing.T) {
	t.Parallel()
	database := newHarvestVoiceDB(t)
	ctx := context.Background()
	uid := seedHarvestVoiceUser(t, database, "refresh-set-user")
	user := mustGetUser(t, database, uid)
	seedTopOnlyRole(t, database)

	hub := newTestHub(t, database, auth.NewRateLimiter(), nil)
	c := newClient(hub, nil, user, "", 0, ctx)
	if err := hub.refreshUserSnapshot(ctx, database, c); err != nil {
		t.Fatalf("refreshUserSnapshot: %v", err)
	}
	if !slices.Equal(c.roleIDs, []int64{harvestVoiceRoleID}) {
		t.Fatalf("roleIDs = %v, want just the voice role", c.roleIDs)
	}

	// A second role arrives: the top moves, and the held set grows.
	if err := database.AddUserRole(ctx, uid, topOnlyRoleID); err != nil {
		t.Fatalf("AddUserRole: %v", err)
	}
	if err := hub.refreshUserSnapshot(ctx, database, c); err != nil {
		t.Fatalf("refreshUserSnapshot: %v", err)
	}
	if !slices.Equal(c.roleIDs, []int64{topOnlyRoleID, harvestVoiceRoleID}) || c.roleName != "harvest-top" {
		t.Errorf("roleIDs = %v roleName = %q, want [top voice] on harvest-top", c.roleIDs, c.roleName)
	}
}

func TestSameRoleSet(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		a, b []int64
		want bool
	}{
		{"equal", []int64{3, 4}, []int64{3, 4}, true},
		{"reordered", []int64{3, 4}, []int64{4, 3}, true},
		{"a role removed", []int64{3, 4}, []int64{3}, false},
		{"a role swapped", []int64{3, 4}, []int64{3, 5}, false},
		{"both empty", nil, []int64{}, true},
	} {
		if got := sameRoleSet(tc.a, tc.b); got != tc.want {
			t.Errorf("%s: sameRoleSet(%v, %v) = %v, want %v", tc.name, tc.a, tc.b, got, tc.want)
		}
	}
}

// seedTopOnlyRole inserts the permission-less top role.
func seedTopOnlyRole(t *testing.T, database *db.DB) {
	t.Helper()
	if _, err := database.ExecContext(context.Background(),
		`INSERT INTO roles (id, name, color, permissions, position, is_default)
		 VALUES (?, 'harvest-top', NULL, 0, 99, 0)`, topOnlyRoleID); err != nil {
		t.Fatalf("seed top role: %v", err)
	}
}

// topRoleRaceRig seeds a member holding the voice role and, below it, the top
// role, with a text channel and a session, on a running server.
func topRoleRaceRig(t *testing.T, name string) (rig *serveRig, uid, chID int64, token string) {
	t.Helper()
	database := newHarvestVoiceDB(t)
	uid = seedHarvestVoiceUser(t, database, name+"-user")
	chID = mustCreateTextChannel(t, database, name+"-channel")
	seedTopOnlyRole(t, database)
	if err := database.AddUserRole(context.Background(), uid, topOnlyRoleID); err != nil {
		t.Fatalf("AddUserRole: %v", err)
	}
	token = seedSessionToken(t, database, uid)
	return newServeRigOn(t, database, nil), uid, chID, token
}

// Removing a role that is not the member's top role in the window between the
// handshake's reads and registerNow leaves the users.role_id mirror unmoved.
// The post-register recheck must still catch it and release the channel only
// that role granted.
//
//nolint:paralleltest // sets freshConnectPreRegisterRaceHook, handleReconnectPreRegisterRaceHook
func TestFreshConnectFallback_NonTopRoleRemovedPreRegister_RevokesChannel(t *testing.T) {
	rig, uid, chID, token := topRoleRaceRig(t, "role-set-late")
	hub, database, ctx := rig.hub, rig.db, context.Background()

	pushReplayWindow(hub, chID)
	hub.SeedSeq(100)

	// Force the full-ready fallback without touching roles, so the auth-hint
	// channel survives into handleFreshConnect (see the F-2 test above).
	handleReconnectPreRegisterRaceHook = func() { hub.bumpVisibilityWatermark() }
	defer func() { handleReconnectPreRegisterRaceHook = nil }()

	var hookRan bool
	freshConnectPreRegisterRaceHook = func() {
		if hookRan {
			return
		}
		hookRan = true
		// The voice role granted READ; the top role grants nothing.
		if err := database.RemoveUserRole(context.Background(), uid, harvestVoiceRoleID); err != nil {
			t.Errorf("RemoveUserRole: %v", err)
		}
	}
	defer func() { freshConnectPreRegisterRaceHook = nil }()

	conn := rig.dialAuth(t, ctx, token, 99, chID)
	expectFrame(t, ctx, conn, MsgTypeAuthOK, "")
	expectFrame(t, ctx, conn, MsgTypeReady, " (forced fallback)")
	if !hookRan {
		t.Fatal("freshConnectPreRegisterRaceHook never fired")
	}
	if user, err := database.GetUserByID(ctx, uid); err != nil || user == nil || user.RoleID != topOnlyRoleID {
		t.Fatalf("users.role_id = %+v, %v, want it unmoved on the top role", user, err)
	}
	waitForRegisteredClient(t, hub, uid)
	assertNotSubscribed(t, hub, uid, chID, "non-top role removed pre-register")
}

// Same race on the REPLAY path: the resume takes the ring-buffer tier, reaches
// the pre-register hook, and a non-top role is removed there. The mirror does
// not move, so only the watermark bump in revokeUnreadableChannels (the admin
// path's revoke pass) can stop the resume from committing to the old
// permissions. The client must end up without the channel.
//
//nolint:paralleltest // sets handleReconnectPreSeqMuRaceHook
func TestReconnectReplay_NonTopRoleRemovedPreRegister_DoesNotKeepChannel(t *testing.T) {
	rig, uid, chID, token := topRoleRaceRig(t, "role-set-replay")
	hub, database, ctx := rig.hub, rig.db, context.Background()

	// Bracket last_seq (99) inside the buffer so the replay tier is used.
	pushReplayWindow(hub, chID)
	hub.SeedSeq(100)

	var hookRan bool
	handleReconnectPreSeqMuRaceHook = func() {
		if hookRan {
			return
		}
		hookRan = true
		if err := database.RemoveUserRole(context.Background(), uid, harvestVoiceRoleID); err != nil {
			t.Errorf("RemoveUserRole: %v", err)
		}
		// What the service's RevokeUnreadable does: the socket is not yet
		// registered so nothing is revoked live, but the watermark moves.
		hub.revokeUnreadableChannels(uid)
	}
	defer func() { handleReconnectPreSeqMuRaceHook = nil }()

	conn := rig.dialAuth(t, ctx, token, 99, chID)
	expectFrame(t, ctx, conn, MsgTypeAuthOK, "")
	expectFrame(t, ctx, conn, MsgTypeReady, " (the watermark bump forces the full fallback)")
	if !hookRan {
		t.Fatal("handleReconnectPreSeqMuRaceHook never fired: the replay tier was not reached")
	}
	if user, err := database.GetUserByID(ctx, uid); err != nil || user == nil || user.RoleID != topOnlyRoleID {
		t.Fatalf("users.role_id = %+v, %v, want it unmoved on the top role", user, err)
	}
	waitForRegisteredClient(t, hub, uid)
	assertNotSubscribed(t, hub, uid, chID, "non-top role removed during replay")
}
