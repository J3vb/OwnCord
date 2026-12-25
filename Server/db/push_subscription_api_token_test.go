package db_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/dbtime"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// A subscription an API token registered ends with that token, and the account-wide sign-outs
// (every token revoked, sign out everywhere, a recovery) leave no subscription that has neither a
// session nor a live token behind.

type pushTokenFixture struct {
	database *db.DB
	session  int64
	tokenID  int64
	token    string
}

func newPushTokenFixture(t *testing.T) *pushTokenFixture {
	t.Helper()
	ctx := context.Background()
	database := testdb.Open(t)
	seedPushUser(t, database, 1)
	session, err := database.CreateSession(ctx, 1, "sess-hash", "phone", "127.0.0.1")
	mustDo(t, "CreateSession", err)
	tokenID, err := database.CreateAPIToken(ctx, 1, "token-hash", "bot", nil)
	mustDo(t, "CreateAPIToken", err)
	return &pushTokenFixture{database: database, session: session, tokenID: tokenID, token: "token-hash"}
}

// byToken registers endpoint the way a request authenticated by the fixture's API token does.
func (f *pushTokenFixture) byToken(t *testing.T, endpoint string) int64 {
	t.Helper()
	id, err := f.database.UpsertPushSubscription(context.Background(), 1, nil, f.token, endpoint, "p", "a", "d", "k", 10)
	mustDo(t, "UpsertPushSubscription (token)", err)
	return id
}

func (f *pushTokenFixture) bySession(t *testing.T, endpoint string) int64 {
	t.Helper()
	id, err := f.database.UpsertPushSubscription(context.Background(), 1, &f.session, "", endpoint, "p", "a", "d", "k", 10)
	mustDo(t, "UpsertPushSubscription (session)", err)
	return id
}

// unboundRow registers endpoint with neither a session nor a token, as rows written before
// either was recorded are.
func (f *pushTokenFixture) unboundRow(t *testing.T, endpoint string) int64 {
	t.Helper()
	id, err := f.database.UpsertPushSubscription(context.Background(), 1, nil, "", endpoint, "p", "a", "d", "k", 10)
	mustDo(t, "UpsertPushSubscription (unbound)", err)
	return id
}

func TestPushSubscription_TokenRowsEndWithAccountSignOuts(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	cases := []struct {
		name string
		end  func(t *testing.T, f *pushTokenFixture)
	}{
		{"this token revoked", func(t *testing.T, f *pushTokenFixture) {
			_, err := f.database.RevokeAPIToken(ctx, f.tokenID)
			mustDo(t, "RevokeAPIToken", err)
		}},
		{"this token revoked by its owner", func(t *testing.T, f *pushTokenFixture) {
			_, err := f.database.RevokeOwnAPIToken(ctx, 1, f.tokenID)
			mustDo(t, "RevokeOwnAPIToken", err)
		}},
		{"this token revoked by label", func(t *testing.T, f *pushTokenFixture) {
			_, err := f.database.RevokeAPITokenByLabel(ctx, "bot")
			mustDo(t, "RevokeAPITokenByLabel", err)
		}},
		{"every token revoked", func(t *testing.T, f *pushTokenFixture) {
			_, err := f.database.RevokeUserAPITokens(ctx, 1)
			mustDo(t, "RevokeUserAPITokens", err)
		}},
		{"sign out everywhere", func(t *testing.T, f *pushTokenFixture) {
			_, _, err := f.database.SignOutEverywhere(ctx, 1)
			mustDo(t, "SignOutEverywhere", err)
		}},
		{"recovery kit redeemed", func(t *testing.T, f *pushTokenFixture) {
			mustDo(t, "UpsertRecoveryKit", f.database.UpsertRecoveryKit(ctx, 1, "verifier"))
			_, err := f.database.RedeemRecoveryKit(ctx, 1, "verifier", "new-hash", "recovery_kit_used", "test")
			mustDo(t, "RedeemRecoveryKit", err)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f := newPushTokenFixture(t)
			id := f.byToken(t, "https://push.example/token")
			tc.end(t, f)
			if n := countPushRows(t, f.database, id); n != 0 {
				t.Fatalf("the token's subscription survived (%d rows)", n)
			}
		})
	}
}

// A token re-registering an endpoint a session registered keeps the session link: ending the
// session still ends the subscription.
func TestPushSubscription_TokenResubscribeKeepsTheSession(t *testing.T) {
	t.Parallel()
	f := newPushTokenFixture(t)
	id := f.bySession(t, "https://push.example/shared")
	if again := f.byToken(t, "https://push.example/shared"); again != id {
		t.Fatalf("re-subscribe id = %d, want the same row %d", again, id)
	}
	mustDo(t, "DeleteSession", f.database.DeleteSession(context.Background(), "sess-hash"))
	if n := countPushRows(t, f.database, id); n != 0 {
		t.Fatalf("the session's subscription remains after the session ended (%d rows)", n)
	}
}

