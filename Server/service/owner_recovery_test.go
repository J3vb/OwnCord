package service

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// newOwnerRecoveryFixture is a migrated database with an owner who has two-factor sign-in, two sessions and a
// member ranked below, so the tests can tell the two accounts apart.
func newOwnerRecoveryFixture(t *testing.T) (*db.DB, *db.User, *db.User) {
	t.Helper()
	ctx := context.Background()
	database := newTestDB(t)
	hash, err := auth.HashPassword(kitPassword)
	mustDo(t, "HashPassword", err)
	oid := mustCreateUser(t, database, "TheOwner", hash, int(permissions.OwnerRoleID))
	secret, _ := auth.GenerateTOTPSecret()
	enc, err := auth.EncryptTOTPSecret(make([]byte, 32), secret)
	mustDo(t, "EncryptTOTPSecret", err)
	mustDo(t, "UpdateUserTOTPSecret", database.UpdateUserTOTPSecret(ctx, oid, &enc))
	for _, dev := range []string{"laptop", "phone"} {
		mustCreateSession(t, database, oid, "tok-owner-"+dev, dev, "10.0.0.1")
	}
	mid := mustCreateUser(t, database, "member", hash, 4)
	return database, mustGetUserByID(t, database, oid), mustGetUserByID(t, database, mid)
}

func TestOwnerRecovery_IssuesAnAuditedCredentialThatSignsTheOwnerIn(t *testing.T) {
	ctx := context.Background()
	database, owner, _ := newOwnerRecoveryFixture(t)
	// Five failed attempts persisted a recovery lockout on the owner's account before the server stopped.
	lockKey := newRecoveryAttempt(RecoverInput{Username: owner.Username}).userLock
	mustDo(t, "UpsertLockout", database.UpsertLockout(ctx, lockKey, time.Now().Add(15*time.Minute)))

	issue, err := NewOwnerRecoveryService(database).Issue(ctx, "")
	mustDo(t, "Issue", err)
	if issue.Username != owner.Username || issue.Verification != OwnerRecoveryVerification {
		t.Fatalf("issue = %+v, want the owner's account with the host_shell verification", issue)
	}
	expires, err := time.Parse(time.RFC3339, issue.ExpiresAt)
	if err != nil || time.Until(expires) > OwnerRecoveryTTL || time.Until(expires) < OwnerRecoveryTTL-time.Minute {
		t.Fatalf("expires_at = %q (%v), want an hour out", issue.ExpiresAt, err)
	}
	canonical, kind := auth.NormalizeRecoverySecret(issue.Credential)
	if kind != auth.RecoverySecretAssist {
		t.Fatalf("credential kind = %v, want the owner-issued shape", kind)
	}
	stored, _ := database.GetRecoveryAssist(ctx, owner.ID)
	if stored == nil || !strings.HasPrefix(stored.Verifier, "$argon2id$") || strings.Contains(stored.Verifier, canonical) ||
		stored.IssuedBy != owner.ID || stored.Verification != OwnerRecoveryVerification {
		t.Fatalf("stored credential = %+v, want an argon2id verifier issued by the owner", stored)
	}
	var actor, target int64
	var detail string
	mustDo(t, "read audit", database.QueryRowContext(ctx,
		`SELECT actor_id, target_id, detail FROM audit_log WHERE action = 'owner_recovery_issued'`).Scan(&actor, &target, &detail))
	if actor != owner.ID || target != owner.ID || !strings.Contains(detail, OwnerRecoveryVerification) {
		t.Fatalf("audit row = (%d, %d, %q), want the owner on both sides with the verification", actor, target, detail)
	}
	for _, leak := range []string{issue.Credential, canonical, stored.Verifier} {
		if strings.Contains(detail, leak) {
			t.Fatal("the audit row carries recovery material")
		}
	}

	// The next start loads persisted lockouts; the issuance dropped the owner's, so the credential redeems,
	// without the second factor, and ends both old sessions.
	limiter := auth.NewPersistentRateLimiter(database)
	if limiter.IsLockedOut(lockKey) {
		t.Fatal("the owner's recovery lockout survived the issuance")
	}
	svc := NewAuthService(database, limiter, make([]byte, 32), nil)
	res, err := recoverWith(svc, owner.Username, issue.Credential, "203.0.113.9")
	mustDo(t, "recover with the offline credential", err)
	if res.Token == "" || res.Requires2FA {
		t.Fatalf("recovery result = %+v, want a session without a 2FA challenge", res)
	}
	if sessions, _ := database.ListUserSessions(ctx, owner.ID); len(sessions) != 1 {
		t.Fatalf("sessions after recovery = %d, want only the fresh one", len(sessions))
	}
	if _, err := recoverWith(svc, owner.Username, issue.Credential, "203.0.113.10"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("replayed credential = %v, want the uniform refusal", err)
	}
	// The redemption names the command line, not help from an owner.
	var used, assisted int
	mustDo(t, "count used", database.QueryRowContext(ctx,
		`SELECT (SELECT COUNT(*) FROM audit_log WHERE action = 'owner_recovery_used' AND actor_id = ?),
		        (SELECT COUNT(*) FROM audit_log WHERE action = 'recovery_assist_used')`, owner.ID).Scan(&used, &assisted))
	if used != 1 || assisted != 0 {
		t.Fatalf("redemption audit rows = %d owner_recovery_used, %d recovery_assist_used; want 1 and 0", used, assisted)
	}
}

