package db_test

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/permissions"
)

func TestLockdownAt(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		value                      string
		active, indefinite, wantOK bool
	}{
		{value: "", wantOK: true},
		{value: "  ", wantOK: true},
		{value: db.LockdownIndefinite, active: true, indefinite: true, wantOK: true},
		{value: "2026-12-11T10:00:01Z", active: true, wantOK: true},
		{value: "2026-12-11T10:00:00Z", wantOK: true},
		{value: "tomorrow", active: true, indefinite: true},
	} {
		active, _, indefinite, ok := db.LockdownAt(tc.value, now)
		if active != tc.active || indefinite != tc.indefinite || ok != tc.wantOK {
			t.Errorf("LockdownAt(%q) = %v, %v, %v; want %v, %v, %v", tc.value, active, indefinite, ok, tc.active, tc.indefinite, tc.wantOK)
		}
	}
}

func TestLockdownGate_RefusesEveryAccountInsert(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	owner := seedUser(t, database, "owner")
	code, err := database.CreateInvite(ctx, owner, 1, nil)
	if err != nil {
		t.Fatalf("CreateInvite: %v", err)
	}
	if err := database.SetSetting(ctx, db.LockdownUntilKey, db.LockdownIndefinite); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
	if _, err := database.CreateUserWithInvite(ctx, "a", "hash", 4, code, "tok-a", "d", "127.0.0.1"); !errors.Is(err, db.ErrRegistrationPaused) {
		t.Errorf("CreateUserWithInvite err = %v", err)
	}
	if _, err := database.CreateUserWithSession(ctx, "b", "hash", 4, "tok-b", "d", "127.0.0.1"); !errors.Is(err, db.ErrRegistrationPaused) {
		t.Errorf("CreateUserWithSession err = %v", err)
	}
	if _, err := database.CreatePendingUser(ctx, "c", "hash", 4, 100); !errors.Is(err, db.ErrRegistrationPaused) {
		t.Errorf("CreatePendingUser err = %v", err)
	}
	inv, err := database.GetInvite(ctx, code)
	if err != nil {
		t.Fatalf("GetInvite: %v", err)
	}
	if inv.Uses != 0 {
		t.Fatalf("invite uses = %d, want 0", inv.Uses)
	}

	// An ended lockdown lets the same inserts through.
	if err := database.SetSetting(ctx, db.LockdownUntilKey, time.Now().Add(-time.Minute).UTC().Format(time.RFC3339)); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
	if _, err := database.CreateUserWithInvite(ctx, "a", "hash", 4, code, "tok-a", "d", "127.0.0.1"); err != nil {
		t.Errorf("CreateUserWithInvite after the end: %v", err)
	}
	if _, err := database.CreatePendingUser(ctx, "c", "hash", 4, 100); err != nil {
		t.Errorf("CreatePendingUser after the end: %v", err)
	}
}

func TestListModeratorIDs_MatchesTheCoverageCount(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	owner := seedUser(t, database, "owner")
	setRole(t, database, owner, permissions.OwnerRoleID)
	mod := seedUser(t, database, "mod")
	setRole(t, database, mod, permissions.ModeratorRoleID)
	seedUser(t, database, "member")
	banned := seedUser(t, database, "bannedmod")
	setRole(t, database, banned, permissions.ModeratorRoleID)
	execModerationSQL(ctx, t, database, `UPDATE users SET banned = 1 WHERE id = ?`, banned)

	ids, err := database.ListModeratorIDs(ctx, 10)
	if err != nil {
		t.Fatalf("ListModeratorIDs: %v", err)
	}
	if !slices.Equal(ids, []int64{owner, mod}) {
		t.Fatalf("ids = %v, want [%d %d]", ids, owner, mod)
	}
	cov, err := database.ReadModerationCoverage(ctx)
	if err != nil {
		t.Fatalf("ReadModerationCoverage: %v", err)
	}
	if cov.Moderators != len(ids) {
		t.Fatalf("coverage %d != listed %d", cov.Moderators, len(ids))
	}
	if ids, _ := database.ListModeratorIDs(ctx, 1); len(ids) != 1 {
		t.Fatalf("limit ignored: %v", ids)
	}
}