// A subscription with neither a session nor a token (written before either was recorded) goes
// wherever every token of the account is revoked. Revoking the tokens alone keeps a session's
// subscription.
func TestPushSubscription_UnboundRowsEndWhenEveryTokenIsRevoked(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	cases := []struct {
		name        string
		keepSession bool
		end         func(t *testing.T, f *pushTokenFixture)
	}{
		{"every token revoked", true, func(t *testing.T, f *pushTokenFixture) {
			_, err := f.database.RevokeUserAPITokens(ctx, 1)
			mustDo(t, "RevokeUserAPITokens", err)
		}},
		{"sign out everywhere", false, func(t *testing.T, f *pushTokenFixture) {
			_, _, err := f.database.SignOutEverywhere(ctx, 1)
			mustDo(t, "SignOutEverywhere", err)
		}},
		{"recovery kit redeemed", false, func(t *testing.T, f *pushTokenFixture) {
			mustDo(t, "UpsertRecoveryKit", f.database.UpsertRecoveryKit(ctx, 1, "verifier"))
			_, err := f.database.RedeemRecoveryKit(ctx, 1, "verifier", "new-hash", "recovery_kit_used", "test")
			mustDo(t, "RedeemRecoveryKit", err)
		}},
		{"owner-issued recovery redeemed", false, func(t *testing.T, f *pushTokenFixture) {
			mustDo(t, "UpsertRecoveryAssist", f.database.UpsertRecoveryAssist(ctx, 1, "verifier", 1, "voice_call", time.Now().Add(time.Hour)))
			_, err := f.database.RedeemRecoveryAssist(ctx, 1, "verifier", "new-hash", "recovery_assist_used", "test")
			mustDo(t, "RedeemRecoveryAssist", err)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f := newPushTokenFixture(t)
			unbound := f.unboundRow(t, "https://push.example/old")
			kept := f.bySession(t, "https://push.example/session")
			tc.end(t, f)
			if n := countPushRows(t, f.database, unbound); n != 0 {
				t.Errorf("a subscription with no session or token survived (%d rows)", n)
			}
			if tc.keepSession {
				if n := countPushRows(t, f.database, kept); n != 1 {
					t.Errorf("the session's subscription was deleted (%d rows)", n)
				}
			}
		})
	}
}

// A revoked or unknown token registers nothing.
func TestPushSubscription_RevokedTokenRegistersNothing(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newPushTokenFixture(t)
	_, err := f.database.RevokeAPIToken(ctx, f.tokenID)
	mustDo(t, "RevokeAPIToken", err)
	for _, hash := range []string{f.token, "no-such-token"} {
		if _, err := f.database.UpsertPushSubscription(ctx, 1, nil, hash, "https://push.example/x", "p", "a", "d", "k", 10); !errors.Is(err, db.ErrNotFound) {
			t.Errorf("UpsertPushSubscription with token %q = %v, want ErrNotFound", hash, err)
		}
	}
	subs, err := f.database.ListPushSubscriptions(ctx, 1, "k")
	mustDo(t, "ListPushSubscriptions", err)
	if len(subs) != 0 {
		t.Fatalf("subscriptions after refused registrations = %d, want 0", len(subs))
	}
}

// Once its token has expired a subscription is no longer dispatched to, and the sweep removes it.
func TestPushSubscription_ExpiredTokenRowIsSkippedAndSwept(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newPushTokenFixture(t)
	id := f.byToken(t, "https://push.example/token")
	kept := f.bySession(t, "https://push.example/session")
	if _, err := f.database.ExecContext(ctx, `UPDATE api_tokens SET expires_at = ? WHERE id = ?`,
		time.Now().Add(-time.Minute).UTC().Format(dbtime.ISOLayout), f.tokenID); err != nil {
		t.Fatalf("expire token: %v", err)
	}
	targets, err := f.database.ListPushSubscriptionsForDispatch(ctx, []int64{1}, "k")
	mustDo(t, "ListPushSubscriptionsForDispatch", err)
	if len(targets) != 1 || targets[0].ID != kept {
		t.Fatalf("dispatch targets = %+v, want only the session's subscription %d", targets, kept)
	}
	if _, err := f.database.SweepPushSubscriptions(ctx, time.Now().Add(-time.Hour), "k"); err != nil {
		t.Fatalf("SweepPushSubscriptions: %v", err)
	}
	if n := countPushRows(t, f.database, id); n != 0 {
		t.Errorf("the expired token's subscription survived the sweep (%d rows)", n)
	}
	if n := countPushRows(t, f.database, kept); n != 1 {
		t.Errorf("the sweep removed the session's subscription (%d rows)", n)
	}
}
