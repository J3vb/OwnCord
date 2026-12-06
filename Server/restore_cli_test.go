package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
)

// restoreCLIFixture builds a config.yaml and a live database path under a temp
// dir, and returns both plus the backup dir the config points at.
func restoreCLIFixture(t *testing.T) (cfgPath, dbPath, backupDir string) {
	t.Helper()
	dir := t.TempDir()
	dbPath = filepath.Join(dir, "data", "chatserver.db")
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o750); err != nil {
		t.Fatal(err)
	}
	live, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("Open live: %v", err)
	}
	if err := db.Migrate(live); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if _, err := live.CreateUser(context.Background(), "existing-owner", "hash", 1); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if err := live.Close(); err != nil {
		t.Fatalf("Close live: %v", err)
	}

	backupDir = filepath.Join(dir, "backups")
	cfgPath = filepath.Join(dir, "config.yaml")
	body := "database:\n  path: " + filepath.ToSlash(dbPath) + "\nbackup:\n  dir: " + filepath.ToSlash(backupDir) + "\n"
	if err := os.WriteFile(cfgPath, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return cfgPath, dbPath, backupDir
}

// makeBackup writes a valid backup of the given database file to a fresh path
// and returns it. It opens a source database, seeds it, and VACUUMs to path.
func makeBackup(t *testing.T, dir, name string, seedUser string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	srcPath := filepath.Join(dir, "src-"+name)
	src, err := db.Open(srcPath)
	if err != nil {
		t.Fatalf("Open src: %v", err)
	}
	if err := db.Migrate(src); err != nil {
		t.Fatalf("Migrate src: %v", err)
	}
	if seedUser != "" {
		if _, err := src.CreateUser(context.Background(), seedUser, "hash", 1); err != nil {
			t.Fatalf("CreateUser: %v", err)
		}
	}
	out := filepath.Join(dir, name)
	if err := src.BackupToSafe(context.Background(), out, dir); err != nil {
		t.Fatalf("BackupToSafe: %v", err)
	}
	if err := src.Close(); err != nil {
		t.Fatalf("Close src: %v", err)
	}
	return out
}

func userExists(t *testing.T, dbPath, username string) bool {
	t.Helper()
	database, err := db.OpenShared(dbPath)
	if err != nil {
		t.Fatalf("OpenShared: %v", err)
	}
	defer database.Close() //nolint:errcheck
	u, err := database.GetUserByUsername(context.Background(), username)
	if err != nil || u == nil {
		return false
	}
	return u.Username == username
}

// TestRestoreCLI_RefusesToOverwriteWithoutForce is the safety contract behind
// B11-7: a bare `chatserver restore <file>` against a server that will not
// boot must not silently replace the live database. It refuses and changes
// nothing, so an operator reads what to do rather than discovering the loss.
func TestRestoreCLI_RefusesToOverwriteWithoutForce(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	if code := runRestoreCLI(cfgPath, []string{backup}); code == 0 {
		t.Fatal("restore without --force exited 0, want a refusal")
	}
	// The refusal must not have touched the live database.
	if !userExists(t, dbPath, "existing-owner") || userExists(t, dbPath, "restored-user") {
		t.Fatal("the live database changed despite the refusal")
	}
}

// TestRestoreCLI_ForceRestoresAndBacksUp is the success path: --force replaces
// the live database with the backup and leaves a pre-restore safety copy
// behind, so the overwrite is reversible.
func TestRestoreCLI_ForceRestoresAndBacksUp(t *testing.T) {
	cfgPath, dbPath, backupDir := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	if !userExists(t, dbPath, "restored-user") {
		t.Fatal("the backup was not restored into the live database")
	}
	if userExists(t, dbPath, "existing-owner") {
		t.Fatal("the pre-restore database is still there; the copy did not replace it")
	}

	// A pre-restore safety copy holds the state that existed before the
	// overwrite, so the operator can go back.
	entries, err := os.ReadDir(backupDir)
	if err != nil {
		t.Fatalf("reading backup dir: %v", err)
	}
	found := false
	for _, e := range entries {
		if len(e.Name()) >= len("pre_restore_") && e.Name()[:len("pre_restore_")] == "pre_restore_" {
			found = true
		}
	}
	if !found {
		t.Fatalf("no pre_restore_* safety copy in %s; got %v", backupDir, entries)
	}
}

