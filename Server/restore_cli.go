package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
)

// runRestoreCLI implements `server restore <file>`: put a backup back on a server that will not
// boot, without the admin panel (the offline counterpart of POST /admin/api/backups/{name}/restore).
// A full archive (.zip) goes to runArchiveRestoreCLI, which replaces the data folder.
//
// Without --force it changes nothing and explains. With --force it takes a pre-restore safety copy,
// verifies the backup, then swaps it in with the panel's and boot's code (db.StageRestore,
// db.ApplyStagedRestore, which rolls back if the copy fails its check). It holds the database's
// process lock throughout and refuses while another restore is staged or half done. The config
// path is explicit so tests never start a real server.
func runRestoreCLI(cfgPath string, args []string) int {
	source, force, withConfig, code := parseRestoreArgs(args)
	if code != 0 {
		return code
	}

	cfg, err := config.LoadOffline(cfgPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: load config: %v\n", err)
		return 1
	}
	dbPath := cfg.Database.Path
	if dbPath == "" {
		dbPath = filepath.Join("data", "chatserver.db")
	}
	if isFullArchive(source) {
		return runArchiveRestoreCLI(cfg, cfgPath, dbPath, source, force, withConfig)
	}

	if err := checkRestoreSource(source, dbPath); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 1
	}

	if !force {
		fmt.Fprintf(os.Stderr, `refusing to overwrite %s with %s.

"chatserver restore" replaces the live database and everything that happened
after the backup. It refuses by default so a mistyped run cannot destroy a
working server. Pass --force to do it (a pre-restore safety copy is taken
first), or copy the file in by hand if that is what you meant to do.
`, dbPath, source)
		return 1
	}

	// The process lock: a running server holds it, so this refuses instead of swapping under it.
	baseLock, ok := lockBaseDatabase(cfgPath, dbPath)
	if !ok {
		return 1
	}
	defer baseLock()
	lock, err := db.AcquireProcessLock(dbPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 1
	}
	defer lock()

	// A half-swapped full-archive restore must be undone or finished by its own command first.
	dataDir := cfg.Server.DataDir
	if dataDir == "" {
		dataDir = "data"
	}
	if err := admin.ArchiveRestoreInterrupted(dataDir); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v — database untouched.\n", err)
		return 1
	}

	// A staged or half-done restore would be applied at next boot over this one, so it must finish or
	// be cancelled first. The lock follows the configured path; files are replaced beside the real
	// database a symlinked path points at.
	configured := dbPath
	if real, err := filepath.EvalSymlinks(dbPath); err == nil {
		dbPath = real
	}
	if refuseRestorePending(configured, dbPath) {
		return 1
	}

	// Staging clears leftovers under these names first, so a source among them would be deleted unread.
	// Both sides are made absolute: either may be configured or typed relative to the working directory.
	if isRestoreWorkingFile(source, dbPath) {
		fmt.Fprintf(os.Stderr, "error: %s is one of the restore's own working files; copy it elsewhere and restore from the copy\n", source)
		return 1
	}

	backupDir := cfg.Backup.Dir
	if backupDir == "" {
		backupDir = filepath.Join("data", "backups")
	}
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		fmt.Fprintf(os.Stderr, "error: create backup dir: %v\n", err)
		return 1
	}

	return replaceLiveDatabase(source, dbPath, backupDir, cfg.Server.MinFreeDiskBytes())
}

// parseRestoreArgs reads restore's flags and its one argument; a non-zero code is the exit status.
func parseRestoreArgs(args []string) (source string, force, withConfig bool, code int) {
	fs := flag.NewFlagSet("restore", flag.ContinueOnError)
	forceFlag := fs.Bool("force", false, "replace the live database with the backup (a pre-restore safety copy is still taken)")
	configFlag := fs.Bool("with-config", false, "with a full archive (.zip), also replace config.yaml with the archive's")
	if err := fs.Parse(args); err != nil {
		return "", false, false, 2
	}
	rest := fs.Args()
	if len(rest) != 1 {
		fmt.Fprintln(os.Stderr, "error: restore takes exactly one backup file")
		restoreUsage()
		return "", false, false, 2
	}
	if *configFlag && !isFullArchive(rest[0]) {
		fmt.Fprintln(os.Stderr, "error: --with-config applies to a full archive (.zip) only")
		return "", false, false, 2
	}
	return rest[0], *forceFlag, *configFlag, 0
}

