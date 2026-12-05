package app

import (
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/config"
)

// A data folder left half swapped by an interrupted full-archive restore is not served: the first stage
// refuses until the restore command has put it right.
func TestPrepareDataDir_RefusesAHalfSwappedDataFolder(t *testing.T) {
	cfg := &config.Config{}
	cfg.Server.DataDir = filepath.Join(t.TempDir(), "data")
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err := prepareDataDir(log, cfg); err != nil {
		t.Fatalf("a clean data folder: %v", err)
	}
	if err := os.WriteFile(filepath.Join(cfg.Server.DataDir, admin.RestoreJournalName), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := prepareDataDir(log, cfg); !errors.Is(err, admin.ErrArchiveRestoreInterrupted) {
		t.Fatalf("prepareDataDir with a restore journal = %v, want ErrArchiveRestoreInterrupted", err)
	}
}
