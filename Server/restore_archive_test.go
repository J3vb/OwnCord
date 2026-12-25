package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

// archiveServer is a stopped server's files: config.yaml beside data/, which holds the database, the
// key files, the erasure marker file, uploads and the backup folder.
type archiveServer struct {
	root, cfgPath, dataDir, dbPath, backupDir, uploadsDir string
	cfg                                                   *config.Config
	key                                                   []byte
}

func testKey(b byte) []byte {
	key := make([]byte, 32)
	for i := range key {
		key[i] = b
	}
	return key
}

func newArchiveServer(t *testing.T, erasureKey []byte, users ...string) *archiveServer {
	t.Helper()
	t.Setenv("OWNCORD_ERASURE_KEY", "")
	root := t.TempDir()
	s := &archiveServer{root: root, dataDir: filepath.Join(root, "data"), key: erasureKey}
	s.dbPath = filepath.Join(s.dataDir, "chatserver.db")
	s.backupDir = filepath.Join(s.dataDir, "backups")
	s.uploadsDir = filepath.Join(s.dataDir, "uploads")
	for _, dir := range []string{s.backupDir, s.uploadsDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	live, err := db.Open(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(live); err != nil {
		t.Fatal(err)
	}
	for _, u := range users {
		if _, err := live.CreateUser(context.Background(), u, "hash", 1); err != nil {
			t.Fatal(err)
		}
	}
	if err := live.Close(); err != nil {
		t.Fatal(err)
	}
	s.write(t, "erasure.key", hex.EncodeToString(erasureKey))
	s.write(t, "totp.key", hex.EncodeToString(testKey(0x55)))
	markers, err := db.OpenMarkerStore(filepath.Join(s.dataDir, filepath.FromSlash(restoreMarkersRel)), erasureKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := markers.Close(); err != nil {
		t.Fatal(err)
	}

	s.cfgPath = filepath.Join(root, "config.yaml")
	body := "server:\n  data_dir: " + filepath.ToSlash(s.dataDir) +
		"\ndatabase:\n  path: " + filepath.ToSlash(s.dbPath) +
		"\nbackup:\n  dir: " + filepath.ToSlash(s.backupDir) +
		"\nupload:\n  storage_dir: " + filepath.ToSlash(s.uploadsDir) + "\n"
	if err := os.WriteFile(s.cfgPath, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if s.cfg, err = config.Load(s.cfgPath); err != nil {
		t.Fatal(err)
	}
	return s
}

func (s *archiveServer) write(t *testing.T, rel, body string) {
	t.Helper()
	p := filepath.Join(s.dataDir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func (s *archiveServer) has(rel string) bool {
	_, err := os.Stat(filepath.Join(s.dataDir, filepath.FromSlash(rel)))
	return err == nil
}

func (s *archiveServer) addUser(t *testing.T, name string) int64 {
	t.Helper()
	live, err := db.Open(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	id, err := live.CreateUser(context.Background(), name, "hash", 1)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func (s *archiveServer) userID(t *testing.T, name string) int64 {
	t.Helper()
	database, err := db.OpenShared(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	u, err := database.GetUserByUsername(context.Background(), name)
	if err != nil || u == nil {
		t.Fatalf("user %q: %v", name, err)
	}
	return u.ID
}

func (s *archiveServer) markers(t *testing.T) *db.MarkerStore {
	t.Helper()
	m, err := db.OpenMarkerStore(filepath.Join(s.dataDir, filepath.FromSlash(restoreMarkersRel)), s.key)
	if err != nil {
		t.Fatalf("opening the marker file: %v", err)
	}
	return m
}

// takeArchive writes a full archive of the server as it is now, the way the panel builds one, and
// returns it from a folder outside the server.
func (s *archiveServer) takeArchive(t *testing.T) string {
	t.Helper()
	live, err := db.OpenShared(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	built, err := admin.WritePreRestoreArchive(context.Background(), s.cfg, s.cfgPath, live)
	if closeErr := live.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if err != nil {
		t.Fatalf("building an archive: %v", err)
	}
	out := filepath.Join(t.TempDir(), "scheduled_20261201_030000.zip")
	if err := os.Rename(built, out); err != nil {
		t.Fatal(err)
	}
	return out
}

func (s *archiveServer) restore(t *testing.T, args ...string) int {
	t.Helper()
	return runRestoreCLI(s.cfgPath, args)
}

// tree fingerprints every file and folder under root, so a refusal can be shown to change nothing.
func tree(t *testing.T, root string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		if d.Type()&fs.ModeSymlink != 0 {
			target, err := os.Readlink(p)
			out[rel] = "link to " + target
			return err
		}
		if d.IsDir() {
			out[rel] = "dir"
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(data)
		out[rel] = hex.EncodeToString(sum[:])
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func sameTree(t *testing.T, what string, before, after map[string]string) {
	t.Helper()
	for p, v := range before {
		if after[p] != v {
			t.Errorf("%s: %s changed or went missing", what, p)
		}
	}
	for p := range after {
		if _, ok := before[p]; !ok {
			t.Errorf("%s: %s appeared", what, p)
		}
	}
}

func noRestoreLeftovers(t *testing.T, dirs ...string) {
	t.Helper()
	for _, dir := range dirs {
		for _, name := range []string{admin.RestoreStagingDirName, admin.RestoreAsideDirName, admin.RestoreJournalName} {
			if _, err := os.Lstat(filepath.Join(dir, name)); err == nil {
				t.Errorf("%s was left in %s", name, dir)
			}
		}
	}
}

func preRestoreArchives(t *testing.T, dir string) []string {
	t.Helper()
	matches, err := filepath.Glob(filepath.Join(dir, admin.PreRestoreBackupPrefix+"*.zip"))
	if err != nil {
		t.Fatal(err)
	}
	return matches
}

// Without --force the archive is checked and nothing changes.
func TestArchiveRestore_WithoutForceChangesNothing(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	archive := s.takeArchive(t)
	before := tree(t, s.root)
	if code := s.restore(t, archive); code == 0 {
		t.Fatal("restore without --force exited 0, want a refusal")
	}
	sameTree(t, "a refused restore", before, tree(t, s.root))
}

// The archive replaces the data folder: the database, uploads and other files come back as they were
// when it was taken and later ones go, while the backup folder stays and a pre-restore archive of the
// replaced files is kept that the same command restores.
func TestArchiveRestore_ReplacesTheDataFolderAndCanGoBack(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "old-owner")
	s.write(t, "uploads/old.bin", "old upload")
	s.write(t, "config-overrides.json", `{"server":{"name":"before"}}`)
	archive := s.takeArchive(t)

	s.addUser(t, "new-user")
	s.write(t, "uploads/new.bin", "new upload")
	s.write(t, "config-overrides.json", `{"server":{"name":"after"}}`)
	s.write(t, "extra.txt", "made after the archive")
	s.write(t, "backups/keep.db", "an operator's backup")
	cfgBefore, err := os.ReadFile(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}

	if code := s.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	if !userExists(t, s.dbPath, "old-owner") || userExists(t, s.dbPath, "new-user") {
		t.Error("the database is not the archive's")
	}
	if !s.has("uploads/old.bin") || s.has("uploads/new.bin") || s.has("extra.txt") {
		t.Error("the data folder still holds files from after the archive, or lost the archive's")
	}
	if got, _ := os.ReadFile(filepath.Join(s.dataDir, "config-overrides.json")); !strings.Contains(string(got), "before") {
		t.Errorf("config-overrides.json = %s, want the archive's", got)
	}
	if !s.has("backups/keep.db") {
		t.Error("the backup folder lost a file; it must stay as it is")
	}
	if cfgAfter, _ := os.ReadFile(s.cfgPath); !bytes.Equal(cfgAfter, cfgBefore) {
		t.Error("config.yaml changed without --with-config")
	}
	if res, found, err := db.ReadRestoreResult(s.dbPath); err != nil || !found || res.Status != db.RestoreStatusApplied {
		t.Errorf("restore result = %+v found=%v err=%v; the next start must report an applied restore", res, found, err)
	}
	if err := admin.ArchiveRestoreInterrupted(s.dataDir); err != nil {
		t.Errorf("a finished restore still blocks the start: %v", err)
	}
	noRestoreLeftovers(t, s.dataDir)
	safety := preRestoreArchives(t, s.backupDir)
	if len(safety) != 1 {
		t.Fatalf("pre-restore archives = %v, want exactly one", safety)
	}

	if code := s.restore(t, "--force", safety[0]); code != 0 {
		t.Fatalf("restoring the pre-restore archive exited %d, want 0", code)
	}
	if !userExists(t, s.dbPath, "new-user") || !s.has("uploads/new.bin") || !s.has("extra.txt") {
		t.Error("restoring the pre-restore archive did not bring the replaced files back")
	}
}

// The anti-resurrection guarantee across a rollback: an account erased after the archive was taken is
// in the archive's database, but its marker is kept, so the start-up replay erases it again.
func TestArchiveRestore_KeepsLaterErasuresInForce(t *testing.T) {
	ctx := context.Background()
	s := newArchiveServer(t, testKey(3), "owner", "erased-later")
	victim := s.userID(t, "erased-later")
	archive := s.takeArchive(t)

	m := s.markers(t)
	tok, _, err := m.RecordPendingAccount(ctx, victim, victim)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.ConfirmAccount(ctx, tok); err != nil {
		t.Fatal(err)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}

	if code := s.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	if !userExists(t, s.dbPath, "erased-later") {
		t.Fatal("the archive's database should still hold the account; the replay is what removes it")
	}

	restored, err := db.Open(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	merged := s.markers(t)
	defer merged.Close()
	runner := service.NewErasureService(restored)
	runner.SetMarkers(merged)
	report, err := runner.ReplayMarkers(ctx)
	if err != nil {
		t.Fatalf("start-up replay: %v", err)
	}
	if report.Erased == 0 {
		t.Errorf("replay report %+v: the account erased after the archive came back", report)
	}
	if u, err := restored.GetUserByUsername(ctx, "erased-later"); err == nil && u != nil && u.Username == "erased-later" {
		t.Error("the erased account is still served after the start-up replay")
	}
}

// Markers an earlier version left inside the live database outlive its replacement by an archive.
func TestArchiveRestore_KeepsMarkersInsideTheLiveDatabase(t *testing.T) {
	ctx := context.Background()
	s := newArchiveServer(t, testKey(3), "owner", "erased-later")
	victim := s.userID(t, "erased-later")
	archive := s.takeArchive(t)

	inside, err := db.OpenMarkerStore(s.dbPath, s.key)
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := inside.RecordPendingAccount(ctx, victim, victim)
	if err := errors.Join(err, inside.Close()); err != nil {
		t.Fatal(err)
	}
	if code := s.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}

	restored, err := db.Open(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	m := s.markers(t)
	defer m.Close()
	if adopted, err := m.AdoptMisplaced(ctx, restored); err != nil || !adopted {
		t.Fatalf("AdoptMisplaced = %v, %v", adopted, err)
	}
	list, err := m.Markers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(list, func(mk db.DeletionMarker) bool { return mk.SubjectToken == token }) {
		t.Errorf("markers after the restore = %+v, want the one from the replaced database", list)
	}
}

// The event sequence floor beside the live database survives, and the message retry cutoff is advanced,
// as with a database restore.
func TestArchiveRestore_CarriesTheFloors(t *testing.T) {
	s := newArchiveServer(t, testKey(4), "owner")
	archive := s.takeArchive(t)
	const liveFloor = 5_000_000_000
	s.write(t, "chatserver.db.ws-seq-floor", "5000000000\n")

	if code := s.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore --force exited %d, want 0", code)
	}
	if floor, ok := sidecarFloor(t, s.dbPath); !ok || floor < liveFloor {
		t.Errorf("sequence floor = %d (present %v), want at least the live %d", floor, ok, liveFloor)
	}
	if !s.has("chatserver.db.message-retry-floor") {
		t.Error("the message retry cutoff was not recorded beside the restored database")
	}
}

// Erasure markers written under a key the restored server would not run with refuse the restore:
// keeping them would match no account and replacing them would drop them.
func TestArchiveRestore_RefusesMarkersUnderAnotherKey(t *testing.T) {
	ctx := context.Background()
	other := newArchiveServer(t, testKey(9), "elsewhere")
	archive := other.takeArchive(t)

	s := newArchiveServer(t, testKey(8), "owner")
	m := s.markers(t)
	if _, _, err := m.RecordPendingAccount(ctx, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	before := tree(t, s.root)
	if code := s.restore(t, "--force", archive); code == 0 {
		t.Fatal("restore over markers under another key exited 0, want a refusal")
	}
	sameTree(t, "a refused restore", before, tree(t, s.root))
}

// A server set up fresh before the restore has a marker file bound to its own new key but no markers:
// it carries nothing, so the restore goes ahead with the archive's file.
func TestArchiveRestore_ReplacesAnEmptyMarkerFileUnderAnotherKey(t *testing.T) {
	ctx := context.Background()
	old := newArchiveServer(t, testKey(6), "owner", "erased")
	om := old.markers(t)
	if _, _, err := om.RecordPendingAccount(ctx, old.userID(t, "erased"), 2); err != nil {
		t.Fatal(err)
	}
	if err := om.Close(); err != nil {
		t.Fatal(err)
	}
	archive := old.takeArchive(t)

	fresh := newArchiveServer(t, testKey(7))
	if code := fresh.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore onto a fresh server exited %d, want 0", code)
	}
	fresh.key = testKey(6)
	m := fresh.markers(t)
	defer m.Close()
	if marked, err := m.HasAccountMarkers(ctx); err != nil || !marked {
		t.Errorf("the archive's markers were lost (marked=%v, err=%v)", marked, err)
	}
}

type zipEntry struct {
	name string
	body []byte
	mode fs.FileMode
}

func writeZip(t *testing.T, entries ...zipEntry) string {
	t.Helper()
	out := filepath.Join(t.TempDir(), "archive.zip")
	f, err := os.Create(out)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for _, e := range entries {
		hdr := &zip.FileHeader{Name: e.name, Method: zip.Deflate}
		if e.mode != 0 {
			hdr.SetMode(e.mode)
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(e.body); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return out
}

func validDatabaseBytes(t *testing.T, future bool) []byte {
	t.Helper()
	backup := makeBackup(t, t.TempDir(), "backup.db", "archived")
	if future {
		d, err := db.OpenShared(backup)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := d.SQLDb().ExecContext(context.Background(), "INSERT INTO schema_versions (version) VALUES ('999_from_the_future.sql')"); err != nil {
			t.Fatal(err)
		}
		if err := d.Close(); err != nil {
			t.Fatal(err)
		}
	}
	data, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// An archive the server did not write, or whose database is damaged or from a newer version, is
// refused with every live file left as it was and nothing left behind.
func TestArchiveRestore_RefusesBadArchives(t *testing.T) {
	good := validDatabaseBytes(t, false)
	cases := map[string][]zipEntry{
		"climbs out":        {{name: "data/chatserver.db", body: good}, {name: "data/../escape.txt", body: []byte("x")}},
		"absolute path":     {{name: "data/chatserver.db", body: good}, {name: "/etc/owncord", body: []byte("x")}},
		"link":              {{name: "data/chatserver.db", body: good}, {name: "data/link", body: []byte("/etc/passwd"), mode: fs.ModeSymlink | 0o777}},
		"outside data":      {{name: "data/chatserver.db", body: good}, {name: "other/file", body: []byte("x")}},
		"no database":       {{name: "data/totp.key", body: []byte("00")}},
		"twice":             {{name: "data/chatserver.db", body: good}, {name: "data/a", body: []byte("1")}, {name: "data/A", body: []byte("2")}},
		"working name":      {{name: "data/chatserver.db", body: good}, {name: "data/" + admin.RestoreJournalName, body: []byte("{}")}},
		"damaged database":  {{name: "data/chatserver.db", body: []byte("not a database at all")}},
		"newer version":     {{name: "data/chatserver.db", body: validDatabaseBytes(t, true)}},
		"database with wal": {{name: "data/chatserver.db", body: []byte("SQLite format 3\x00 cut short")}, {name: "data/chatserver.db-wal", body: good}},
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			s := newArchiveServer(t, testKey(2), "owner")
			archive := writeZip(t, entries...)
			before := tree(t, s.root)
			if code := s.restore(t, "--force", archive); code == 0 {
				t.Fatal("exited 0, want a refusal")
			}
			sameTree(t, "a refused restore", before, tree(t, s.root))
		})
	}
}

// An archive kept inside the data folder would be moved aside and deleted by its own restore.
func TestArchiveRestore_RefusesAnArchiveInsideTheDataFolder(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	archive := s.takeArchive(t)
	inside := filepath.Join(s.dataDir, "restore-me.zip")
	if err := os.Rename(archive, inside); err != nil {
		t.Fatal(err)
	}
	if code := s.restore(t, "--force", inside); code == 0 {
		t.Fatal("exited 0, want a refusal")
	}
	inBackups := filepath.Join(s.backupDir, "scheduled_20261201_030000.zip")
	if err := os.Rename(inside, inBackups); err != nil {
		t.Fatal(err)
	}
	if code := s.restore(t, "--force", inBackups); code != 0 {
		t.Fatalf("an archive in the backup folder exited %d, want 0", code)
	}
	if _, err := os.Stat(inBackups); err != nil {
		t.Errorf("the archive restored from the backup folder is gone: %v", err)
	}
}

// config.yaml is replaced only with --with-config, and --with-config is refused for a database backup.
func TestArchiveRestore_ConfigOnlyWithTheFlag(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	archive := s.takeArchive(t)
	archived, err := os.ReadFile(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	changed := append(append([]byte{}, archived...), []byte("# changed after the archive\n")...)
	if err := os.WriteFile(s.cfgPath, changed, 0o600); err != nil {
		t.Fatal(err)
	}

	if code := s.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore exited %d", code)
	}
	if got, _ := os.ReadFile(s.cfgPath); !bytes.Equal(got, changed) {
		t.Error("config.yaml was replaced without --with-config")
	}
	if code := s.restore(t, "--force", "--with-config", archive); code != 0 {
		t.Fatalf("restore --with-config exited %d", code)
	}
	if got, _ := os.ReadFile(s.cfgPath); !bytes.Equal(got, archived) {
		t.Errorf("config.yaml = %q, want the archive's", got)
	}
	noRestoreLeftovers(t, s.dataDir, s.root)

	backup := makeBackup(t, t.TempDir(), "backup.db", "x")
	if code := s.restore(t, "--force", "--with-config", backup); code != 2 {
		t.Errorf("--with-config with a database backup exited %d, want 2 (usage)", code)
	}
}

// A server started before the panel moved database.path still holds its lock at config.yaml's own
// path, so a full-archive restore refuses and changes nothing.
func TestArchiveRestore_RefusesWhileBasePathLockHeldAndPathMoved(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	archive := s.takeArchive(t)
	moved := filepath.Join(s.dataDir, "moved.db")
	raw, err := os.ReadFile(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(moved, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := config.SaveOverrides(config.OverridesPath(s.dataDir), map[string]any{"database.path": moved}); err != nil {
		t.Fatal(err)
	}
	// The lock file exists before the fingerprint, which is taken while nobody holds it: on Windows a
	// held lock file cannot be read.
	release, err := db.AcquireProcessLock(s.dbPath)
	if err != nil {
		t.Fatalf("AcquireProcessLock: %v", err)
	}
	release()
	before := tree(t, s.root)
	if release, err = db.AcquireProcessLock(s.dbPath); err != nil {
		t.Fatalf("AcquireProcessLock: %v", err)
	}
	code := s.restore(t, "--force", archive)
	release()
	if code == 0 {
		t.Fatal("restore ran while the base path lock was held, want a refusal")
	}
	sameTree(t, "a refused restore", before, tree(t, s.root))
}

// With the server stopped and the database moved off its base path, the swap leaves the base path's lock
// file in place, since the restore holds it open (on Windows a rename of it fails), and the restore runs.
func TestArchiveRestore_KeepsBasePathLockWhenPathMoved(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	base := s.dbPath
	moved := filepath.Join(s.dataDir, "moved.db")
	raw, err := os.ReadFile(s.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(moved, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := config.SaveOverrides(config.OverridesPath(s.dataDir), map[string]any{"database.path": moved}); err != nil {
		t.Fatal(err)
	}
	s.dbPath, s.cfg.Database.Path = moved, moved
	if !newRestoreLayoutFor(t, s).root("data").kept(filepath.Base(db.LockFilePath(base))) {
		t.Fatal("the swap would move the base path's lock file, which the restore holds open")
	}
	archive := s.takeArchive(t)
	if code := s.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore exit %d, want 0", code)
	}
}

// A base path whose lock sits in a sub-folder the swap would move is refused before anything changes.
func TestArchiveRestore_RefusesBasePathInMovedSubFolder(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	sub := filepath.Join(s.dataDir, "old")
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	body = []byte(strings.Replace(string(body), filepath.ToSlash(s.dbPath), filepath.ToSlash(filepath.Join(sub, "chatserver.db")), 1))
	if err := os.WriteFile(s.cfgPath, body, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := config.SaveOverrides(config.OverridesPath(s.dataDir), map[string]any{"database.path": s.dbPath}); err != nil {
		t.Fatal(err)
	}
	if _, err := newRestoreLayout(s.cfg, s.cfgPath, s.dbPath, false); err == nil || !strings.Contains(err.Error(), "base path") {
		t.Fatalf("newRestoreLayout = %v, want a sub-folder refusal", err)
	}
}
