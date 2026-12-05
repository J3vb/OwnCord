package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
)

// errSwapStopped stands for a process that dies part way through the swap.
var errSwapStopped = errors.New("process stopped")

func stopSwapAt(t *testing.T, step int, stop func()) {
	t.Helper()
	prev := archiveSwapStepHook
	n := 0
	archiveSwapStepHook = func(string) error {
		n++
		if n == step {
			stop()
		}
		return nil
	}
	t.Cleanup(func() { archiveSwapStepHook = prev })
}

// A rename that fails part way through the swap puts every moved entry back before the command returns:
// the live files are exactly as they were.
func TestArchiveRestore_FailedSwapPutsEverythingBack(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "old-owner")
	s.write(t, "uploads/old.bin", "old")
	archive := s.takeArchive(t)
	s.addUser(t, "new-user")
	s.write(t, "uploads/new.bin", "new")
	for _, p := range preRestoreArchives(t, s.backupDir) {
		_ = os.Remove(p)
	}
	before := tree(t, s.dataDir)

	prev := archiveSwapStepHook
	n := 0
	archiveSwapStepHook = func(step string) error {
		n++
		if strings.HasPrefix(step, "in ") {
			return errors.New("simulated rename failure")
		}
		return nil
	}
	t.Cleanup(func() { archiveSwapStepHook = prev })

	if code := s.restore(t, "--force", archive); code == 0 {
		t.Fatal("a failed swap exited 0")
	}
	if left := preRestoreArchives(t, s.backupDir); len(left) != 0 {
		t.Errorf("a restore that changed nothing left its pre-restore archive behind: %v", left)
	}
	after := tree(t, s.dataDir)
	// The floors are carried before the swap, so they stay advanced; reading the live database read-only
	// can leave an empty -wal and -shm, which hold nothing.
	for _, p := range []string{"chatserver.db.ws-seq-floor", "chatserver.db.message-retry-floor"} {
		delete(before, p)
		delete(after, p)
	}
	for _, p := range []string{"chatserver.db-wal", "chatserver.db-shm"} {
		if _, was := before[p]; !was {
			if info, err := os.Stat(filepath.Join(s.dataDir, p)); err == nil && p == "chatserver.db-wal" && info.Size() != 0 {
				t.Errorf("%s appeared with %d bytes", p, info.Size())
			}
			delete(after, p)
		}
	}
	sameTree(t, "a swap that failed and was put back", before, after)
	if err := admin.ArchiveRestoreInterrupted(s.dataDir); err != nil {
		t.Errorf("a swap that was put back still blocks the start: %v", err)
	}
	if n == 0 {
		t.Fatal("the swap never ran")
	}
}

// A process that stops part way leaves the journal: the server refuses to start, a database restore
// refuses too, and the next archive restore first puts the previous files back, then finishes.
func TestArchiveRestore_InterruptedSwapIsUndoneByTheNextRun(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "old-owner")
	s.write(t, "uploads/old.bin", "old")
	archive := s.takeArchive(t)
	s.addUser(t, "new-user")
	s.write(t, "uploads/new.bin", "new")

	for _, step := range []int{1, 3, 6} {
		stopSwapAt(t, step, func() { panic(errSwapStopped) })
		func() {
			defer func() {
				if r := recover(); r != errSwapStopped { //nolint:errorlint // the sentinel itself is what was thrown
					t.Fatalf("step %d: the swap was not stopped part way (recover = %v)", step, r)
				}
			}()
			s.restore(t, "--force", archive)
		}()
		archiveSwapStepHook = func(string) error { return nil }

		if err := admin.ArchiveRestoreInterrupted(s.dataDir); !errors.Is(err, admin.ErrArchiveRestoreInterrupted) {
			t.Fatalf("step %d: the start is not refused after an interrupted swap: %v", step, err)
		}
		backup := makeBackup(t, t.TempDir(), "backup.db", "x")
		if code := s.restore(t, "--force", backup); code == 0 {
			t.Fatalf("step %d: a database restore went ahead over a half-swapped data folder", step)
		}
		if step < 6 {
			continue
		}
		recovered := newRestoreLayoutFor(t, s)
		if _, err := recovered.recoverInterrupted(); err != nil {
			t.Fatalf("undoing the interrupted swap: %v", err)
		}
		if !userExists(t, s.dbPath, "new-user") || !s.has("uploads/new.bin") {
			t.Fatal("undoing the interrupted swap did not bring the previous files back")
		}
		stopSwapAt(t, 2, func() { panic(errSwapStopped) })
		func() {
			defer func() { _ = recover() }()
			s.restore(t, "--force", archive)
		}()
		archiveSwapStepHook = func(string) error { return nil }
	}

	if code := s.restore(t, "--force", archive); code != 0 {
		t.Fatalf("the next restore exited %d, want 0", code)
	}
	if !userExists(t, s.dbPath, "old-owner") || userExists(t, s.dbPath, "new-user") || s.has("uploads/new.bin") || !s.has("uploads/old.bin") {
		t.Error("after the next run the data folder is not the archive's")
	}
	if err := admin.ArchiveRestoreInterrupted(s.dataDir); err != nil {
		t.Errorf("the start is still refused: %v", err)
	}
	noRestoreLeftovers(t, s.dataDir)
}

