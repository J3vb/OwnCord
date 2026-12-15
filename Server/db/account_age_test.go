package db_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func TestGetAccountCreatedAt(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	id := mustCreateUser(t, database, "agecheck", "hash", 4)
	at, err := database.GetAccountCreatedAt(ctx, id)
	if err != nil {
		t.Fatalf("GetAccountCreatedAt: %v", err)
	}
	if d := time.Since(at); d < -time.Minute || d > time.Minute {
		t.Fatalf("created_at %v is not about now", at)
	}
	if _, err := database.GetAccountCreatedAt(ctx, id+999); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("missing user err = %v, want ErrNotFound", err)
	}
	if _, err := database.ExecContext(ctx, `UPDATE users SET created_at = 'not a time' WHERE id = ?`, id); err != nil {
		t.Fatalf("corrupt created_at: %v", err)
	}
	if _, err := database.GetAccountCreatedAt(ctx, id); err == nil {
		t.Fatal("unreadable created_at gave no error")
	}
}

func TestAutoTimeoutUser_WritesOnceAndNeverStacks(t *testing.T) {
	t.Parallel()
	database, ownerID, memberID := newModerationActionsTestDB(t)
	ctx := context.Background()
	id, err := database.AutoTimeoutUser(ctx, memberID, "Too many mentions", time.Now().Add(10*time.Minute))
	if err != nil || id == 0 {
		t.Fatalf("AutoTimeoutUser = %d, %v; want a new row", id, err)
	}
	rows := mustListModerationActionsForTarget(t, database, memberID)
	if len(rows) != 1 || rows[0].Kind != "timeout" || rows[0].ActorID != 0 {
		t.Fatalf("rows = %+v, want one timeout with no actor", rows)
	}
	again, err := database.AutoTimeoutUser(ctx, memberID, "Too many mentions", time.Now().Add(10*time.Minute))
	if err != nil || again != 0 {
		t.Fatalf("second AutoTimeoutUser = %d, %v; want 0 while one is active", again, err)
	}
	_ = ownerID
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := database.AutoTimeoutUser(cctx, memberID, "x", time.Now().Add(time.Minute)); err == nil {
		t.Fatal("AutoTimeoutUser on a cancelled context gave no error")
	}
}

// A cancelled request writes nothing and says so, on every path the lockdown gate sits in.
func TestLockdownGatedInserts_CancelledContextFails(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := database.CreateUserWithSession(ctx, "cancelled1", "hash", 4, "tokenhash-cancelled", "dev", "127.0.0.1"); err == nil {
		t.Error("CreateUserWithSession on a cancelled context gave no error")
	}
	if _, err := database.CreatePendingUser(ctx, "cancelled2", "hash", 4, 10); err == nil {
		t.Error("CreatePendingUser on a cancelled context gave no error")
	}
	if _, err := database.ListModeratorIDs(ctx, 10); err == nil {
		t.Error("ListModeratorIDs on a cancelled context gave no error")
	}
}