// TestRestoreCLI_RejectsUnreadableFile: a file SQLite cannot open must be
// refused before anything is replaced, not copied over the live database.
func TestRestoreCLI_RejectsUnreadableFile(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	junk := filepath.Join(t.TempDir(), "junk.db")
	if err := os.WriteFile(junk, []byte("this is not a sqlite database"), 0o600); err != nil {
		t.Fatal(err)
	}
	if code := runRestoreCLI(cfgPath, []string{"--force", junk}); code == 0 {
		t.Fatal("restore of an unreadable file exited 0, want a refusal")
	}
	if !userExists(t, dbPath, "existing-owner") {
		t.Fatal("the live database was replaced by an unreadable file")
	}
}

// TestRestoreCLI_RefusesWhileServerRunning: the single-process lock means the
// server holds this database. The CLI takes the same lock, so it refuses
// rather than corrupting a running server's files out from under it.
func TestRestoreCLI_RefusesWhileServerRunning(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	// Hold the process lock the way a running server does.
	holder, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("Open holder: %v", err)
	}
	defer holder.Close() //nolint:errcheck

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code == 0 {
		t.Fatal("restore ran while another process held the database lock, want a refusal")
	}
}

// TestRestoreCLIUsageMentionsRestore pins that the top-level help lists the
// new subcommand, so an operator finds it.
func TestRestoreCLIUsageMentionsRestore(t *testing.T) {
	if out, _ := infoOutput([]string{"--help"}); !strings.Contains(out, "chatserver restore") {
		t.Errorf("--help does not mention `chatserver restore`:\n%s", out)
	}
}

// TestRestoreCLI_DropsStaleWAL: a dead server can leave a -wal beside a live
// database the operator has already moved aside. SQLite would replay those
// frames onto the restored file on the next boot, so the restore must not
// leave them there.
func TestRestoreCLI_DropsStaleWAL(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	live, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("Open live: %v", err)
	}
	if _, err := live.CreateUser(context.Background(), "wal-only-user", "hash", 1); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	wal, err := os.ReadFile(dbPath + "-wal")
	if err != nil || len(wal) == 0 {
		t.Fatalf("expected a non-empty -wal beside the live database: %d bytes, %v", len(wal), err)
	}
	if err := live.Close(); err != nil {
		t.Fatalf("Close live: %v", err)
	}
	if err := os.Remove(dbPath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dbPath+"-wal", wal, 0o600); err != nil {
		t.Fatal(err)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	if err := db.CheckBackupIntegrity(context.Background(), dbPath); err != nil {
		t.Fatalf("the restored database is not intact: %v", err)
	}
	if !userExists(t, dbPath, "restored-user") || userExists(t, dbPath, "wal-only-user") {
		t.Fatal("the stale WAL was replayed onto the restored database")
	}
	// With no safety copy possible, the stale WAL is the only record of those
	// transactions: it is moved aside, not deleted.
	kept, _ := filepath.Glob(dbPath + ".pre_restore_*-wal")
	if len(kept) != 1 {
		t.Fatalf("the stale WAL was not kept aside: %v", kept)
	}
	if got, err := os.ReadFile(kept[0]); err != nil || !bytes.Equal(got, wal) {
		t.Fatalf("the WAL kept aside does not match the original (%d bytes, %v)", len(got), err)
	}
}

