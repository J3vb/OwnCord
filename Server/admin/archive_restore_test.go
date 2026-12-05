package admin_test

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/config"
)

func readZip(t *testing.T, path string) map[string]string {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close() //nolint:errcheck
	out := map[string]string{}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		out[f.Name] = string(data)
	}
	return out
}

// The pre-restore archive of a server whose database cannot be read keeps its files as they lie, -wal
// included, so going back restores exactly what was there; the restore's working folders and journal,
// and the backup folder, are never in it.
func TestWritePreRestoreArchive_KeepsAnUnreadableDatabaseAsItLies(t *testing.T) {
	dir := t.TempDir()
	dataDir := filepath.Join(dir, "data")
	files := map[string]string{
		"chatserver.db":     "not a database",
		"chatserver.db-wal": "wal frames",
		"totp.key":          "key",
		"uploads/hello.bin": "attachment",
		"backups/old.db":    "old",
		admin.RestoreStagingDirName + "/chatserver.db":    "staged",
		admin.RestoreJournalName:                          "{}",
		"uploads/" + admin.RestoreAsideDirName + "/x.bin": "aside",
	}
	for rel, body := range files {
		p := filepath.Join(dataDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cfgPath := filepath.Join(dir, "config.yaml")
	if err := os.WriteFile(cfgPath, []byte("server:\n  port: 8443\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{
		Server:   config.ServerConfig{DataDir: dataDir},
		Upload:   config.UploadConfig{StorageDir: filepath.Join(dataDir, "uploads")},
		Backup:   config.BackupConfig{Dir: filepath.Join(dataDir, "backups")},
		Database: config.DatabaseConfig{Path: filepath.Join(dataDir, "chatserver.db")},
	}

	out, err := admin.WritePreRestoreArchive(context.Background(), cfg, cfgPath, nil)
	if err != nil {
		t.Fatalf("WritePreRestoreArchive: %v", err)
	}
	if filepath.Dir(out) != cfg.Backup.Dir || !strings.HasPrefix(filepath.Base(out), admin.PreRestoreBackupPrefix) || filepath.Ext(out) != ".zip" {
		t.Errorf("archive written to %s, want pre_restore_*.zip in the backup folder", out)
	}
	got := readZip(t, out)
	for name, want := range map[string]string{
		"data/chatserver.db": "not a database", "data/chatserver.db-wal": "wal frames",
		"data/totp.key": "key", "data/uploads/hello.bin": "attachment", "config.yaml": "server:\n  port: 8443\n",
	} {
		if got[name] != want {
			t.Errorf("%s = %q, want %q", name, got[name], want)
		}
	}
	for name := range got {
		if strings.Contains(name, ".owncord-restore") || strings.HasPrefix(name, "data/backups") {
			t.Errorf("%s is in the archive; the restore's working files and the backup folder stay out", name)
		}
	}
}

func TestArchiveRestoreInterrupted(t *testing.T) {
	dir := t.TempDir()
	if err := admin.ArchiveRestoreInterrupted(dir); err != nil {
		t.Fatalf("no journal = %v, want nil", err)
	}
	if err := os.WriteFile(filepath.Join(dir, admin.RestoreJournalName), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	err := admin.ArchiveRestoreInterrupted(dir)
	if !errors.Is(err, admin.ErrArchiveRestoreInterrupted) || !strings.Contains(err.Error(), "chatserver restore --force") {
		t.Errorf("with a journal = %v, want ErrArchiveRestoreInterrupted naming what to run", err)
	}
}

// Pre-restore archives are bounded by count on their own, so a full-archive restore never prunes a
// pre-restore database copy or the other way round.
func TestPruneSafetyCopies_BoundsPreRestoreArchivesOnTheirOwn(t *testing.T) {
	dir := t.TempDir()
	for i := range 5 {
		writeSafetyFixture(t, dir, "pre_restore_2026010"+string(rune('1'+i))+"_000000.zip", time.Duration(i+1)*time.Hour)
	}
	for i := range 2 {
		writeSafetyFixture(t, dir, "pre_restore_2025010"+string(rune('1'+i))+"_000000.db", time.Duration(100+i)*time.Hour)
	}
	removed, err := admin.PruneSafetyCopies(dir, admin.SafetyCopiesKept)
	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 2 {
		t.Fatalf("removed = %v, want the two oldest archives", removed)
	}
	for _, n := range removed {
		if filepath.Ext(n) != ".zip" {
			t.Errorf("removed %s; database copies are counted apart", n)
		}
	}
	left, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(left) != 5 {
		t.Errorf("%d files left, want 3 archives and 2 database copies", len(left))
	}
}
