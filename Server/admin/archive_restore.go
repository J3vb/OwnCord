package admin

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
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
