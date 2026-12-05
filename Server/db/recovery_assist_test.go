package db_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

func seedRecoveringUser(t *testing.T, database *db.DB, name string) int64 {
	t.Helper()
	ctx := context.Background()
	uid := mustCreateUser(t, database, name, "oldhash", 4)
	for _, dev := range []string{"laptop", "phone"} {
		if _, err := database.CreateSession(ctx, uid, "tok-"+name+"-"+dev, dev, "10.0.0.1"); err != nil {
			t.Fatalf("CreateSession: %v", err)
		}
	}
	return uid
}

func TestRecoveryAssist_IssueReplacesAndRedeemConsumes(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedRecoveringUser(t, database, "assisted")
	if a, err := database.GetRecoveryAssist(ctx, uid); err != nil || a != nil {
		t.Fatalf("GetRecoveryAssist before issuance = %+v, %v; want nil", a, err)
	}
	mustDo(t, "UpsertRecoveryAssist", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$first", 1, "in_person", time.Now().Add(15*time.Minute)))
	a, _ := database.GetRecoveryAssist(ctx, uid)
	if a == nil || a.Verifier != "$argon2id$first" || a.IssuedBy != 1 || a.Verification != "in_person" || !a.Live(time.Now()) {
		t.Fatalf("credential = %+v, want the issued, live one", a)
	}
	// A second issuance replaces the first.
	mustDo(t, "UpsertRecoveryAssist (replace)", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$second", 1, "voice_call", time.Now().Add(15*time.Minute)))
	if a, _ = database.GetRecoveryAssist(ctx, uid); a == nil || a.Verifier != "$argon2id$second" || a.Verification != "voice_call" {
		t.Fatalf("credential after replacement = %+v", a)
	}

	revoked, err := database.RedeemRecoveryAssist(ctx, uid, "$argon2id$second", "newhash", "recovery_assist_used", "recovered")
	if err != nil || revoked != 2 {
		t.Fatalf("RedeemRecoveryAssist = %d, %v; want 2 sessions revoked", revoked, err)
	}
	if a, _ = database.GetRecoveryAssist(ctx, uid); a != nil {
		t.Fatalf("credential after redeem = %+v, want deleted", a)
	}
	u, _ := database.GetUserByID(ctx, uid)
	if u.PasswordHash != "newhash" {
		t.Errorf("password hash = %q, want the new one", u.PasswordHash)
	}
	if sessions, _ := database.ListUserSessions(ctx, uid); len(sessions) != 0 {
		t.Errorf("sessions after redeem = %d, want 0", len(sessions))
	}
	var audits int
	if err := database.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_log WHERE action = 'recovery_assist_used' AND actor_id = ?`, uid).Scan(&audits); err != nil || audits != 1 {
		t.Errorf("audit rows = %d, %v; want 1", audits, err)
	}
	// Single use: a replay finds nothing and changes nothing.
	if _, err := database.RedeemRecoveryAssist(ctx, uid, "$argon2id$second", "third", "recovery_assist_used", "again"); !errors.Is(err, db.ErrRecoveryAssistSpent) {
		t.Fatalf("replay = %v, want ErrRecoveryAssistSpent", err)
	}
	if u, _ = database.GetUserByID(ctx, uid); u.PasswordHash != "newhash" {
		t.Errorf("a refused redeem changed the password to %q", u.PasswordHash)
	}
}

func TestRedeemRecoveryAssist_RefusesAnExpiredCredential(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedRecoveringUser(t, database, "late")
	mustDo(t, "UpsertRecoveryAssist", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$v", 1, "in_person", time.Now().Add(-time.Minute)))
	if a, _ := database.GetRecoveryAssist(ctx, uid); a == nil || a.Live(time.Now()) {
		t.Fatalf("credential = %+v, want present but expired", a)
	}
	if _, err := database.RedeemRecoveryAssist(ctx, uid, "$argon2id$v", "newhash", "recovery_assist_used", "late"); !errors.Is(err, db.ErrRecoveryAssistSpent) {
		t.Fatalf("expired redeem = %v, want ErrRecoveryAssistSpent", err)
	}
	u, _ := database.GetUserByID(ctx, uid)
	if u.PasswordHash != "oldhash" {
		t.Errorf("password hash = %q, want unchanged", u.PasswordHash)
	}
	if sessions, _ := database.ListUserSessions(ctx, uid); len(sessions) != 2 {
		t.Errorf("sessions = %d, want both kept", len(sessions))
	}
}

// Data-lifecycle O8 axis A1 for the assisted path: a failure anywhere inside
// the redeem leaves the credential live, the password unchanged and the
// sessions in place (the restart-mid-flow case).
func TestRedeemRecoveryAssist_RollsBackAsAWhole(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedRecoveringUser(t, database, "unlucky")
	mustDo(t, "UpsertRecoveryAssist", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$v", 1, "in_person", time.Now().Add(15*time.Minute)))
	if _, err := database.ExecContext(ctx,
		"CREATE TRIGGER fault_delete_sessions BEFORE DELETE ON sessions BEGIN SELECT RAISE(FAIL, 'injected fault'); END"); err != nil {
		t.Fatalf("install fault: %v", err)
	}
	if _, err := database.RedeemRecoveryAssist(ctx, uid, "$argon2id$second", "newhash", "recovery_assist_used", "recovered"); err == nil {
		t.Fatal("redeem succeeded through an injected session-delete failure")
	}
	if a, _ := database.GetRecoveryAssist(ctx, uid); a == nil || !a.Live(time.Now()) {
		t.Errorf("credential = %+v, want still live", a)
	}
	u, _ := database.GetUserByID(ctx, uid)
	if u.PasswordHash != "oldhash" {
		t.Errorf("password hash = %q, want unchanged", u.PasswordHash)
	}
	if sessions, _ := database.ListUserSessions(ctx, uid); len(sessions) != 2 {
		t.Errorf("sessions = %d, want both kept", len(sessions))
	}
	var audits int
	_ = database.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_log WHERE action = 'recovery_assist_used'`).Scan(&audits)
	if audits != 0 {
		t.Errorf("audit rows = %d, want none from a rolled-back redeem", audits)
	}
}

func TestRedeemRecoveryKit_WithdrawsTheOutstandingCredential(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedRecoveringUser(t, database, "both")
	mustDo(t, "UpsertRecoveryKit", database.UpsertRecoveryKit(ctx, uid, "$argon2id$kit"))
	mustDo(t, "UpsertRecoveryAssist", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$assist", 1, "in_person", time.Now().Add(15*time.Minute)))
	if _, err := database.RedeemRecoveryKit(ctx, uid, "$argon2id$kit", "newhash", "recovery_kit_used", "by kit"); err != nil {
		t.Fatalf("RedeemRecoveryKit: %v", err)
	}
	if a, _ := database.GetRecoveryAssist(ctx, uid); a != nil {
		t.Fatalf("credential after a kit recovery = %+v, want withdrawn", a)
	}
}

func TestEraseAccount_PurgesTheRecoveryCredential(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	mustCreateUser(t, database, "owner", "hash", 1)
	uid, _ := database.CreateUser(ctx, "leaving", "hash", 4)
	mustDo(t, "UpsertRecoveryAssist", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$v", 1, "in_person", time.Now().Add(15*time.Minute)))
	if _, err := database.EraseAccount(ctx, uid, ""); err != nil {
		t.Fatalf("EraseAccount: %v", err)
	}
	if a, _ := database.GetRecoveryAssist(ctx, uid); a != nil {
		t.Fatal("the recovery credential survived account deletion")
	}
}

func TestDeleteRecoveryAssist_WithdrawsTheCredential(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedRecoveringUser(t, database, "withdrawn")
	mustDo(t, "UpsertRecoveryAssist", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$v", 1, "in_person", time.Now().Add(15*time.Minute)))
	mustDo(t, "DeleteRecoveryAssist", database.DeleteRecoveryAssist(ctx, uid))
	if a, _ := database.GetRecoveryAssist(ctx, uid); a != nil {
		t.Fatalf("credential after withdrawal = %+v, want none", a)
	}
	if _, err := database.RedeemRecoveryAssist(ctx, uid, "$argon2id$v", "newhash", "recovery_assist_used", "late"); !errors.Is(err, db.ErrRecoveryAssistSpent) {
		t.Fatalf("redeem after withdrawal = %v, want ErrRecoveryAssistSpent", err)
	}
	// A row whose expiry cannot be parsed is not live either.
	if (&db.RecoveryAssist{ExpiresAt: "not a time"}).Live(time.Now()) {
		t.Fatal("an unparsable expiry reads as live")
	}
}

func TestDeleteRecoveryKit_RemovesTheKit(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid, _ := database.CreateUser(ctx, "rotating", "hash", 4)
	mustDo(t, "UpsertRecoveryKit", database.UpsertRecoveryKit(ctx, uid, "$argon2id$v"))
	mustDo(t, "DeleteRecoveryKit", database.DeleteRecoveryKit(ctx, uid))
	if kit, _ := database.GetRecoveryKit(ctx, uid); kit != nil {
		t.Fatalf("kit after deletion = %+v, want none", kit)
	}
	if _, err := database.RedeemRecoveryKit(ctx, uid, "$argon2id$v", "newhash", "recovery_kit_used", "gone"); !errors.Is(err, db.ErrRecoveryKitSpent) {
		t.Fatalf("redeem after deletion = %v, want ErrRecoveryKitSpent", err)
	}
}

// The consume names the verifier the caller compared against (Codex on
// #1513): a credential replaced between the compare and the redeem cannot
// spend its replacement.
func TestRedeemRecoveryAssist_OnlyConsumesTheCredentialItVerified(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedRecoveringUser(t, database, "reissued")
	mustDo(t, "UpsertRecoveryAssist", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$old", 1, "in_person", time.Now().Add(15*time.Minute)))
	// The owner re-issues after the old credential was compared but before
	// its redeem ran.
	mustDo(t, "UpsertRecoveryAssist (replacement)", database.UpsertRecoveryAssist(ctx, uid, "$argon2id$new", 1, "in_person", time.Now().Add(15*time.Minute)))
	if _, err := database.RedeemRecoveryAssist(ctx, uid, "$argon2id$old", "newhash", "recovery_assist_used", "stale"); !errors.Is(err, db.ErrRecoveryAssistSpent) {
		t.Fatalf("redeem with the replaced credential = %v, want ErrRecoveryAssistSpent", err)
	}
	a, _ := database.GetRecoveryAssist(ctx, uid)
	if a == nil || a.Verifier != "$argon2id$new" {
		t.Fatalf("the replacement was consumed by the stale redeem: %+v", a)
	}
	if u, _ := database.GetUserByID(ctx, uid); u.PasswordHash != "oldhash" {
		t.Fatalf("a refused redeem changed the password to %q", u.PasswordHash)
	}
	if _, err := database.RedeemRecoveryAssist(ctx, uid, "$argon2id$new", "newhash", "recovery_assist_used", "fresh"); err != nil {
		t.Fatalf("redeem with the replacement = %v, want success", err)
	}
}

func TestIssueRecoveryAssistAudited_CommitsTheCredentialLockoutAndAuditTogether(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedRecoveringUser(t, database, "selfissued")
	mustDo(t, "UpsertLockout", database.UpsertLockout(ctx, "recover_user_lock:selfissued", time.Now().Add(15*time.Minute)))
	grant := db.RecoveryAssistGrant{
		UserID: uid, Verifier: "$argon2id$v", IssuedBy: uid, Verification: "host_shell",
		ExpiresAt: time.Now().Add(time.Hour), ClearLockout: "recover_user_lock:selfissued",
		AuditAction: "owner_recovery_issued", AuditDetail: "issued offline",
	}

	if _, err := database.ExecContext(ctx,
		"CREATE TRIGGER fault_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(FAIL, 'injected fault'); END"); err != nil {
		t.Fatalf("install fault: %v", err)
	}
	if err := database.IssueRecoveryAssistAudited(ctx, grant); err == nil {
		t.Fatal("issuance succeeded through an injected audit failure")
	}
	if a, _ := database.GetRecoveryAssist(ctx, uid); a != nil {
		t.Fatalf("credential after a failed issuance = %+v, want none", a)
	}
	if keys, _, _ := database.LoadActiveLockouts(ctx); len(keys) != 1 {
		t.Fatalf("lockouts after a failed issuance = %v, want the one kept", keys)
	}

	if _, err := database.ExecContext(ctx, "DROP TRIGGER fault_audit"); err != nil {
		t.Fatalf("remove fault: %v", err)
	}
	mustDo(t, "IssueRecoveryAssistAudited", database.IssueRecoveryAssistAudited(ctx, grant))
	a, _ := database.GetRecoveryAssist(ctx, uid)
	if a == nil || !a.Live(time.Now()) || a.IssuedBy != uid || a.Verification != "host_shell" {
		t.Fatalf("credential = %+v, want a live one issued by the account itself", a)
	}
	if keys, _, _ := database.LoadActiveLockouts(ctx); len(keys) != 0 {
		t.Fatalf("lockouts = %v, want the named one dropped", keys)
	}
	var audits int
	_ = database.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_log WHERE action = 'owner_recovery_issued' AND actor_id = ? AND target_id = ?`, uid, uid).Scan(&audits)
	if audits != 1 {
		t.Fatalf("audit rows = %d, want 1", audits)
	}
}