// TestRestoreCLI_KeepsUnreadableLiveDatabaseAside: a live database too broken
// for a safety copy is still the only pre-restore state, so the restore moves
// it aside rather than truncating it.
func TestRestoreCLI_KeepsUnreadableLiveDatabaseAside(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	broken := []byte("a database SQLite can no longer read")
	if err := os.WriteFile(dbPath, broken, 0o600); err != nil {
		t.Fatal(err)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	if !userExists(t, dbPath, "restored-user") {
		t.Fatal("the backup was not restored into the live database")
	}
	kept, _ := filepath.Glob(dbPath + ".pre_restore_*")
	if len(kept) != 1 {
		t.Fatalf("the unreadable live database was not kept aside: %v", kept)
	}
	if got, err := os.ReadFile(kept[0]); err != nil || !bytes.Equal(got, broken) {
		t.Fatalf("the database kept aside does not match the original (%q, %v)", got, err)
	}
}

// TestRestoreCLI_RefusesNewerSchema (REL-02): a backup a newer server wrote
// would leave this binary unable to boot, so it is refused like the admin path.
func TestRestoreCLI_RefusesNewerSchema(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	future, err := db.OpenShared(backup)
	if err != nil {
		t.Fatalf("OpenShared backup: %v", err)
	}
	if _, err := future.SQLDb().ExecContext(context.Background(),
		"INSERT INTO schema_versions (version) VALUES ('999_from_the_future.sql')"); err != nil {
		t.Fatalf("recording a future migration: %v", err)
	}
	if err := future.Close(); err != nil {
		t.Fatal(err)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code == 0 {
		t.Fatal("restore of a newer-schema backup exited 0, want a refusal")
	}
	if !userExists(t, dbPath, "existing-owner") || userExists(t, dbPath, "restored-user") {
		t.Fatal("the live database changed despite the refusal")
	}
}

// TestRestoreCLI_RefusesWithoutSafetyCopy: a readable live database is only
// overwritten once its safety copy exists. A safety copy BackupToSafe refuses
// (here: the volume cannot keep the configured space free) must refuse the
// restore, not continue without the copy.
func TestRestoreCLI_RefusesWithoutSafetyCopy(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	backupDir := filepath.Join(filepath.Dir(cfgPath), "backups")
	body := "server:\n  min_free_disk_mb: 1099511627776\ndatabase:\n  path: " + filepath.ToSlash(dbPath) +
		"\nbackup:\n  dir: " + filepath.ToSlash(backupDir) + "\n"
	if err := os.WriteFile(cfgPath, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}

	oldStderr := os.Stderr
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = w
	code := runRestoreCLI(cfgPath, []string{"--force", backup})
	os.Stderr = oldStderr
	_ = w.Close()
	var said bytes.Buffer
	_, _ = said.ReadFrom(r)

	if code == 0 {
		t.Fatal("restore without a safety copy exited 0, want a refusal")
	}
	if !strings.Contains(said.String(), "pre-restore safety copy") || !strings.Contains(said.String(), db.ErrBackupNoSpace.Error()) {
		t.Fatalf("the refusal did not come from the safety copy: %s", said.String())
	}
	if !userExists(t, dbPath, "existing-owner") || userExists(t, dbPath, "restored-user") {
		t.Fatal("the live database was overwritten with no safety copy taken")
	}
	if left, _ := filepath.Glob(filepath.Join(backupDir, "*")); len(left) != 0 {
		t.Fatalf("the refused restore left files in the backup dir: %v", left)
	}
}

// TestRestoreCLI_RefusesLiveDatabaseAsSource: copying the live file over
// itself would truncate it to zero bytes.
func TestRestoreCLI_RefusesLiveDatabaseAsSource(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)

	if code := runRestoreCLI(cfgPath, []string{"--force", dbPath}); code == 0 {
		t.Fatal("restore of the live database onto itself exited 0, want a refusal")
	}
	if !userExists(t, dbPath, "existing-owner") {
		t.Fatal("the live database was truncated")
	}
}

// TestRestoreCLI_RefusesSourceWithPendingWAL: SQLite verifies a source with its
// -wal applied, but the restore copies only the main file. A source whose
// committed transactions are still in its WAL must be refused, not restored
// without them.
func TestRestoreCLI_RefusesSourceWithPendingWAL(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	srcDir, copyDir := t.TempDir(), t.TempDir()
	srcPath := filepath.Join(srcDir, "chatserver.db")
	src, err := db.Open(srcPath)
	if err != nil {
		t.Fatalf("Open src: %v", err)
	}
	if err := db.Migrate(src); err != nil {
		t.Fatalf("Migrate src: %v", err)
	}
	if _, err := src.CreateUser(context.Background(), "wal-only-user", "hash", 1); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	// A file-level copy taken while the server was still running: the main
	// file and a WAL still holding committed frames.
	source := filepath.Join(copyDir, "chatserver.db")
	for _, suffix := range []string{"", "-wal"} {
		b, err := os.ReadFile(srcPath + suffix)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(source+suffix, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := src.Close(); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(source + "-wal"); err != nil || info.Size() == 0 {
		t.Fatalf("expected a non-empty -wal beside the source: %v", err)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", source}); code == 0 {
		t.Fatal("restore of a source with a pending WAL exited 0, want a refusal")
	}
	if !userExists(t, dbPath, "existing-owner") {
		t.Fatal("the live database changed despite the refusal")
	}
}

// TestRestoreCLI_PrunesKeepsSource: restoring from the oldest pre_restore_ copy
// while four exist keeps the source and the new safety copy and removes only
// the excess unprotected copy.
func TestRestoreCLI_PrunesKeepsSource(t *testing.T) {
	cfgPath, _, backupDir := restoreCLIFixture(t)
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		t.Fatal(err)
	}
	oldest := makeBackup(t, backupDir, "pre_restore_20200101_000000.db", "restored-user")
	olds := make([]string, 0, 4)
	olds = append(olds, oldest)
	for _, n := range []string{"pre_restore_20200102_000000.db", "pre_restore_20200103_000000.db", "pre_restore_20200104_000000.db"} {
		p := filepath.Join(backupDir, n)
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		olds = append(olds, p)
	}
	for i, p := range olds {
		ts := time.Now().Add(-time.Duration(len(olds)-i) * 24 * time.Hour)
		if err := os.Chtimes(p, ts, ts); err != nil {
			t.Fatal(err)
		}
	}
	manual := filepath.Join(backupDir, "chatserver_20200101_000000.db")
	if err := os.WriteFile(manual, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", oldest}); code != 0 {
		t.Fatalf("restore exited %d, want 0", code)
	}
	exists := func(p string) bool { _, err := os.Stat(p); return err == nil }
	if !exists(oldest) {
		t.Error("the restore source was pruned")
	}
	if exists(olds[1]) {
		t.Error("the excess unprotected copy was kept")
	}
	for _, p := range olds[2:] {
		if !exists(p) {
			t.Errorf("%s was removed, want kept", p)
		}
	}
	if !exists(manual) {
		t.Error("manual backup was touched")
	}
	entries, err := os.ReadDir(backupDir)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "pre_restore_") {
			n++
		}
	}
	if n != 4 { // new copy + p3 + p2 + source (protected)
		t.Errorf("pre_restore_ copies = %d, want 4", n)
	}
}

