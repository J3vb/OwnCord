package db_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func approverFixture(t *testing.T) (*db.DB, db.ApprovedSession) {
	t.Helper()
	ctx := context.Background()
	database := testdb.Open(t)
	uid, err := database.CreateUser(ctx, "approver", "hash-1", 4)
	mustDo(t, "CreateUser", err)
	sid, err := database.CreateSession(ctx, uid, "tok-approver", "laptop", "10.0.0.1")
	mustDo(t, "CreateSession", err)
	return database, db.ApprovedSession{
		UserID: uid, ApproverSessionID: sid, PasswordHash: "hash-1", TokenHash: "tok-new", Device: "phone", IP: "10.0.0.2",
	}
}

func sessionIDsOf(t *testing.T, database *db.DB, uid int64) map[int64]bool {
	t.Helper()
	sessions, err := database.ListUserSessions(context.Background(), uid)
	mustDo(t, "ListUserSessions", err)
	ids := make(map[int64]bool, len(sessions))
	for _, s := range sessions {
		ids[s.ID] = true
	}
	return ids
}

func TestCreateSessionForApprover_Refusals(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		change string
		want   error
	}{
		{"approver signed out", `DELETE FROM sessions WHERE token = 'tok-approver'`, db.ErrCredentialsChanged},
		{"approver expired", `UPDATE sessions SET expires_at = '2020-01-01T00:00:00Z'`, db.ErrCredentialsChanged},
		{"password changed", `UPDATE users SET password = 'hash-2'`, db.ErrCredentialsChanged},
		{"second factor enrolled", `UPDATE users SET totp_secret = 'sealed'`, db.ErrCredentialsChanged},
		{"banned", `UPDATE users SET banned = 1`, db.ErrCredentialsChanged},
		{"banned until later", `UPDATE users SET banned = 1, ban_expires = '2999-01-01 00:00:00'`, db.ErrCredentialsChanged},
		{"erasure queued", `INSERT INTO erasure_jobs (user_id, state) SELECT id, 'queued' FROM users WHERE username = 'approver'`, db.ErrAccountErasing},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			database, in := approverFixture(t)
			_, err := database.ExecContext(ctx, tc.change)
			mustDo(t, "change", err)
			before := len(sessionIDsOf(t, database, in.UserID))
			if _, err := database.CreateSessionForApprover(ctx, in); !errors.Is(err, tc.want) {
				t.Fatalf("CreateSessionForApprover = %v, want %v", err, tc.want)
			}
			if after := len(sessionIDsOf(t, database, in.UserID)); after != before {
				t.Fatalf("sessions = %d, want the %d from before", after, before)
			}
		})
	}

	t.Run("another account's session", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		database, in := approverFixture(t)
		other, err := database.CreateUser(ctx, "other", "hash-1", 4)
		mustDo(t, "CreateUser", err)
		in.UserID = other
		if _, err := database.CreateSessionForApprover(ctx, in); !errors.Is(err, db.ErrCredentialsChanged) {
			t.Fatalf("CreateSessionForApprover = %v, want ErrCredentialsChanged", err)
		}
	})
}

func TestCreateSessionForApprover_StoresAnUnseenSession(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database, in := approverFixture(t)
	secret := "sealed"
	mustDo(t, "UpdateUserTOTPSecret", database.UpdateUserTOTPSecret(ctx, in.UserID, &secret))
	_, err := database.ExecContext(ctx, `UPDATE users SET banned = 1, ban_expires = '2020-01-01 00:00:00'`)
	mustDo(t, "lapsed ban", err)
	in.TOTPSecret = &secret
	id, err := database.CreateSessionForApprover(ctx, in)
	mustDo(t, "CreateSessionForApprover", err)
	got, err := database.GetSessionByTokenHash(ctx, "tok-new")
	mustDo(t, "GetSessionByTokenHash", err)
	if got == nil || got.ID != id || got.UserID != in.UserID || got.Device != "phone" || got.IP != "10.0.0.2" || !got.Unseen {
		t.Fatalf("stored session = %+v", got)
	}
}

// The cap drops the oldest session, but never the one that approved the new device.
func TestCreateSessionForApprover_CapKeepsTheApprover(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database, in := approverFixture(t)
	var second int64
	for i := range 24 {
		id, err := database.CreateSession(ctx, in.UserID, fmt.Sprintf("tok-%d", i), "d", "ip")
		mustDo(t, "CreateSession", err)
		_, err = database.ExecContext(ctx, `UPDATE sessions SET created_at = ? WHERE id = ?`, fmt.Sprintf("2026-01-01T00:00:%02dZ", i+1), id)
		mustDo(t, "age session", err)
		if i == 0 {
			second = id
		}
	}
	_, err := database.ExecContext(ctx, `UPDATE sessions SET created_at = '2025-01-01T00:00:00Z' WHERE id = ?`, in.ApproverSessionID)
	mustDo(t, "age approver", err)

	id, err := database.CreateSessionForApprover(ctx, in)
	mustDo(t, "CreateSessionForApprover", err)
	ids := sessionIDsOf(t, database, in.UserID)
	if len(ids) != 25 || !ids[id] || !ids[in.ApproverSessionID] || ids[second] {
		t.Fatalf("sessions = %d, new %v, approver %v, next oldest %v; want 25 with only the next oldest gone",
			len(ids), ids[id], ids[in.ApproverSessionID], ids[second])
	}
}

func TestCreateSessionForApprover_Replace(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database, in := approverFixture(t)
	first, err := database.CreateSessionForApprover(ctx, in)
	mustDo(t, "first", err)
	in.TokenHash, in.ReplaceSessionID = "tok-again", first
	second, err := database.CreateSessionForApprover(ctx, in)
	mustDo(t, "second", err)
	if ids := sessionIDsOf(t, database, in.UserID); len(ids) != 2 || ids[first] || !ids[second] {
		t.Fatalf("sessions after a replace = %v, want the approver and %d", ids, second)
	}

	// The owner signed the new device out: collecting again must not bring it back.
	in.TokenHash = "tok-third"
	if _, err := database.CreateSessionForApprover(ctx, in); !errors.Is(err, db.ErrCredentialsChanged) {
		t.Fatalf("replace of a session that is gone = %v, want ErrCredentialsChanged", err)
	}

	// A refused replace still removes the session nobody received the token of.
	mustDo(t, "sign the approver out", database.DeleteSession(ctx, "tok-approver"))
	in.ReplaceSessionID = second
	if _, err := database.CreateSessionForApprover(ctx, in); !errors.Is(err, db.ErrCredentialsChanged) {
		t.Fatalf("replace without the approver = %v, want ErrCredentialsChanged", err)
	}
	if ids := sessionIDsOf(t, database, in.UserID); len(ids) != 0 {
		t.Fatalf("sessions = %v, want none", ids)
	}
}
