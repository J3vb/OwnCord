package db_test

import (
	"context"
	"slices"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// Small query helpers the larger flows call indirectly; pinned here so their
// contract is checked at the seam (and so the db floor holds when the
// package grows).

func TestDeleteOtherSessions_KeepsTheCurrentOne(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	uid, _ := database.CreateUser(ctx, "multi", "hash", 4)
	keep, err := database.CreateSession(ctx, uid, "tok-keep", "laptop", "10.0.0.1")
	mustDo(t, "CreateSession", err)
	for _, tok := range []string{"tok-a", "tok-b"} {
		if _, err := database.CreateSession(ctx, uid, tok, "phone", "10.0.0.2"); err != nil {
			t.Fatalf("CreateSession: %v", err)
		}
	}
	n, err := database.DeleteOtherSessions(ctx, uid, keep)
	if err != nil || n != 2 {
		t.Fatalf("DeleteOtherSessions = %d, %v; want 2 revoked", n, err)
	}
	sessions, _ := database.ListUserSessions(ctx, uid)
	if len(sessions) != 1 || sessions[0].ID != keep {
		t.Fatalf("sessions left = %+v, want only the kept one", sessions)
	}
}

func TestGetRoleForUser_ReadsTheRole(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	uid, _ := database.CreateUser(ctx, "member", "hash", 4)
	role, err := database.GetRoleForUser(ctx, uid)
	if err != nil || role == nil || role.ID != 4 {
		t.Fatalf("GetRoleForUser = %+v, %v; want the Member role", role, err)
	}
	if role, err := database.GetRoleForUser(ctx, 424242); err != nil || role != nil {
		t.Fatalf("GetRoleForUser(unknown) = %+v, %v; want nil, nil", role, err)
	}
}

func TestDMChannel_ParticipantsAndLookup(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	a, _ := database.CreateUser(ctx, "alice", "hash", 4)
	b, _ := database.CreateUser(ctx, "bob", "hash", 4)
	c, _ := database.CreateUser(ctx, "carol", "hash", 4)
	ch, created, err := database.GetOrCreateDMChannel(ctx, a, b)
	if err != nil || !created || ch == nil {
		t.Fatalf("GetOrCreateDMChannel = %+v, %v, %v", ch, created, err)
	}
	if n, err := database.CountDMParticipants(ctx, ch.ID); err != nil || n != 2 {
		t.Fatalf("CountDMParticipants = %d, %v; want 2", n, err)
	}
	if id, found, err := database.FindDMChannelIDBetween(ctx, b, a); err != nil || !found || id != ch.ID {
		t.Fatalf("FindDMChannelIDBetween(b, a) = %d, %v, %v; want the channel", id, found, err)
	}
	if _, found, err := database.FindDMChannelIDBetween(ctx, a, c); err != nil || found {
		t.Fatalf("FindDMChannelIDBetween(a, c) found = %v, %v; want none", found, err)
	}
}

func TestCountEventsInRange(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	for seq := int64(1); seq <= 3; seq++ {
		mustDo(t, "PersistEvent", database.PersistEvent(ctx, seq, "chat_message", 1, []byte(`{}`)))
	}
	for _, tc := range []struct{ after, upto, want int64 }{{0, 3, 3}, {1, 3, 2}, {3, 3, 0}, {0, 1, 1}} {
		if n, err := database.CountEventsInRange(ctx, tc.after, tc.upto); err != nil || n != tc.want {
			t.Errorf("CountEventsInRange(%d, %d) = %d, %v; want %d", tc.after, tc.upto, n, err, tc.want)
		}
	}
}

func TestValidTextChat(t *testing.T) {
	t.Parallel()
	for v, want := range map[string]bool{"": true, db.TextChatOn: true, db.TextChatOff: true, "ON": false, "auto": false} {
		if got := db.ValidTextChat(v); got != want {
			t.Errorf("ValidTextChat(%q) = %v, want %v", v, got, want)
		}
	}
}

func TestClosed_ReportsClose(t *testing.T) {
	t.Parallel()
	database, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	if database.Closed() {
		t.Fatal("Closed() = true before Close")
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if !database.Closed() {
		t.Fatal("Closed() = false after Close")
	}
}

func TestUserExists(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	id, err := database.CreateUser(ctx, "exists_user", "$2a$12$fake", 4)
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if ok, err := database.UserExists(ctx, id); err != nil || !ok {
		t.Fatalf("UserExists(%d) = %v, %v; want true", id, ok, err)
	}
	if ok, err := database.UserExists(ctx, id+1000); err != nil || ok {
		t.Fatalf("UserExists(missing) = %v, %v; want false", ok, err)
	}
}

func TestListAuditActions_DistinctSortedLimited(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	for _, action := range []string{"zeta_action", "alpha_action", "zeta_action", "mid_action"} {
		if err := database.LogAudit(ctx, 0, action, "user", 1, ""); err != nil {
			t.Fatalf("LogAudit %q: %v", action, err)
		}
	}
	got, err := database.ListAuditActions(ctx, 10)
	if err != nil {
		t.Fatalf("ListAuditActions: %v", err)
	}
	if !slices.IsSorted(got) || len(slices.Compact(slices.Clone(got))) != len(got) {
		t.Fatalf("actions = %v, want sorted and distinct", got)
	}
	for _, want := range []string{"alpha_action", "mid_action", "zeta_action"} {
		if !slices.Contains(got, want) {
			t.Errorf("actions = %v, missing %q", got, want)
		}
	}
	if limited, err := database.ListAuditActions(ctx, 2); err != nil || len(limited) != 2 {
		t.Fatalf("ListAuditActions(2) = %v, %v; want 2 actions", limited, err)
	}
}

func TestReplaceUserTOTPSecret_OnlyFromTheExpectedValue(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	withSecret, err := database.CreateUser(ctx, "totp_user", "$2a$12$fake", 4)
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if _, err := database.CreateUser(ctx, "plain_user", "$2a$12$fake", 4); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	old := "stored-old"
	if err := database.UpdateUserTOTPSecret(ctx, withSecret, &old); err != nil {
		t.Fatalf("UpdateUserTOTPSecret: %v", err)
	}

	secrets, err := database.ListUserTOTPSecrets(ctx)
	if err != nil {
		t.Fatalf("ListUserTOTPSecrets: %v", err)
	}
	if want := []db.UserTOTPSecret{{UserID: withSecret, Stored: old}}; !slices.Equal(secrets, want) {
		t.Fatalf("secrets = %+v, want %+v", secrets, want)
	}

	if swapped, err := database.ReplaceUserTOTPSecret(ctx, withSecret, "someone-else", "stored-new"); err != nil || swapped {
		t.Fatalf("replace from a stale value = %v, %v; want false", swapped, err)
	}
	if swapped, err := database.ReplaceUserTOTPSecret(ctx, withSecret, old, "stored-new"); err != nil || !swapped {
		t.Fatalf("replace from the stored value = %v, %v; want true", swapped, err)
	}
	secrets, err = database.ListUserTOTPSecrets(ctx)
	if err != nil {
		t.Fatalf("ListUserTOTPSecrets: %v", err)
	}
	if len(secrets) != 1 || secrets[0].Stored != "stored-new" {
		t.Fatalf("secrets after replace = %+v, want the new value", secrets)
	}
}
