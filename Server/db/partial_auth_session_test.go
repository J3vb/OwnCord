package db_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// claimFixture is a user with one live login challenge under "claim-challenge".
func claimFixture(t *testing.T) (context.Context, *db.DB, int64) {
	t.Helper()
	ctx := context.Background()
	database, uid := secondFactorTestDB(t)
	mustDo(t, "UpsertPartialAuth", database.UpsertPartialAuth(ctx, "claim-challenge", uid, "desktop", "203.0.113.9", 0, time.Now().Add(10*time.Minute)))
	return ctx, database, uid
}

func assertChallengeKept(ctx context.Context, t *testing.T, database *db.DB) {
	t.Helper()
	if _, _, _, _, _, found, err := database.GetPartialAuth(ctx, "claim-challenge"); err != nil || !found {
		t.Fatalf("challenge after an unfinished claim: found %v, err %v; want kept", found, err)
	}
}

func TestClaimPartialAuthSession_IssuesSessionAndSpendsChallenge(t *testing.T) {
	t.Parallel()
	ctx, database, uid := claimFixture(t)

	userID, device, ip, found, err := database.ClaimPartialAuthSession(ctx, "claim-challenge", "claim-session", time.Now())
	if err != nil || !found {
		t.Fatalf("ClaimPartialAuthSession: found %v, err %v", found, err)
	}
	if userID != uid || device != "desktop" || ip != "203.0.113.9" {
		t.Fatalf("claim = %d/%s/%s, want %d/desktop/203.0.113.9", userID, device, ip, uid)
	}
	sess, err := database.GetSessionByTokenHash(ctx, "claim-session")
	if err != nil || sess == nil || sess.UserID != uid {
		t.Fatalf("session after the claim = %+v, err %v; want one for user %d", sess, err, uid)
	}
	if _, _, _, _, _, found, err := database.GetPartialAuth(ctx, "claim-challenge"); err != nil || found {
		t.Fatalf("challenge after the claim: found %v, err %v; want spent", found, err)
	}
	// A spent challenge completes nothing a second time.
	if _, _, _, found, err := database.ClaimPartialAuthSession(ctx, "claim-challenge", "claim-session-2", time.Now()); err != nil || found {
		t.Fatalf("second claim: found %v, err %v; want not found, nil", found, err)
	}
}

func TestClaimPartialAuthSession_GoneOrExpiredChallengeWritesNothing(t *testing.T) {
	t.Parallel()
	ctx, database, _ := claimFixture(t)

	if _, _, _, found, err := database.ClaimPartialAuthSession(ctx, "no-such-challenge", "gone-session", time.Now()); err != nil || found {
		t.Fatalf("claim of a missing challenge: found %v, err %v; want not found, nil", found, err)
	}
	if _, _, _, found, err := database.ClaimPartialAuthSession(ctx, "claim-challenge", "late-session", time.Now().Add(time.Hour)); err != nil || found {
		t.Fatalf("claim after expiry: found %v, err %v; want not found, nil", found, err)
	}
	for _, hash := range []string{"gone-session", "late-session"} {
		if sess, err := database.GetSessionByTokenHash(ctx, hash); err != nil || sess != nil {
			t.Fatalf("session %q = %+v, err %v; want none", hash, sess, err)
		}
	}
	assertChallengeKept(ctx, t, database)
}

// The claimed session counts against the per-user cap: the oldest session goes.
func TestClaimPartialAuthSession_EvictsOldestSessionAtCap(t *testing.T) {
	t.Parallel()
	ctx, database, uid := claimFixture(t)
	const sessionCap = 25
	for i := range sessionCap {
		if _, err := database.CreateSession(ctx, uid, fmt.Sprintf("cap-session-%d", i), "desktop", "203.0.113.9"); err != nil {
			t.Fatalf("CreateSession %d: %v", i, err)
		}
	}
	if _, err := database.ExecContext(ctx, "UPDATE sessions SET created_at = '2000-01-01 00:00:00' WHERE token = ?", "cap-session-0"); err != nil {
		t.Fatalf("age the first session: %v", err)
	}

	if _, _, _, found, err := database.ClaimPartialAuthSession(ctx, "claim-challenge", "claim-session", time.Now()); err != nil || !found {
		t.Fatalf("ClaimPartialAuthSession: found %v, err %v", found, err)
	}
	if sess, err := database.GetSessionByTokenHash(ctx, "cap-session-0"); err != nil || sess != nil {
		t.Fatalf("oldest session after the claim = %+v, err %v; want evicted", sess, err)
	}
	var n int
	if err := database.QueryRowContext(ctx, "SELECT COUNT(*) FROM sessions WHERE user_id = ?", uid).Scan(&n); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	if n != sessionCap {
		t.Fatalf("sessions after the claim = %d, want %d", n, sessionCap)
	}
	if sess, err := database.GetSessionByTokenHash(ctx, "claim-session"); err != nil || sess == nil {
		t.Fatalf("claimed session = %+v, err %v; want present", sess, err)
	}
}

// A session insert that fails rolls the whole claim back: the challenge is not spent.
func TestClaimPartialAuthSession_FailedInsertKeepsChallenge(t *testing.T) {
	t.Parallel()
	ctx, database, uid := claimFixture(t)
	// The session hash is already taken, so the insert violates the unique token.
	if _, err := database.CreateSession(ctx, uid, "taken-session", "desktop", "203.0.113.9"); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	if _, _, _, found, err := database.ClaimPartialAuthSession(ctx, "claim-challenge", "taken-session", time.Now()); err == nil || found {
		t.Fatalf("claim onto a taken session hash: found %v, err %v; want an error", found, err)
	}
	assertChallengeKept(ctx, t, database)
}

// A challenge whose stored expiry cannot be read is an error, and stays as it was.
func TestClaimPartialAuthSession_UnreadableExpiryKeepsChallenge(t *testing.T) {
	t.Parallel()
	ctx, database, _ := claimFixture(t)
	if _, err := database.ExecContext(ctx, "UPDATE partial_auth_challenges SET expires_at = 'not-a-time' WHERE token_hash = ?", "claim-challenge"); err != nil {
		t.Fatalf("corrupt the expiry: %v", err)
	}
	if _, _, _, found, err := database.ClaimPartialAuthSession(ctx, "claim-challenge", "claim-session", time.Now()); err == nil || found {
		t.Fatalf("claim with an unreadable expiry: found %v, err %v; want an error", found, err)
	}
	if sess, err := database.GetSessionByTokenHash(ctx, "claim-session"); err != nil || sess != nil {
		t.Fatalf("session after the failed claim = %+v, err %v; want none", sess, err)
	}
}

// A cancelled context fails the claim before it reads anything.
func TestClaimPartialAuthSession_CancelledContext(t *testing.T) {
	t.Parallel()
	_, database, _ := claimFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, _, found, err := database.ClaimPartialAuthSession(ctx, "claim-challenge", "claim-session", time.Now()); err == nil || found {
		t.Fatalf("claim on a cancelled context: found %v, err %v; want an error", found, err)
	}
	assertChallengeKept(context.Background(), t, database)
}
