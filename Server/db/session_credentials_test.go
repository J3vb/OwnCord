package db_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// A sign-in's session is written only while the account holds the password hash and
// second-factor secret it checked; a mismatch and a queued erasure answer distinct errors.
func TestCreateSessionForCredentials(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)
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
	database := openMigratedMemory(t)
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
