package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
)

// moveBehindLink moves rel out of the data folder and leaves a link to it in its place, as an operator
// does to put the database, uploads or backups on another disk without changing config.yaml.
func (s *archiveServer) moveBehindLink(t *testing.T, rel string) string {
	t.Helper()
	inData := filepath.Join(s.dataDir, filepath.FromSlash(rel))
	target := filepath.Join(t.TempDir(), "elsewhere-"+filepath.Base(inData))
	if err := os.Rename(inData, target); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, inData); err != nil {
		t.Skipf("links are not available here: %v", err)
	}
	return target
}

func isLink(t *testing.T, p string) bool {
	t.Helper()
	info, err := os.Lstat(p)
	return err == nil && info.Mode()&os.ModeSymlink != 0
}

// A database, uploads folder or backup folder reached through a link in the data folder stays reached
// through it: the link is kept, and what it points at is restored in place.
func TestArchiveRestore_KeepsLinksInTheDataFolder(t *testing.T) {
	t.Run("database", func(t *testing.T) {
		s := newArchiveServer(t, testKey(1), "old-owner")
		archive := s.takeArchive(t)
		s.addUser(t, "new-user")
		s.moveBehindLink(t, "chatserver.db")
		if code := s.restore(t, "--force", archive); code != 0 {
			t.Fatalf("restore exited %d", code)
		}
		if !isLink(t, s.dbPath) {
			t.Fatal("the link to the database is gone; the server would start on a new, empty one")
		}
		if !userExists(t, s.dbPath, "old-owner") || userExists(t, s.dbPath, "new-user") {
			t.Error("the database behind the link is not the archive's")
		}
		noRestoreLeftovers(t, s.dataDir)
	})
	t.Run("uploads", func(t *testing.T) {
		s := newArchiveServer(t, testKey(1), "owner")
		s.write(t, "uploads/old.bin", "old")
		archive := s.takeArchive(t)
		target := s.moveBehindLink(t, "uploads")
		if err := os.WriteFile(filepath.Join(target, "new.bin"), []byte("new"), 0o600); err != nil {
			t.Fatal(err)
		}
		if code := s.restore(t, "--force", archive); code != 0 {
			t.Fatalf("restore exited %d", code)
		}
		if !isLink(t, s.uploadsDir) {
			t.Fatal("the link to the uploads folder is gone")
		}
		if !s.has("uploads/old.bin") || s.has("uploads/new.bin") {
			t.Error("the uploads behind the link are not the archive's")
		}
		noRestoreLeftovers(t, s.dataDir, target)
	})
	t.Run("backups", func(t *testing.T) {
		s := newArchiveServer(t, testKey(1), "owner")
		archive := s.takeArchive(t)
		s.moveBehindLink(t, "backups")
		if code := s.restore(t, "--force", archive); code != 0 {
			t.Fatalf("restore exited %d", code)
		}
		if !isLink(t, s.backupDir) {
			t.Fatal("the link to the backup folder is gone")
		}
		if len(preRestoreArchives(t, s.backupDir)) != 1 {
			t.Error("the pre-restore archive is not reachable in the backup folder")
		}
	})
	t.Run("deeper link refused", func(t *testing.T) {
		s := newArchiveServer(t, testKey(1), "owner")
		archive := s.takeArchive(t)
		s.write(t, "media/keep.txt", "x")
		target := filepath.Join(t.TempDir(), "uploads")
		if err := os.Rename(s.uploadsDir, target); err != nil {
			t.Fatal(err)
		}
		linked := filepath.Join(s.dataDir, "media", "uploads")
		if err := os.Symlink(target, linked); err != nil {
			t.Skipf("links are not available here: %v", err)
		}
		cfgBody, _ := os.ReadFile(s.cfgPath)
		cfgBody = bytes.Replace(cfgBody, []byte(filepath.ToSlash(s.uploadsDir)), []byte(filepath.ToSlash(linked)), 1)
		if err := os.WriteFile(s.cfgPath, cfgBody, 0o600); err != nil {
			t.Fatal(err)
		}
		before := tree(t, s.root)
		if code := s.restore(t, "--force", archive); code == 0 {
			t.Fatal("a link below a data sub-folder was accepted; the swap would replace the folder holding it")
		}
		sameTree(t, "a refused restore", before, tree(t, s.root))
	})
}