func TestOwnerRecovery_DefaultPicksAnOwnerWhoCanSignIn(t *testing.T) {
	t.Run("the only owner is banned", func(t *testing.T) {
		database, owner, _ := newOwnerRecoveryFixture(t)
		mustCreateUser(t, database, "admin", "hash", 2)
		mustDo(t, "BanUser", database.BanUser(context.Background(), owner.ID, "test", nil))
		if _, err := NewOwnerRecoveryService(database).Issue(context.Background(), ""); !errors.Is(err, ErrOwnerRecoveryNoUsableOwner) {
			t.Fatalf("Issue with the only owner banned = %v, want the no-usable-owner refusal", err)
		}
		requireNoOfflineIssuance(t, database)
	})
	t.Run("a second owner when the first is banned", func(t *testing.T) {
		database, owner, _ := newOwnerRecoveryFixture(t)
		second := mustCreateUser(t, database, "SecondOwner", "hash", int(permissions.OwnerRoleID))
		mustDo(t, "BanUser", database.BanUser(context.Background(), owner.ID, "test", nil))
		issue, err := NewOwnerRecoveryService(database).Issue(context.Background(), "")
		mustDo(t, "Issue", err)
		if issue.Username != "SecondOwner" {
			t.Fatalf("issued to %q, want the owner who can sign in", issue.Username)
		}
		if a, _ := database.GetRecoveryAssist(context.Background(), second); a == nil {
			t.Fatal("no credential stored for the second owner")
		}
	})
}

func TestOwnerRecovery_ANewIssuanceReplacesTheLastOne(t *testing.T) {
	ctx := context.Background()
	database, owner, _ := newOwnerRecoveryFixture(t)
	svc := NewOwnerRecoveryService(database)
	first, err := svc.Issue(ctx, "")
	mustDo(t, "first Issue", err)
	second, err := svc.Issue(ctx, owner.Username)
	mustDo(t, "second Issue", err)

	authSvc := NewAuthService(database, auth.NewRateLimiter(), make([]byte, 32), nil)
	if _, err := recoverWith(authSvc, owner.Username, first.Credential, "203.0.113.11"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("the replaced credential = %v, want the uniform refusal", err)
	}
	if _, err := recoverWith(authSvc, owner.Username, second.Credential, "203.0.113.12"); err != nil {
		t.Fatalf("the latest credential = %v, want it to redeem", err)
	}
}

func TestOwnerRecovery_ExpiresAfterAnHour(t *testing.T) {
	ctx := context.Background()
	database, owner, _ := newOwnerRecoveryFixture(t)
	svc := NewOwnerRecoveryService(database)
	svc.now = func() time.Time { return time.Now().Add(-OwnerRecoveryTTL - time.Second) }
	issue, err := svc.Issue(ctx, "")
	mustDo(t, "Issue", err)
	authSvc := NewAuthService(database, auth.NewRateLimiter(), make([]byte, 32), nil)
	if _, err := recoverWith(authSvc, owner.Username, issue.Credential, "203.0.113.13"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("an expired credential = %v, want the uniform refusal", err)
	}
}