// refuseRestorePending reports, and returns true for, a staged or half-done database restore that
// would be applied at next boot over this one.
func refuseRestorePending(configured, dbPath string) bool {
	err := errors.Join(db.RestorePending(configured), db.RestorePending(dbPath))
	if err == nil {
		return false
	}
	fmt.Fprintf(os.Stderr, "error: %v — database untouched.\n", err)
	marker := configured + ".restore-pending.json"
	if _, statErr := os.Stat(dbPath + ".restore-pending.json"); statErr == nil {
		marker = dbPath + ".restore-pending.json"
	}
	if _, statErr := os.Stat(marker); statErr == nil {
		fmt.Fprintf(os.Stderr, "Start the server to finish it, or delete %s to cancel it, then run this again.\n", marker)
	} else {
		fmt.Fprintln(os.Stderr, "A swap was interrupted. Start the server once so it puts the previous database back, then run this again.")
	}
	return true
}

// replaceLiveDatabase takes the safety copy (or moves an unreadable live database aside), stages
// source and applies it with the db code the panel and boot use. The caller holds the process lock
// and has verified source and that no other restore is pending. The copy leaves reserve bytes
// free (server.min_free_disk_mb).
func replaceLiveDatabase(source, dbPath, backupDir string, reserve uint64) int {
	// The safety copy of the CURRENT database makes the overwrite reversible. It is skipped only when
	// the live database is missing or unreadable (the usual reason to restore): refusing would block
	// the recovery. Any other failure refuses, like the admin path, with the database untouched.
	safety := ""
	if err := db.CheckBackupIntegrity(context.Background(), dbPath); err != nil {
		fmt.Fprintf(os.Stderr, "warning: the live database is missing or unreadable, so no pre-restore safety copy was taken (%v); its files will be moved aside instead\n", err)
	} else if safety, err = safetyCopy(dbPath, backupDir, reserve); err != nil {
		fmt.Fprintf(os.Stderr, "error: could not take the pre-restore safety copy — database untouched: %v\n", err)
		return 1
	}

	if !preserveFloors(context.Background(), dbPath) {
		dropSafetyCopy(safety)
		return 1
	}

	// With a safety copy, apply moves the live files aside and drops them once the swap holds. Without
	// one, the unreadable files are the only pre-restore state and apply deletes its own rollback file
	// on success, so move them to a name apply does not know. A dead server's -wal is never replayed.
	aside := ""
	if safety == "" {
		aside = dbPath + ".pre_restore_" + time.Now().UTC().Format("20060102_150405")
		if err := moveAside(dbPath, aside); err != nil {
			fmt.Fprintf(os.Stderr, "error: could not clear %s before restoring: %v\n", dbPath, err)
			putBack(dbPath, aside)
			dropSafetyCopy(safety)
			return 1
		}
	}

	marker := db.StagedRestoreMarker{Backup: filepath.Base(source), RequestedAt: time.Now().UTC()}
	if safety != "" {
		marker.SafetyCopy = filepath.Base(safety)
	}
	if err := db.StageRestore(context.Background(), dbPath, source, marker); err != nil {
		fmt.Fprintf(os.Stderr, "error: staging %s failed — database untouched: %v\n", source, err)
		putBack(dbPath, aside)
		dropSafetyCopy(safety)
		return 1
	}

	// Both outcomes leave <db>.restore-result.json beside the database on purpose: the next boot reads
	// it, shows it on the admin attention panel, then clears it.
	res, err := db.ApplyStagedRestore(dbPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: applying the restore failed: %v\n", err)
		fmt.Fprintf(os.Stderr, "the restore files were left beside %s (*.restore-*) for an operator to inspect; starting the server retries or recovers the restore\n", dbPath)
		if aside != "" {
			fmt.Fprintf(os.Stderr, "the previous database files, if any, are at %s*; the next start may open an empty database, so put them back by hand if it does\n", aside)
		}
		return 1
	}
	if res.Status != db.RestoreStatusApplied {
		fmt.Fprintf(os.Stderr, "error: the restore was not applied (%s): %s\n", res.Status, res.Error)
		fmt.Fprintf(os.Stderr, "the previous database was kept\n")
		putBack(dbPath, aside)
		dropSafetyCopy(safety)
		return 1
	}

	fmt.Printf("restored %s from %s\n", dbPath, source)
	if safety != "" {
		// Success: trim old safety copies, keeping the new one and the source; a failure only warns.
		removed, pruneErr := admin.PruneSafetyCopies(backupDir, admin.SafetyCopiesKept, safety, source)
		if pruneErr != nil {
			fmt.Fprintf(os.Stderr, "warning: could not prune old safety copies: %v\n", pruneErr)
		}
		if len(removed) > 0 {
			fmt.Printf("pruned %d old safety copies\n", len(removed))
		}
		fmt.Printf("pre-restore safety copy: %s\n", safety)
	} else {
		fmt.Printf("the previous database files, if any, were moved aside to %s*\n", aside)
	}
	fmt.Println("start the server to load the restored data")
	return 0
}