// TestRestoreCLI_PruneFailureStillExitsZero: a prune error is a warning on
// stderr; the restore stands and the command exits 0.
func TestRestoreCLI_PruneFailureStillExitsZero(t *testing.T) {
	cfgPath, dbPath, backupDir := restoreCLIFixture(t)
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		t.Fatal(err)
	}
	for i, n := range []string{"pre_restore_20200101_000000.db", "pre_restore_20200102_000000.db", "pre_restore_20200103_000000.db", "pre_restore_20200104_000000.db"} {
		p := filepath.Join(backupDir, n)
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		ts := time.Now().Add(-time.Duration(10-i) * 24 * time.Hour)
		if err := os.Chtimes(p, ts, ts); err != nil {
			t.Fatal(err)
		}
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	defer admin.SetRemoveSafetyCopyForTest(func(string) error { return errors.New("injected remove failure") })()

	oldStderr := os.Stderr
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = w
	code := runRestoreCLI(cfgPath, []string{"--force", backup})
	os.Stderr = oldStderr
	_ = w.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(r)

	if code != 0 {
		t.Fatalf("exit = %d, want 0 despite the prune error", code)
	}
	if !userExists(t, dbPath, "restored-user") {
		t.Fatal("the restore did not take effect")
	}
	if !strings.Contains(buf.String(), "could not prune old safety copies") {
		t.Fatalf("stderr = %q, want the prune warning", buf.String())
	}
}

