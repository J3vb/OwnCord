package db_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// A sign-in's session is written only while the account holds the password hash and
// second-factor secret it checked; a mismatch and a queued erasure answer distinct errors.
func TestCreateSessionForCredentials(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "cred-session", "hash-1", 4)
	mustDo(t, "CreateUser", err)
	secret := "sealed-secret"

	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-a", "d", "ip", "hash-1", nil); err != nil {
		t.Fatalf("matching credentials: %v", err)
	}
	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-b", "d", "ip", "hash-0", nil); !errors.Is(err, db.ErrCredentialsChanged) {
		t.Fatalf("other password hash = %v, want ErrCredentialsChanged", err)
	}
	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-c", "d", "ip", "hash-1", &secret); !errors.Is(err, db.ErrCredentialsChanged) {
		t.Fatalf("second factor expected but none held = %v, want ErrCredentialsChanged", err)
	}
	mustDo(t, "UpdateUserTOTPSecret", database.UpdateUserTOTPSecret(ctx, uid, &secret))
	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-d", "d", "ip", "hash-1", nil); !errors.Is(err, db.ErrCredentialsChanged) {
		t.Fatalf("second factor enrolled since the check = %v, want ErrCredentialsChanged", err)
	}
	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-e", "d", "ip", "hash-1", &secret); err != nil {
		t.Fatalf("matching credentials with a second factor: %v", err)
	}
	if _, err := database.ExecContext(ctx, `INSERT INTO erasure_jobs (user_id, state) VALUES (?, 'queued')`, uid); err != nil {
		t.Fatalf("queue erasure: %v", err)
	}
	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-f", "d", "ip", "hash-1", &secret); !errors.Is(err, db.ErrAccountErasing) {
		t.Fatalf("queued erasure = %v, want ErrAccountErasing", err)
	}

	sessions, err := database.ListUserSessions(ctx, uid)
	mustDo(t, "ListUserSessions", err)
	if len(sessions) != 2 {
		t.Fatalf("sessions stored = %d, want 2", len(sessions))
	}
}

// A sign-in's second-factor challenge is written only while the account holds what it checked.
func TestInsertPartialAuthForCredentials(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "cred-challenge", "hash-1", 4)
	mustDo(t, "CreateUser", err)
	secret := "sealed-secret"
	mustDo(t, "UpdateUserTOTPSecret", database.UpdateUserTOTPSecret(ctx, uid, &secret))
	other := "other-secret"
	expires := time.Now().Add(time.Minute)

	cases := []struct {
		token  string
		hash   string
		secret *string
		want   bool
	}{
		{"c-match", "hash-1", &secret, true},
		{"c-old-password", "hash-0", &secret, false},
		{"c-other-secret", "hash-1", &other, false},
		{"c-no-secret", "hash-1", nil, false},
	}
	for _, tc := range cases {
		inserted, err := database.InsertPartialAuthForCredentials(ctx, tc.token, uid, "d", "ip", expires, tc.hash, tc.secret)
		mustDo(t, "InsertPartialAuthForCredentials", err)
		if inserted != tc.want {
			t.Errorf("%s: inserted = %v, want %v", tc.token, inserted, tc.want)
		}
		_, _, _, _, _, found, err := database.GetPartialAuth(ctx, tc.token)
		mustDo(t, "GetPartialAuth", err)
		if found != tc.want {
			t.Errorf("%s: challenge found = %v, want %v", tc.token, found, tc.want)
		}
	}
}

// A write that fails answers an error that is not a credentials mismatch, and stores nothing.
func TestCreateSessionForCredentials_WriteErrors(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "cred-session-err", "hash-1", 4)
	mustDo(t, "CreateUser", err)

	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-dup", "d", "ip", "hash-1", nil); err != nil {
		t.Fatalf("first session: %v", err)
	}
	if _, err := database.CreateSessionForCredentials(ctx, uid, "tok-dup", "d", "ip", "hash-1", nil); err == nil || errors.Is(err, db.ErrCredentialsChanged) {
		t.Fatalf("reused token = %v, want a write error", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := database.CreateSessionForCredentials(cancelled, uid, "tok-late", "d", "ip", "hash-1", nil); err == nil {
		t.Fatal("cancelled context: want an error")
	}

	sessions, err := database.ListUserSessions(ctx, uid)
	mustDo(t, "ListUserSessions", err)
	if len(sessions) != 1 {
		t.Fatalf("sessions stored = %d, want 1", len(sessions))
	}
}

// A challenge write that fails answers an error, never a quiet "not inserted".
func TestInsertPartialAuthForCredentials_WriteErrors(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "cred-challenge-err", "hash-1", 4)
	mustDo(t, "CreateUser", err)
	expires := time.Now().Add(time.Minute)

	inserted, err := database.InsertPartialAuthForCredentials(ctx, "c-dup", uid, "d", "ip", expires, "hash-1", nil)
	mustDo(t, "InsertPartialAuthForCredentials", err)
	if !inserted {
		t.Fatal("first challenge not inserted")
	}
	if inserted, err := database.InsertPartialAuthForCredentials(ctx, "c-dup", uid, "d", "ip", expires, "hash-1", nil); err == nil || inserted {
		t.Fatalf("reused token: inserted %v, err %v; want an error", inserted, err)
	}
}

// An account's first session is stored already seen.
func TestCreateFirstSession_StoredSeen(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "first-session", "hash-1", 4)
	mustDo(t, "CreateUser", err)

	id, err := database.CreateFirstSession(ctx, uid, "first-tok", "desktop", "203.0.113.4")
	mustDo(t, "CreateFirstSession", err)
	sessions, err := database.ListUserSessions(ctx, uid)
	mustDo(t, "ListUserSessions", err)
	if len(sessions) != 1 || sessions[0].ID != id {
		t.Fatalf("sessions = %+v, want the one with id %d", sessions, id)
	}
	if sessions[0].Unseen {
		t.Error("first session stored unseen, want seen")
	}
}

// Removing an account's pending second-factor challenges leaves other accounts' alone.
func TestDeleteUserPartialAuthChallenges(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "challenges-owner", "hash-1", 4)
	mustDo(t, "CreateUser", err)
	other, err := database.CreateUser(ctx, "challenges-other", "hash-2", 4)
	mustDo(t, "CreateUser", err)
	expires := time.Now().Add(time.Minute)
	mustDo(t, "UpsertPartialAuth", database.UpsertPartialAuth(ctx, "own-1", uid, "d", "ip", 0, expires))
	mustDo(t, "UpsertPartialAuth", database.UpsertPartialAuth(ctx, "own-2", uid, "d", "ip", 0, expires))
	mustDo(t, "UpsertPartialAuth", database.UpsertPartialAuth(ctx, "theirs", other, "d", "ip", 0, expires))

	mustDo(t, "DeleteUserPartialAuthChallenges", database.DeleteUserPartialAuthChallenges(ctx, uid))
	for token, want := range map[string]bool{"own-1": false, "own-2": false, "theirs": true} {
		_, _, _, _, _, found, err := database.GetPartialAuth(ctx, token)
		mustDo(t, "GetPartialAuth", err)
		if found != want {
			t.Errorf("%s: found = %v, want %v", token, found, want)
		}
	}
}

// Revoking an account's tokens under a cancelled context answers an error and revokes nothing.
func TestRevokeUserAPITokens_CancelledContext(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "revoke-cancelled", "hash-1", 4)
	mustDo(t, "CreateUser", err)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if n, err := database.RevokeUserAPITokens(cancelled, uid); err == nil || n != 0 {
		t.Fatalf("cancelled context: revoked %d, err %v; want an error", n, err)
	}
}