// preserveFloors carries the message retry cutoff and event sequence floor past the replacement.
// It reports false, having said why, when the restore must be refused; nothing has moved yet.
func preserveFloors(ctx context.Context, dbPath string) bool {
	// Preserve the message-delivery cutoff, as the admin path does: a restored database may have lost
	// receipts for accepted messages. Apply retakes the floors, but the unreadable-live case moves
	// the live files aside first, so only this call can read them.
	if err := db.AdvanceMessageDeliveryFloorForRestore(dbPath); err != nil {
		fmt.Fprintf(os.Stderr, "error: could not preserve message retry protection — database untouched: %v\n", err)
		return false
	}

	// Carry the event sequence floor too, so the next boot reserves above what the old database
	// handed out. A floor that cannot be stored refuses; a missing or unreadable live database warns.
	err := db.CarryWSSeqFloorForRestore(ctx, dbPath)
	if errors.Is(err, db.ErrWSSeqFloorNotStored) {
		fmt.Fprintf(os.Stderr, "error: could not preserve the event sequence floor — database untouched: %v\n", err)
		return false
	}
	if err != nil && !onlyMissingFile(err) {
		fmt.Fprintf(os.Stderr, "warning: could not carry the live event sequence floor across the restore (%v)\n", err)
	}
	return true
}

// moveAside renames dbPath and its -wal and -shm to aside plus the suffix; absent files are skipped.
func moveAside(dbPath, aside string) error {
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Rename(dbPath+suffix, aside+suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("moving %s aside: %w", dbPath+suffix, err)
		}
	}
	return nil
}

// putBack undoes moveAside after a restore that did not take effect. It does nothing when no files
// were moved (aside is empty) or a real database is in place; a zero-length file is the
// placeholder a rolled-back apply leaves when there was no live database, so it is replaced.
func putBack(dbPath, aside string) {
	if aside == "" {
		return
	}
	if info, err := os.Stat(dbPath); err == nil {
		if info.Size() > 0 {
			return
		}
		if err := os.Remove(dbPath); err != nil {
			fmt.Fprintf(os.Stderr, "error: could not clear the empty placeholder %s: %v; the previous files are at %s*\n", dbPath, err, aside)
			return
		}
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Rename(aside+suffix, dbPath+suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			fmt.Fprintf(os.Stderr, "error: could not put %s back: %v; the previous files are at %s*\n", dbPath+suffix, err, aside)
			return
		}
	}
	fmt.Fprintf(os.Stderr, "the previous database files were put back\n")
}

// dropSafetyCopy removes the safety copy of a restore that did not happen; failure only warns.
func dropSafetyCopy(safety string) {
	if safety == "" {
		return
	}
	if err := os.Remove(safety); err != nil && !errors.Is(err, os.ErrNotExist) {
		fmt.Fprintf(os.Stderr, "warning: could not remove the unused safety copy %s: %v\n", safety, err)
	}
}

// checkRestoreSource refuses a database backup unsafe to copy over dbPath, before the --force gate.
func checkRestoreSource(source, dbPath string) error {
	// SQLite verifies with the -wal applied but only the main file is copied, so a source with
	// committed WAL frames would be checked as one database and restored as another.
	if walInfo, err := os.Stat(source + "-wal"); err == nil && walInfo.Size() > 0 {
		return fmt.Errorf("%s still has transactions in %s-wal that a restore would drop; checkpoint it first (sqlite3 %s 'PRAGMA wal_checkpoint(TRUNCATE)') or restore from a backup this server wrote", source, source, source)
	}

	// Verify before touching anything: a truncated or non-database file is refused up front.
	if err := db.CheckBackupIntegrity(context.Background(), source); err != nil {
		return fmt.Errorf("%s is not a readable database backup: %w", source, err)
	}
	// A backup from a newer server would leave this binary refusing to boot, as the admin path refuses.
	ahead, err := db.CheckBackupSchemaAhead(context.Background(), source)
	if err != nil {
		return fmt.Errorf("could not read the schema version of %s: %w", source, err)
	}
	if len(ahead) > 0 {
		return fmt.Errorf("%s was written by a newer server version (unknown migrations: %s); upgrade this server before restoring it", source, strings.Join(ahead, ", "))
	}
	// Copying the live database over itself truncates it to zero bytes.
	if srcInfo, err := os.Stat(source); err == nil {
		if liveInfo, err := os.Stat(dbPath); err == nil && os.SameFile(srcInfo, liveInfo) {
			return fmt.Errorf("%s is the live database itself; restore from a copy kept elsewhere", source)
		}
	}
	return nil
}