// sidecarFloor reads the ws seq floor sidecar beside dbPath.
func sidecarFloor(t *testing.T, dbPath string) (uint64, bool) {
	t.Helper()
	database, err := db.OpenShared(dbPath)
	if err != nil {
		t.Fatalf("OpenShared: %v", err)
	}
	defer database.Close() //nolint:errcheck
	floor, ok, err := database.WSSeqFloorSidecar()
	if err != nil {
		t.Fatalf("WSSeqFloorSidecar: %v", err)
	}
	return floor, ok
}

// TestRestoreCLI_CarriesTheLiveSeqFloorAcrossTheRestore: the live database's
// settings.ws_seq_floor is recorded in the sidecar before the file is
// replaced, even on an install that never wrote one; a larger sidecar
// already beside the database survives.
func TestRestoreCLI_CarriesTheLiveSeqFloorAcrossTheRestore(t *testing.T) {
	cfgPath, dbPath, backupDir := restoreCLIFixture(t)
	live, err := db.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := live.SetSetting(context.Background(), db.WSSeqFloorSettingKey, "5000000000"); err != nil {
		t.Fatal(err)
	}
	if err := live.Close(); err != nil {
		t.Fatal(err)
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore exited %d", code)
	}
	if got, ok := sidecarFloor(t, dbPath); !ok || got != 5_000_000_000 {
		t.Fatalf("sidecar = %d ok=%v, want 5000000000", got, ok)
	}

	// A larger planted sidecar survives a second restore of the same backup.
	if err := os.WriteFile(dbPath+".ws-seq-floor", []byte("7000000000\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Safety copies are named to the second; clear the first run's.
	if err := os.RemoveAll(backupDir); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		t.Fatal(err)
	}
	backup = makeBackup(t, t.TempDir(), "backup2.db", "restored-user")
	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("second restore exited %d", code)
	}
	if got, ok := sidecarFloor(t, dbPath); !ok || got != 7_000_000_000 {
		t.Fatalf("sidecar = %d ok=%v, want 7000000000", got, ok)
	}
}