func TestOwnerRecovery_IsOnlyForAnOwnerWhoCanSignIn(t *testing.T) {
	t.Run("a member below the owner", func(t *testing.T) {
		database, _, member := newOwnerRecoveryFixture(t)
		if _, err := NewOwnerRecoveryService(database).Issue(context.Background(), member.Username); !errors.Is(err, ErrOwnerRecoveryNotOwner) {
			t.Fatalf("Issue(member) = %v, want the not-owner refusal", err)
		}
		requireNoOfflineIssuance(t, database)
	})
	t.Run("an unknown name", func(t *testing.T) {
		database, _, _ := newOwnerRecoveryFixture(t)
		if _, err := NewOwnerRecoveryService(database).Issue(context.Background(), "nobody"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("Issue(nobody) = %v, want not found", err)
		}
		requireNoOfflineIssuance(t, database)
	})
	t.Run("a server before setup", func(t *testing.T) {
		database := newTestDB(t)
		if _, err := NewOwnerRecoveryService(database).Issue(context.Background(), ""); !errors.Is(err, ErrOwnerRecoveryNoOwner) {
			t.Fatalf("Issue on an empty server = %v, want the no-owner refusal", err)
		}
		requireNoOfflineIssuance(t, database)
	})
	t.Run("a banned owner named directly", func(t *testing.T) {
		database, owner, _ := newOwnerRecoveryFixture(t)
		mustDo(t, "BanUser", database.BanUser(context.Background(), owner.ID, "test", nil))
		if _, err := NewOwnerRecoveryService(database).Issue(context.Background(), owner.Username); !errors.Is(err, ErrOwnerRecoveryUnusable) {
			t.Fatalf("Issue(banned owner) = %v, want the unusable refusal", err)
		}
		requireNoOfflineIssuance(t, database)
	})
}

func TestOwnerRecovery_AFailedAuditStoresNoCredential(t *testing.T) {
	ctx := context.Background()
	database, owner, _ := newOwnerRecoveryFixture(t)
	lockKey := newRecoveryAttempt(RecoverInput{Username: owner.Username}).userLock
	mustDo(t, "UpsertLockout", database.UpsertLockout(ctx, lockKey, time.Now().Add(15*time.Minute)))
	if _, err := database.ExecContext(ctx,
		"CREATE TRIGGER fault_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(FAIL, 'injected fault'); END"); err != nil {
		t.Fatalf("install fault: %v", err)
	}
	issue, err := NewOwnerRecoveryService(database).Issue(ctx, "")
	if err == nil || issue != nil {
		t.Fatalf("Issue through a failing audit write = %+v, %v; want an error and no credential", issue, err)
	}
	if a, _ := database.GetRecoveryAssist(ctx, owner.ID); a != nil {
		t.Fatalf("a credential was stored without its audit row: %+v", a)
	}
	if keys, _, _ := database.LoadActiveLockouts(ctx); len(keys) != 1 || keys[0] != lockKey {
		t.Fatalf("lockouts after the failed issuance = %v, want the owner's kept", keys)
	}
}

func TestOpenOwnerRecovery_RefusesADatabaseTheNextStartWouldChange(t *testing.T) {
	seed := func(t *testing.T) string {
		t.Helper()
		path := filepath.Join(t.TempDir(), "chatserver.db")
		database, err := db.Open(path)
		mustDo(t, "Open", err)
		mustDo(t, "Migrate", db.Migrate(database))
		mustCreateUser(t, database, "boss", "hash", int(permissions.OwnerRoleID))
		mustDo(t, "Close", database.Close())
		return path
	}

	t.Run("a migrated database opens and issues", func(t *testing.T) {
		svc, closeDB, err := OpenOwnerRecovery(seed(t))
		mustDo(t, "OpenOwnerRecovery", err)
		defer closeDB()
		if issue, err := svc.Issue(context.Background(), ""); err != nil || issue.Username != "boss" {
			t.Fatalf("Issue = %+v, %v; want the owner's credential", issue, err)
		}
	})
	t.Run("a staged restore", func(t *testing.T) {
		path := seed(t)
		mustDo(t, "write marker", os.WriteFile(path+".restore-pending.json", []byte("{}"), 0o600))
		if _, _, err := OpenOwnerRecovery(path); !errors.Is(err, ErrOwnerRecoveryRestorePending) {
			t.Fatalf("OpenOwnerRecovery = %v, want the restore refusal", err)
		}
	})
	t.Run("a database this version has not migrated", func(t *testing.T) {
		path := seed(t)
		database, err := db.Open(path)
		mustDo(t, "Open", err)
		_, err = database.ExecContext(context.Background(),
			`DELETE FROM schema_versions WHERE version = (SELECT MAX(version) FROM schema_versions)`)
		mustDo(t, "drop the last migration", err)
		mustDo(t, "Close", database.Close())
		if _, _, err := OpenOwnerRecovery(path); !errors.Is(err, ErrOwnerRecoveryMigrationsPending) {
			t.Fatalf("OpenOwnerRecovery = %v, want the migration refusal", err)
		}
	})
}

func requireNoOfflineIssuance(t *testing.T, database *db.DB) {
	t.Helper()
	var n int
	mustDo(t, "count", database.QueryRowContext(context.Background(),
		`SELECT (SELECT COUNT(*) FROM recovery_assists) + (SELECT COUNT(*) FROM audit_log WHERE action = 'owner_recovery_issued')`).Scan(&n))
	if n != 0 {
		t.Fatalf("a refused issuance left %d credential or audit rows", n)
	}
}