// isRestoreWorkingFile reports whether source resolves to one of dbPath's <db>.restore-* files. Both
// sides are made absolute and then resolve symlinks (on Windows also short 8.3 names), dbPath through
// its directory, since the live file may be missing. A path that cannot be made absolute counts as one,
// so the guard fails closed.
func isRestoreWorkingFile(source, dbPath string) bool {
	absSrc, err := filepath.Abs(source)
	if err != nil {
		return true
	}
	if real, err := filepath.EvalSymlinks(absSrc); err == nil {
		absSrc = real
	}
	absDir, err := filepath.Abs(filepath.Dir(dbPath))
	if err != nil {
		return true
	}
	if realDir, err := filepath.EvalSymlinks(absDir); err == nil {
		absDir = realDir
	}
	return strings.HasPrefix(absSrc, filepath.Join(absDir, filepath.Base(dbPath))+".restore-")
}

// safetyCopy VACUUMs the current database to a timestamped pre_restore_ file in backupDir and
// returns its path; it refuses if that would leave less than reserve bytes free.
func safetyCopy(dbPath, backupDir string, reserve uint64) (string, error) {
	src, err := db.OpenShared(dbPath)
	if err != nil {
		return "", err
	}
	defer src.Close() //nolint:errcheck
	src.SetBackupDiskReserve(reserve)

	out := filepath.Join(backupDir, admin.PreRestoreBackupPrefix+time.Now().UTC().Format("20060102_150405")+".db")
	if err := src.BackupToSafe(context.Background(), out, backupDir); err != nil {
		return "", err
	}
	return out, nil
}

func restoreUsage() {
	fmt.Fprint(os.Stderr, `usage: chatserver restore [--force] <backup.db>
       chatserver restore [--force] [--with-config] <archive.zip>

Put a backup back on a server that will not boot, without the admin panel.
Stop the server first — it holds the database's process lock. Without --force
the command checks what it can and makes no change.

A database backup (.db) must be one this server wrote. --force replaces the
live database after taking a pre-restore safety copy, using the same staged
swap as the admin panel (the previous database is kept if the restored one
fails its check). It refuses while another restore is staged or unfinished:
start the server to finish it, or delete the marker file
(<database>.restore-pending.json) to cancel it.

A full archive (.zip, from Download full archive or Everything backups)
replaces the data folder: uploads, key files and settings too. --force checks
the archive and its database first, keeps a pre_restore_<time>.zip of the
current files in the backup folder, keeps erasures and retention sweeps
recorded since the archive was taken, then swaps the folder. The backup
folder stays. config.yaml stays as it is unless --with-config is given
(leave it off when config.yaml is mounted read-only, as in Docker).
`)
}

// onlyMissingFile reports whether every error joined into err is a missing file (a live database
// that is simply absent); any other part, such as a damaged sidecar report, is still shown.
func onlyMissingFile(err error) bool {
	if joined, ok := err.(interface{ Unwrap() []error }); ok { //nolint:errorlint // walking an errors.Join tree
		for _, e := range joined.Unwrap() {
			if !onlyMissingFile(e) {
				return false
			}
		}
		return true
	}
	return errors.Is(err, os.ErrNotExist)
}

// The full-archive restore (restore_archive*.go) reaches the db package only through the functions
// below, so the restore command stays one boundary.

// lockBaseDatabase takes the process lock at config.yaml's own database.path when the panel has
// moved database.path: a server started before the move holds its lock at the old path until it
// restarts. Locked first, as lockServerPaths does; a no-op release when the two are one file.
func lockBaseDatabase(cfgPath, dbPath string) (release func(), ok bool) {
	base, err := config.BaseConfig(cfgPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: load config: %v\n", err)
		return nil, false
	}
	basePath := lockTarget(base.Database.Path)
	if basePath == lockTarget(dbPath) {
		return func() {}, true
	}
	return lockDatabase(os.Stderr, basePath)
}

// baseLockFile is the lock file of the database path config.yaml names, before panel overrides; ok is
// false when config.yaml cannot be read (the lock step then refuses and says why).
func baseLockFile(cfgPath string) (path string, ok bool) {
	base, err := config.BaseConfig(cfgPath)
	if err != nil {
		return "", false
	}
	return db.LockFilePath(lockTarget(base.Database.Path)), true
}