// fileExists reports whether path exists.
func fileExists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// TestRestoreCLI_RefusesWhileRestoreStaged: a restore the admin panel staged
// would be applied at the next boot over whatever the CLI restores, so the CLI
// refuses and leaves both the live database and the pending restore alone.
func TestRestoreCLI_RefusesWhileRestoreStaged(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	staged := makeBackup(t, t.TempDir(), "staged.db", "panel-user")
	if err := db.StageRestore(context.Background(), dbPath, staged, db.StagedRestoreMarker{Backup: "staged.db"}); err != nil {
		t.Fatalf("StageRestore: %v", err)
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	// OpenShared refuses while a restore is pending, so compare the bytes.
	before, err := os.ReadFile(dbPath)
	if err != nil {
		t.Fatal(err)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 1 {
		t.Fatalf("restore with a staged restore exited %d, want 1", code)
	}
	if after, err := os.ReadFile(dbPath); err != nil || !bytes.Equal(after, before) {
		t.Fatalf("the live database changed despite the refusal (%v)", err)
	}
	if aside, _ := filepath.Glob(dbPath + ".pre_restore_*"); len(aside) > 0 {
		t.Errorf("the refused run moved files aside: %v", aside)
	}
	for _, suffix := range []string{".restore-pending.json", ".restore-staged"} {
		if !fileExists(dbPath + suffix) {
			t.Errorf("%s was removed by the refused run", suffix)
		}
	}
	if fileExists(dbPath + ".restore-result.json") {
		t.Error("the refused run applied the staged restore")
	}
}

// TestRestoreCLI_RefusesWhileRollbackPresent: files moved aside by an
// unfinished swap mean a restore is half done; the CLI must not touch them.
func TestRestoreCLI_RefusesWhileRollbackPresent(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	// A swap interrupted after the live database moved aside: no live file.
	rollback := dbPath + ".restore-rollback"
	if err := os.Rename(dbPath, rollback); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		_ = os.Remove(dbPath + suffix)
	}
	before, err := os.ReadFile(rollback)
	if err != nil {
		t.Fatal(err)
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 1 {
		t.Fatalf("restore with a rollback file exited %d, want 1", code)
	}
	if after, err := os.ReadFile(rollback); err != nil || !bytes.Equal(after, before) {
		t.Fatalf("the rollback file was touched (%v)", err)
	}
	if fileExists(dbPath + ".restore-result.json") {
		t.Error("the refused run applied a restore over the half-done one")
	}
}

// TestRestoreCLI_AppliedLeavesOnlyTheResult: a finished run leaves no staged
// copy, marker or rollback file, and the result file records status applied
// for the next boot to report.
func TestRestoreCLI_AppliedLeavesOnlyTheResult(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	for _, suffix := range []string{".restore-staged", ".restore-staged.tmp", ".restore-pending.json", ".restore-rollback", ".restore-rollback-wal", ".restore-rollback-shm"} {
		if fileExists(dbPath + suffix) {
			t.Errorf("%s was left behind", suffix)
		}
	}
	res, found, err := db.ReadRestoreResult(dbPath)
	if err != nil || !found {
		t.Fatalf("ReadRestoreResult = found %v, err %v; want a result", found, err)
	}
	if res.Status != db.RestoreStatusApplied || res.Backup != "backup.db" {
		t.Fatalf("result = %+v, want status applied for backup.db", res)
	}
}

// TestRestoreCLI_KeepsLiveMode: the restored file is a renamed-in copy, so it
// takes the live database's mode (and owner) rather than the copy's default.
func TestRestoreCLI_KeepsLiveMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no Unix file modes on Windows")
	}
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	if err := os.Chmod(dbPath, 0o640); err != nil {
		t.Fatal(err)
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	info, err := os.Stat(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o640 {
		t.Fatalf("restored database mode = %o, want 640", got)
	}
}

// TestRestoreCLI_RestoresThroughSymlink: a symlinked database path keeps its
// link; the database it points at is the one replaced.
func TestRestoreCLI_RestoresThroughSymlink(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	real := filepath.Join(t.TempDir(), "real.db")
	if err := os.Rename(dbPath, real); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, dbPath); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	if info, err := os.Lstat(dbPath); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the database path is no longer a symlink (%v)", err)
	}
	if !userExists(t, real, "restored-user") {
		t.Fatal("the symlink's target was not restored")
	}
}

// TestRestoreCLI_RefusesSourceAmongRestoreFiles: staging clears leftover
// working files first, so a source with one of those names is refused, not
// deleted.
func TestRestoreCLI_RefusesSourceAmongRestoreFiles(t *testing.T) {
	cfgPath, dbPath, _ := restoreCLIFixture(t)
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	source := dbPath + ".restore-staged"
	data, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, data, 0o600); err != nil {
		t.Fatal(err)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", source}); code != 1 {
		t.Fatalf("restore from a working-file name exited %d, want 1", code)
	}
	if !fileExists(source) {
		t.Fatal("the source was deleted")
	}
	if !userExists(t, dbPath, "existing-owner") {
		t.Fatal("the live database changed despite the refusal")
	}
}