// An archive whose marker file was written under another key and holds no markers, restored onto a
// server with no marker file, installs none: the server then starts with a fresh one under its own key.
func TestArchiveRestore_DropsAnEmptyMarkerFileUnderAnotherKeyWithNoLiveOne(t *testing.T) {
	a := newArchiveServer(t, testKey(6), "owner")
	if err := os.Remove(filepath.Join(a.dataDir, "erasure.key")); err != nil {
		t.Fatal(err)
	}
	archive := a.takeArchive(t)

	b := newArchiveServer(t, testKey(7))
	if err := os.Remove(filepath.Join(b.dataDir, filepath.FromSlash(restoreMarkersRel))); err != nil {
		t.Fatal(err)
	}
	if code := b.restore(t, "--force", archive); code != 0 {
		t.Fatalf("restore exited %d", code)
	}
	m, err := db.OpenMarkerStore(filepath.Join(b.dataDir, filepath.FromSlash(restoreMarkersRel)), testKey(7))
	if err != nil {
		t.Fatalf("the marker file left in place would stop the server starting: %v", err)
	}
	_ = m.Close()
}

// With no erasure key in the archive, the data folder or the environment, the restore cannot tell which
// key the markers need and refuses rather than make one up.
func TestArchiveRestore_RefusesWithNoErasureKeyAnywhere(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	if err := os.Remove(filepath.Join(s.dataDir, "erasure.key")); err != nil {
		t.Fatal(err)
	}
	archive := s.takeArchive(t)
	before := tree(t, s.root)
	if code := s.restore(t, "--force", archive); code == 0 {
		t.Fatal("exited 0 with no erasure key anywhere")
	}
	sameTree(t, "a refused restore", before, tree(t, s.root))
}

// The archive's config.yaml is installed only when it loads and puts the data, database, uploads and
// backup folders where the current one does: otherwise the swap and its undo would disagree on them.
func TestArchiveRestore_RefusesAConfigThatMovesTheFolders(t *testing.T) {
	cases := map[string]func(t *testing.T, s *archiveServer, body []byte) []byte{
		"moves uploads": func(t *testing.T, s *archiveServer, body []byte) []byte {
			return bytes.Replace(body, []byte(filepath.ToSlash(s.uploadsDir)), []byte(filepath.ToSlash(filepath.Join(s.root, "up"))), 1)
		},
		"does not load": func(t *testing.T, s *archiveServer, body []byte) []byte {
			return []byte("server: [this is not\n")
		},
	}
	for name, edit := range cases {
		t.Run(name, func(t *testing.T) {
			s := newArchiveServer(t, testKey(1), "owner")
			body, err := os.ReadFile(s.cfgPath)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(s.cfgPath, edit(t, s, body), 0o600); err != nil {
				t.Fatal(err)
			}
			archive := s.takeArchive(t)
			if err := os.WriteFile(s.cfgPath, body, 0o600); err != nil {
				t.Fatal(err)
			}
			before := tree(t, s.root)
			if code := s.restore(t, "--force", "--with-config", archive); code == 0 {
				t.Fatal("exited 0, want a refusal")
			}
			sameTree(t, "a refused restore", before, tree(t, s.root))
		})
	}
}