// lockForArchiveRestore takes the database's process lock, and the base path's when the panel moved
// it, and refuses while a database restore is staged; ok false means it refused and said why.
func lockForArchiveRestore(cfgPath, configured, real string) (unlock func(), ok bool) {
	baseLock, ok := lockBaseDatabase(cfgPath, configured)
	if !ok {
		return nil, false
	}
	dbLock, err := db.AcquireProcessLock(configured)
	if err != nil {
		baseLock()
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return nil, false
	}
	lock := func() {
		dbLock()
		baseLock()
	}
	if err := errors.Join(db.RestorePending(configured), db.RestorePending(real)); err != nil {
		lock()
		fmt.Fprintf(os.Stderr, "error: %v — nothing changed. Start the server to finish the database restore it has staged, or delete %s.restore-pending.json to cancel it, then run this again.\n", err, real)
		return nil, false
	}
	return lock, true
}

// verifyStagedDatabase checks the unpacked database as the .db restore checks a backup: whole and
// readable, and not written by a newer server.
func verifyStagedDatabase(ctx context.Context, staged string) error {
	if err := db.CheckBackupIntegrity(ctx, staged); err != nil {
		return fmt.Errorf("the archive's database is not readable: %w", err)
	}
	ahead, err := db.CheckBackupSchemaAhead(ctx, staged)
	if err != nil {
		return fmt.Errorf("could not read the schema version of the archive's database: %w", err)
	}
	if len(ahead) > 0 {
		return fmt.Errorf("the archive was written by a newer server version (unknown migrations: %s); upgrade this server before restoring it", strings.Join(ahead, ", "))
	}
	return nil
}

// markerMerge is what mergeRestoreMarkers took from its inputs (db.MarkerMergeOutcome).
type markerMerge struct{ wrote, skippedLive, skippedArchived bool }

// mergeRestoreMarkers writes the union of the live and archived erasure marker files to out;
// keyMismatch reports a file bound to another key that holds markers.
func mergeRestoreMarkers(ctx context.Context, live, archived, out string, key []byte) (merge markerMerge, keyMismatch bool, err error) {
	o, err := db.MergeMarkerFilesForRestore(ctx, live, archived, out, key)
	merge = markerMerge{wrote: o.Wrote, skippedLive: o.SkippedLive, skippedArchived: o.SkippedArchived}
	if err != nil {
		return merge, errors.Is(err, db.ErrMarkerKeyMismatch) || errors.Is(err, db.ErrMarkerKeyUnverified), fmt.Errorf("merging the erasure markers: %w", err)
	}
	return merge, false, nil
}

func raiseRestoredSeqFloor(dbPath, archivedDB string) error {
	if err := db.RaiseWSSeqFloorFromArchive(dbPath, archivedDB); err != nil {
		return fmt.Errorf("raising the event sequence floor: %w", err)
	}
	return nil
}

// writeArchiveRestoreSafety writes the pre-restore archive of the live files: from a snapshot of the live
// database when it is readable, otherwise (raw) with its files as they lie.
func writeArchiveRestoreSafety(ctx context.Context, cfg *config.Config, cfgPath, dbPath string) (path string, raw bool, err error) {
	var live *db.DB
	if db.CheckBackupIntegrity(ctx, dbPath) == nil {
		opened, err := db.OpenShared(dbPath)
		if err != nil {
			return "", false, fmt.Errorf("opening the live database: %w", err)
		}
		defer opened.Close() //nolint:errcheck
		opened.SetBackupDiskReserve(cfg.Server.MinFreeDiskBytes())
		live = opened
	} else {
		fmt.Fprintln(os.Stderr, "warning: the live database is missing or unreadable; the pre-restore archive keeps its files as they are")
	}
	path, err = admin.WritePreRestoreArchive(ctx, cfg, cfgPath, live)
	if err != nil {
		return "", false, fmt.Errorf("writing the pre-restore archive: %w", err)
	}
	return path, live == nil, nil
}

// recordArchiveRestored records the applied restore for the next start's admin attention panel.
func recordArchiveRestored(dbPath, source string) error {
	res := db.RestoreResult{Status: db.RestoreStatusApplied, Backup: filepath.Base(source), AppliedAt: time.Now().UTC()}
	if err := db.RecordRestoreResult(dbPath, res); err != nil {
		return fmt.Errorf("recording the restore result: %w", err)
	}
	return nil
}
