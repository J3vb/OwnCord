package admin

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
)

// The offline full-archive restore (`chatserver restore <archive.zip>`) works inside the folders it
// replaces, so its renames never cross a disk: it unpacks into RestoreStagingDirName, moves the live
// entries into RestoreAsideDirName, and records the swap in RestoreJournalName in the data folder until
// it is complete. The archive build leaves all three out.
const (
	RestoreStagingDirName = ".owncord-restore-new"
	RestoreAsideDirName   = ".owncord-restore-old"
	RestoreJournalName    = ".owncord-restore.json"
)

// ArchiveDatabaseEntry is where a full archive keeps the database when the server kept it outside the
// data folder.
const ArchiveDatabaseEntry = archiveDataDBEntry

// IsRestoreWorkName reports whether name is one of the offline restore's working folders or its journal.
func IsRestoreWorkName(name string) bool {
	return name == RestoreStagingDirName || name == RestoreAsideDirName || name == RestoreJournalName
}

// ErrArchiveRestoreInterrupted refuses a start while a full-archive restore is part way through swapping
// the data folder: the folder holds some old and some restored files.
var ErrArchiveRestoreInterrupted = errors.New("a full-archive restore was interrupted part way")

// ArchiveRestoreInterrupted returns ErrArchiveRestoreInterrupted, with what to do, when dataDir holds the
// journal of an unfinished full-archive restore.
func ArchiveRestoreInterrupted(dataDir string) error {
	journal := filepath.Join(dataDir, RestoreJournalName)
	_, err := os.Lstat(journal)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("checking for an unfinished archive restore (%s): %w", journal, err)
	}
	return fmt.Errorf("%w (%s exists): the data folder holds a mix of old and restored files. Run \"chatserver restore --force <archive.zip>\" again: it first puts the previous files back, then restores the archive. To only put them back, restore the newest pre_restore_ archive in the backup folder the same way", ErrArchiveRestoreInterrupted, journal)
}

// WritePreRestoreArchive writes the safety copy an offline full-archive restore takes before it touches
// the live files: a full archive, in the panel's format, of the data folder, uploads and config.yaml as
// they are now, stored as pre_restore_<time>.zip in the backup folder, so `chatserver restore` can put
// them back. live is the live database opened for the snapshot; nil archives its files as they lie
// because it cannot be read. It refuses, writing nothing, when the build would take the backup volume
// below server.min_free_disk_mb.
func WritePreRestoreArchive(ctx context.Context, cfg *config.Config, configPath string, live *db.DB) (string, error) {
	paths := backupPaths{dir: ResolveBackupDir(cfg.Backup.Dir), dbFile: cfg.Database.Path}
	if paths.dbFile == "" {
		paths.dbFile = defaultDatabaseFile()
	}
	if err := os.MkdirAll(paths.dir, 0o750); err != nil {
		return "", fmt.Errorf("creating backup dir: %w", err)
	}
	work, err := os.MkdirTemp(paths.dir, archiveWorkPrefix)
	if err != nil {
		return "", fmt.Errorf("creating archive work dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(work) }()

	opts := SetupOptions{RunningCfg: cfg, ConfigPath: configPath}
	built, err := buildArchiveWith(ctx, live, opts, paths, work, archiveBuildOptions{durable: true, raw: live == nil})
	if err != nil {
		return "", fmt.Errorf("building the pre-restore archive: %w", err)
	}
	dest, err := freeBackupPathExt(paths.dir, PreRestoreBackupPrefix+time.Now().UTC().Format("20060102_150405"), ".zip")
	if err != nil {
		return "", fmt.Errorf("naming the pre-restore archive: %w", err)
	}
	if err := os.Rename(built, dest); err != nil {
		return "", fmt.Errorf("storing the pre-restore archive: %w", err)
	}
	syncDir(paths.dir)
	return dest, nil
}
