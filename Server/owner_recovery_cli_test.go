package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// seedOwnerDB creates a migrated database at path holding an owner and a member, the state of a server that
// was set up and then stopped.
func seedOwnerDB(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		t.Fatal(err)
	}
	database, err := db.Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := db.Migrate(database); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	ctx := context.Background()
	if _, err := database.CreateUser(ctx, "boss", "hash", 1); err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	if _, err := database.CreateUser(ctx, "member", "hash", 4); err != nil {
		t.Fatalf("CreateUser member: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
}

func runOwnerRecovery(t *testing.T, cfgPath string, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code = ownerRecoveryCLI(&out, &errOut, cfgPath, args)
	return code, out.String(), errOut.String()
}

// issuedTo returns the outstanding credential verifier and the owner_recovery_issued audit rows for username.
func issuedTo(t *testing.T, dbPath, username string) (verifier string, audits int) {
	t.Helper()
	database, err := db.OpenShared(dbPath)
	if err != nil {
		t.Fatalf("OpenShared: %v", err)
	}
	defer database.Close() //nolint:errcheck
	ctx := context.Background()
	u, err := database.GetUserByUsername(ctx, username)
	if err != nil || u == nil {
		t.Fatalf("GetUserByUsername(%q) = %v, %v", username, u, err)
	}
	if a, err := database.GetRecoveryAssist(ctx, u.ID); err != nil {
		t.Fatalf("GetRecoveryAssist: %v", err)
	} else if a != nil {
		verifier = a.Verifier
	}
	if err := database.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM audit_log WHERE action = 'owner_recovery_issued' AND target_id = ?`, u.ID).Scan(&audits); err != nil {
		t.Fatalf("count audit: %v", err)
	}
	return verifier, audits
}

func TestOwnerRecoveryCLI_PrintsTheCredentialOnceAndStoresOnlyItsHash(t *testing.T) {
	f := newConfigFixture(t)
	seedOwnerDB(t, f.dbPath)

	code, stdout, stderr := runOwnerRecovery(t, f.cfgPath)
	if code != 0 {
		t.Fatalf("exit %d, stderr: %s", code, stderr)
	}
	credential := strings.TrimSpace(stdout)
	if strings.Count(stdout, "\n") != 1 || len(credential) != 29 {
		t.Fatalf("stdout = %q, want the credential alone on one line", stdout)
	}
	if strings.Contains(stderr, credential) {
		t.Fatal("the credential reached stderr, where the logs go")
	}
	if !strings.Contains(stderr, `"boss"`) || !strings.Contains(stderr, "Recover your account") || !strings.Contains(stderr, f.dbPath) {
		t.Fatalf("stderr = %q, want the account and the next steps", stderr)
	}
	verifier, audits := issuedTo(t, f.dbPath, "boss")
	canonical, kind := auth.NormalizeRecoverySecret(credential)
	if kind != auth.RecoverySecretAssist || !auth.VerifyRecoveryKitSecret(verifier, canonical) {
		t.Fatalf("the printed credential does not match the stored verifier (kind %v)", kind)
	}
	if audits != 1 {
		t.Fatalf("audit rows = %d, want 1", audits)
	}
	if _, err := os.Stat(db.LockFilePath(f.dbPath)); err == nil {
		release, err := db.AcquireProcessLock(f.dbPath)
		if err != nil {
			t.Fatalf("the process lock was not released: %v", err)
		}
		release()
	}
}

func TestOwnerRecoveryCLI_RefusesWhileTheServerRuns(t *testing.T) {
	f := newConfigFixture(t)
	seedOwnerDB(t, f.dbPath)
	holdLock(t, f.dbPath)

	code, stdout, stderr := runOwnerRecovery(t, f.cfgPath)
	if code != 1 || stdout != "" || !strings.Contains(stderr, "stop the server first") {
		t.Fatalf("exit %d, stdout %q, stderr %q; want a refusal that says to stop the server", code, stdout, stderr)
	}
	if verifier, audits := issuedTo(t, f.dbPath, "boss"); verifier != "" || audits != 0 {
		t.Fatal("a refused run issued a credential")
	}
}

// The admin panel can move database.path; the next start opens the moved file, so the credential goes there,
// and a server still running on the old path holds that path's lock.
func TestOwnerRecoveryCLI_FollowsAMovedDatabaseAndLocksBothPaths(t *testing.T) {
	f := newConfigFixture(t)
	moved := filepath.Join(f.dir, "moved", "chatserver.db")
	seedOwnerDB(t, moved)
	f.seed(t, map[string]any{"database.path": moved})

	holdLock(t, f.dbPath)
	if code, _, stderr := runOwnerRecovery(t, f.cfgPath); code != 1 || !strings.Contains(stderr, "stop the server first") {
		t.Fatalf("with the old path locked: exit %d, stderr %q; want a refusal", code, stderr)
	}
	if verifier, _ := issuedTo(t, moved, "boss"); verifier != "" {
		t.Fatal("a refused run issued a credential")
	}

	g := newConfigFixture(t)
	movedAgain := filepath.Join(g.dir, "moved", "chatserver.db")
	seedOwnerDB(t, movedAgain)
	g.seed(t, map[string]any{"database.path": movedAgain})
	code, stdout, stderr := runOwnerRecovery(t, g.cfgPath)
	if code != 0 || stdout == "" {
		t.Fatalf("exit %d, stderr %q; want the credential", code, stderr)
	}
	if verifier, audits := issuedTo(t, movedAgain, "boss"); verifier == "" || audits != 1 {
		t.Fatal("the credential did not go to the database the next start opens")
	}
}

func TestOwnerRecoveryCLI_RefusesWhileARestoreIsStaged(t *testing.T) {
	f := newConfigFixture(t)
	seedOwnerDB(t, f.dbPath)
	if err := os.WriteFile(f.dbPath+".restore-pending.json", []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr := runOwnerRecovery(t, f.cfgPath)
	if code != 1 || stdout != "" || !strings.Contains(stderr, "finishes the restore") {
		t.Fatalf("exit %d, stdout %q, stderr %q; want a refusal while a restore is staged", code, stdout, stderr)
	}
	if err := os.Remove(f.dbPath + ".restore-pending.json"); err != nil {
		t.Fatal(err)
	}
	if verifier, audits := issuedTo(t, f.dbPath, "boss"); verifier != "" || audits != 0 {
		t.Fatal("a refused run issued a credential")
	}
}

func TestOwnerRecoveryCLI_RefusesADatabaseThisVersionHasNotMigrated(t *testing.T) {
	f := newConfigFixture(t)
	seedOwnerDB(t, f.dbPath)
	database, err := db.Open(f.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(context.Background(),
		`DELETE FROM schema_versions WHERE version = (SELECT MAX(version) FROM schema_versions)`); err != nil {
		t.Fatal(err)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr := runOwnerRecovery(t, f.cfgPath)
	if code != 1 || stdout != "" || !strings.Contains(stderr, "backs up and updates the database") {
		t.Fatalf("exit %d, stdout %q, stderr %q; want a refusal until the server migrates", code, stdout, stderr)
	}
}

func TestOwnerRecoveryCLI_RefusesAnythingButAnOwner(t *testing.T) {
	f := newConfigFixture(t)
	seedOwnerDB(t, f.dbPath)
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"--user", "member"}, "Owner role"},
		{[]string{"--user", "nobody"}, `no account named "nobody"`},
	} {
		code, stdout, stderr := runOwnerRecovery(t, f.cfgPath, tc.args...)
		if code != 1 || stdout != "" || !strings.Contains(stderr, tc.want) {
			t.Fatalf("%v: exit %d, stdout %q, stderr %q; want a refusal naming %q", tc.args, code, stdout, stderr, tc.want)
		}
	}
	if verifier, _ := issuedTo(t, f.dbPath, "member"); verifier != "" {
		t.Fatal("a member was issued a credential")
	}
	code, stdout, _ := runOwnerRecovery(t, f.cfgPath, "--user", "boss")
	if code != 0 || stdout == "" {
		t.Fatalf("--user boss: exit %d, want the credential", code)
	}
}

func TestOwnerRecoveryCLI_RefusesWithoutADatabase(t *testing.T) {
	f := newConfigFixture(t)
	code, stdout, stderr := runOwnerRecovery(t, f.cfgPath)
	if code != 1 || stdout != "" || !strings.Contains(stderr, "no database at") {
		t.Fatalf("exit %d, stdout %q, stderr %q; want a refusal naming the missing database", code, stdout, stderr)
	}
	if _, err := os.Stat(f.dbPath); err == nil {
		t.Fatal("the command created a database")
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, os.ErrClosed }

func TestOwnerRecoveryCLI_AnUnprintedCredentialExitsOne(t *testing.T) {
	f := newConfigFixture(t)
	seedOwnerDB(t, f.dbPath)
	var errOut bytes.Buffer
	if code := ownerRecoveryCLI(failingWriter{}, &errOut, f.cfgPath, nil); code != 1 || !strings.Contains(errOut.String(), "Run this command again") {
		t.Fatalf("exit %d, stderr %q; want 1 and a hint to run it again", code, errOut.String())
	}
}

func TestOwnerRecoveryCLI_Usage(t *testing.T) {
	f := newConfigFixture(t)
	if code, _, stderr := runOwnerRecovery(t, f.cfgPath, "extra"); code != 2 || !strings.Contains(stderr, "usage: chatserver owner-recovery") {
		t.Fatalf("a stray argument: exit %d, stderr %q; want usage and 2", code, stderr)
	}
	if code, _, stderr := runOwnerRecovery(t, f.cfgPath, "--help"); code != 0 || !strings.Contains(stderr, "expires after an hour") {
		t.Fatalf("--help: exit %d, stderr %q; want usage and 0", code, stderr)
	}
}