// A swap that moved config.yaml and was cut off is undone from the folders the journal recorded, even
// though the config.yaml on disk then is the archive's; the run stops after putting it back.
func TestArchiveRestore_UndoesAnInterruptedConfigSwap(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	s.write(t, "uploads/old.bin", "old")
	archive := s.takeArchive(t)

	ext := filepath.Join(s.root, "up")
	if err := os.Rename(s.uploadsDir, ext); err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	liveCfg := bytes.Replace(body, []byte(filepath.ToSlash(s.uploadsDir)), []byte(filepath.ToSlash(ext)), 1)
	if err := os.WriteFile(s.cfgPath, liveCfg, 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	before := tree(t, s.root)

	// The checks a run makes before swapping are bypassed: this is the state a run that predated them,
	// or a process killed after the swap and before its commit, leaves.
	l, err := newRestoreLayout(cfg, s.cfgPath, s.dbPath, true)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.OpenReader(archive)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close() //nolint:errcheck
	plan, err := checkArchive(&zr.Reader, l)
	if err != nil {
		t.Fatal(err)
	}
	if err := l.unpack(&zr.Reader, plan); err != nil {
		t.Fatal(err)
	}
	j, err := l.planSwap(filepath.Base(archive))
	if err != nil {
		t.Fatal(err)
	}
	if err := l.swap(j); err != nil {
		t.Fatal(err)
	}

	if code := s.restore(t, "--force", archive); code == 0 {
		t.Error("the run that undid a config swap went on; it must stop so the next run reads the config put back")
	}
	if err := admin.ArchiveRestoreInterrupted(s.dataDir); err != nil {
		t.Fatalf("the interrupted swap was not undone: %v", err)
	}
	after := tree(t, s.root)
	for p := range after {
		if strings.HasPrefix(p, filepath.Join("data", "backups", admin.PreRestoreBackupPrefix)) {
			delete(after, p)
		}
	}
	sameTree(t, "an undone config swap", before, after)
}

// Files left in an aside folder with no journal naming them are the only copy of something a person
// moved by hand; the next run refuses rather than delete them.
func TestArchiveRestore_KeepsAnUnjournaledAsideFolder(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	archive := s.takeArchive(t)
	s.write(t, admin.RestoreAsideDirName+"/chatserver.db", "the only copy")
	if code := s.restore(t, "--force", archive); code == 0 {
		t.Fatal("exited 0 over an aside folder no journal names")
	}
	if !s.has(admin.RestoreAsideDirName + "/chatserver.db") {
		t.Error("the unjournaled aside folder was deleted")
	}
}

// A folder moved from the admin panel after the archive was taken (its setting lives in
// config-overrides.json, which the restore replaces) would leave the restored server looking elsewhere
// than where its files went: the restore refuses.
func TestArchiveRestore_RefusesWhenThePanelMovedAFolderSince(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	archive := s.takeArchive(t)
	moved := filepath.Join(t.TempDir(), "chatserver.db")
	if err := os.Rename(s.dbPath, moved); err != nil {
		t.Fatal(err)
	}
	s.write(t, config.OverridesFileName, `{"database.path": "`+filepath.ToSlash(moved)+`"}`)
	before := tree(t, s.root)
	movedBefore := tree(t, filepath.Dir(moved))
	if code := s.restore(t, "--force", archive); code == 0 {
		t.Fatal("exited 0; the restored server would open an empty database where the archive's settings point")
	}
	sameTree(t, "a refused restore", before, tree(t, s.root))
	movedAfter := tree(t, filepath.Dir(moved))
	delete(movedAfter, "chatserver.db.lock") // the process lock's file, which the server keeps there too
	sameTree(t, "the moved database's folder", movedBefore, movedAfter)
}

// --with-config with an archive that holds no config.yaml leaves the current one where it is.
func TestArchiveRestore_WithConfigKeepsTheConfigWhenTheArchiveHasNone(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	cfgBefore, err := os.ReadFile(s.cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	archive := writeZip(t, zipEntry{name: "data/chatserver.db", body: validDatabaseBytes(t, false)})
	if code := s.restore(t, "--force", "--with-config", archive); code != 0 {
		t.Fatalf("restore exited %d", code)
	}
	if got, err := os.ReadFile(s.cfgPath); err != nil || !bytes.Equal(got, cfgBefore) {
		t.Errorf("config.yaml = %q, %v; want the current one kept", got, err)
	}
	noRestoreLeftovers(t, s.dataDir, s.root)
}

// A path that does not exist yet resolves through the same links as its existing parent, so it compares
// equal to paths resolved under it (on Windows a temp folder's short name expands the same way).
func TestAbsResolved_ResolvesTheExistingParentOfAMissingPath(t *testing.T) {
	real := t.TempDir()
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(real, link); err != nil {
		t.Skipf("links are not available here: %v", err)
	}
	realResolved, err := filepath.EvalSymlinks(real)
	if err != nil {
		t.Fatal(err)
	}
	got, err := absResolved(filepath.Join(link, "deep", "backups"))
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(realResolved, "deep", "backups"); got != want {
		t.Errorf("absResolved = %s, want %s", got, want)
	}
}

// A data folder reached through a linked parent still refuses a nested backup folder and a database in a
// sub-folder that do not exist yet.
func TestRestoreLayout_RefusesNestedFoldersBehindALinkedParent(t *testing.T) {
	s := newArchiveServer(t, testKey(1), "owner")
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(filepath.Dir(s.dataDir), link); err != nil {
		t.Skipf("links are not available here: %v", err)
	}
	viaLink := filepath.Join(link, filepath.Base(s.dataDir))
	nested := *s.cfg
	nested.Backup.Dir = filepath.Join(viaLink, "deep", "backups")
	if _, err := newRestoreLayout(&nested, s.cfgPath, s.dbPath, false); err == nil {
		t.Error("a backup folder nested below a data sub-folder was accepted")
	}
	if _, err := newRestoreLayout(s.cfg, s.cfgPath, filepath.Join(viaLink, "db", "chatserver.db"), false); err == nil {
		t.Error("a database in a data sub-folder was accepted")
	}
}