// TestRestoreCLI_RefusesSourceAmongRestoreFilesMixedSpelling: the working-file
// guard holds when the database path and the source are spelled one relative
// and one absolute.
func TestRestoreCLI_RefusesSourceAmongRestoreFilesMixedSpelling(t *testing.T) {
	for _, tc := range []struct {
		name               string
		relDB, relativeSrc bool
	}{
		{name: "relative db, absolute source", relDB: true},
		{name: "absolute db, relative source", relativeSrc: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfgPath, dbPath, backupDir := restoreCLIFixture(t)
			root := filepath.Dir(filepath.Dir(dbPath))
			t.Chdir(root)
			if tc.relDB {
				body := "database:\n  path: data/chatserver.db\nbackup:\n  dir: " + filepath.ToSlash(backupDir) + "\n"
				if err := os.WriteFile(cfgPath, []byte(body), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
			staged := dbPath + ".restore-staged"
			data, err := os.ReadFile(backup)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(staged, data, 0o600); err != nil {
				t.Fatal(err)
			}
			source := staged
			if tc.relativeSrc {
				source = filepath.Join("data", "chatserver.db.restore-staged")
			}

			if code := runRestoreCLI(cfgPath, []string{"--force", source}); code != 1 {
				t.Fatalf("restore from a working-file name exited %d, want 1", code)
			}
			if !fileExists(staged) {
				t.Fatal("the source was deleted")
			}
			if !userExists(t, dbPath, "existing-owner") {
				t.Fatal("the live database changed despite the refusal")
			}
		})
	}
}

// TestRestoreCLI_RefusesSourceAmongRestoreFilesDBDirSymlinked: the
// working-file guard holds when the database directory is reached through a
// symlink, the live file is missing (so the path cannot resolve whole), and
// the source is named by its real path.
func TestRestoreCLI_RefusesSourceAmongRestoreFilesDBDirSymlinked(t *testing.T) {
	cfgPath, dbPath, backupDir := restoreCLIFixture(t)
	link := filepath.Join(t.TempDir(), "datalink")
	if err := os.Symlink(filepath.Dir(dbPath), link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	body := "database:\n  path: " + filepath.ToSlash(filepath.Join(link, filepath.Base(dbPath))) +
		"\nbackup:\n  dir: " + filepath.ToSlash(backupDir) + "\n"
	if err := os.WriteFile(cfgPath, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")
	source := dbPath + ".restore-staged"
	data, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, data, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		_ = os.Remove(dbPath + suffix)
	}

	if code := runRestoreCLI(cfgPath, []string{"--force", source}); code != 1 {
		t.Fatalf("restore from a working-file name exited %d, want 1", code)
	}
	if !fileExists(source) {
		t.Fatal("the source was deleted")
	}
}

// A server started before the panel moved database.path still holds its lock at config.yaml's own
// path; restore refuses then, and goes ahead once that lock is free.
func TestRestoreCLI_RefusesWhileBasePathLockHeldAndPathMoved(t *testing.T) {
	cfgPath, basePath, backupDir := restoreCLIFixture(t)
	dir := filepath.Dir(cfgPath)
	dataDir := filepath.Join(dir, "data")
	body := "server:\n  data_dir: " + filepath.ToSlash(dataDir) + "\ndatabase:\n  path: " + filepath.ToSlash(basePath) +
		"\nbackup:\n  dir: " + filepath.ToSlash(backupDir) + "\n"
	if err := os.WriteFile(cfgPath, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	moved := makeBackup(t, filepath.Join(dir, "moved"), "chatserver.db", "")
	if err := config.SaveOverrides(config.OverridesPath(dataDir), map[string]any{"database.path": moved}); err != nil {
		t.Fatal(err)
	}
	backup := makeBackup(t, t.TempDir(), "backup.db", "restored-user")

	release, err := db.AcquireProcessLock(basePath)
	if err != nil {
		t.Fatalf("AcquireProcessLock: %v", err)
	}
	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code == 0 {
		release()
		t.Fatal("restore ran while the base path lock was held, want a refusal")
	}
	if userExists(t, moved, "restored-user") {
		release()
		t.Fatal("the moved database was replaced while the base path lock was held")
	}
	release()

	if code := runRestoreCLI(cfgPath, []string{"--force", backup}); code != 0 {
		t.Fatalf("restore with no lock held exited %d, want 0", code)
	}
	if !userExists(t, moved, "restored-user") {
		t.Fatal("the restore did not land on the moved database path")
	}
}