func newRestoreLayoutFor(t *testing.T, s *archiveServer) *restoreLayout {
	t.Helper()
	l, err := newRestoreLayout(s.cfg, s.cfgPath, s.dbPath, false)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

// The layout keeps the backup folder, the database's lock and floor files and config.yaml when they sit
// in the data folder, and refuses layouts it cannot swap safely.
func TestRestoreLayout_KeepsAndRefuses(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	l := newRestoreLayoutFor(t, s)
	data := l.root("data")
	for _, name := range []string{"backups", "chatserver.db.lock", "chatserver.db.ws-seq-floor", admin.RestoreJournalName, "lost+found"} {
		if !data.kept(name) {
			t.Errorf("%s is not kept", name)
		}
	}
	for _, name := range []string{"chatserver.db", "chatserver.db-wal", "uploads", "erasure", "totp.key"} {
		if data.kept(name) {
			t.Errorf("%s is kept; the archive's must replace it", name)
		}
	}

	nested := *s.cfg
	nested.Backup.Dir = filepath.Join(s.dataDir, "deep", "backups")
	if _, err := newRestoreLayout(&nested, s.cfgPath, s.dbPath, false); err == nil {
		t.Error("a backup folder nested below a data sub-folder was accepted; the swap would move it away")
	}
	if _, err := newRestoreLayout(s.cfg, s.cfgPath, filepath.Join(s.dataDir, "db", "chatserver.db"), false); err == nil {
		t.Error("a database in a data sub-folder was accepted")
	}
}

// config.yaml is never missing during a --with-config swap: a process stopped just before the archive's
// copy goes in leaves the current one in place, so the next run still finds the data folder it names
// and undoes the swap.
func TestArchiveRestore_ConfigStaysInPlaceThroughAnInterruptedSwap(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "old-owner")
	archive := s.takeArchive(t)
	s.addUser(t, "new-user")
	cfgBefore, err := os.ReadFile(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.cfgPath, append(cfgBefore, []byte("# current\n")...), 0o600); err != nil {
		t.Fatal(err)
	}
	current, _ := os.ReadFile(s.cfgPath)

	prev := archiveSwapStepHook
	archiveSwapStepHook = func(step string) error {
		if step == "in config/"+filepath.Base(s.cfgPath) {
			panic(errSwapStopped)
		}
		return nil
	}
	func() {
		defer func() { _ = recover() }()
		s.restore(t, "--force", "--with-config", archive)
	}()
	archiveSwapStepHook = prev

	if got, err := os.ReadFile(s.cfgPath); err != nil || !bytes.Equal(got, current) {
		t.Fatalf("config.yaml part way through the swap = %q, %v; want the current one in place", got, err)
	}
	if code := s.restore(t, "--force", "--with-config", archive); code == 0 {
		t.Fatal("the run that undid a config swap went on")
	}
	if !userExists(t, s.dbPath, "new-user") {
		t.Fatal("the interrupted swap was not undone")
	}
	if code := s.restore(t, "--force", "--with-config", archive); code != 0 {
		t.Fatalf("the next run exited %d", code)
	}
	if got, _ := os.ReadFile(s.cfgPath); !bytes.Equal(got, cfgBefore) || userExists(t, s.dbPath, "new-user") {
		t.Error("after the next run the config and data are not the archive's")
	}
	noRestoreLeftovers(t, s.dataDir, s.root)
}

// A config.yaml the swap could not replace (a file mounted on its own, as Docker does) is left untouched
// by the undo too: it already holds the pre-restore bytes, so renaming over it, which would fail the same
// way, is skipped and the undo completes.
func TestArchiveRestore_UndoLeavesAnUnreplacedConfigAlone(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "old-owner")
	archive := s.takeArchive(t)
	s.addUser(t, "new-user")
	before, err := os.Stat(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	prev := archiveSwapStepHook
	archiveSwapStepHook = func(step string) error {
		if step == "in config/"+filepath.Base(s.cfgPath) {
			return errors.New("device or resource busy")
		}
		return nil
	}
	t.Cleanup(func() { archiveSwapStepHook = prev })

	if code := s.restore(t, "--force", "--with-config", archive); code == 0 {
		t.Fatal("a swap whose config.yaml could not be replaced exited 0")
	}
	after, err := os.Stat(s.cfgPath)
	if err != nil || !os.SameFile(before, after) {
		t.Errorf("the undo replaced config.yaml (%v); a mounted one cannot be, so it must be left alone", err)
	}
	if err := admin.ArchiveRestoreInterrupted(s.dataDir); err != nil {
		t.Errorf("the undo did not complete: %v", err)
	}
	if !userExists(t, s.dbPath, "new-user") {
		t.Error("the data folder was not put back")
	}
	noRestoreLeftovers(t, s.dataDir, s.root)
}
