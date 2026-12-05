package main

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/diskutil"
)

// restoreMarkersRel is the erasure marker file under the data folder (internal/app opens it there).
const restoreMarkersRel = "erasure/markers.sqlite"

// erasureKeyEnv holds the erasure key when the server is given it from its environment (auth reads it).
const erasureKeyEnv = "OWNCORD_ERASURE_KEY"

// restoreCarriedKeys are key files the restore keeps from the live data folder when the archive lacks
// them: a freshly generated key would lock out two-factor users, orphan every erasure marker, or end
// every push subscription.
var restoreCarriedKeys = [...]string{"totp.key", "erasure.key", "push_vapid.key"}

func isFullArchive(source string) bool { return strings.EqualFold(filepath.Ext(source), ".zip") }

// runArchiveRestoreCLI is `chatserver restore [--force] [--with-config] <archive.zip>`: it puts a full
// archive back while the server is stopped. Everything is checked, unpacked and prepared beside the live
// files before any of them moves; then a pre-restore archive of the live files is taken, the live floors
// and erasure markers are carried into the restored set, and the folder contents are swapped under a
// journal, so an interruption is undone by the next run and the server refuses to start meanwhile.
func runArchiveRestoreCLI(cfg *config.Config, cfgPath, dbPath, source string, force, withConfig bool) int {
	layout, err := newRestoreLayout(cfg, cfgPath, dbPath, withConfig)
	if err == nil {
		err = layout.checkSource(source)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 1
	}
	zr, err := zip.OpenReader(source)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %s is not a readable full archive: %v\n", source, err)
		return 1
	}
	defer zr.Close() //nolint:errcheck
	plan, err := checkArchive(&zr.Reader, layout)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %s: %v\n", source, err)
		return 1
	}

	if !force {
		fmt.Fprintf(os.Stderr, `refusing to replace the server's files with %s.

The archive holds %d files (%d MB). "chatserver restore --force" would replace
the data folder %s with its contents%s, after checking the
database and taking a pre-restore archive of the current files in %s.
The backup folder is kept. %s
Everything after the archive was taken is gone, except that erasures and
retention sweeps recorded since then stay in force.
`, source, plan.files, plan.bytes>>20, layout.dataDir, plan.extraRootsNote(layout), layout.backupDir, plan.configNote(layout))
		return 1
	}

	lock, err := db.AcquireProcessLock(dbPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 1
	}
	defer lock()
	if err := errors.Join(db.RestorePending(dbPath), db.RestorePending(layout.dbPath)); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v — nothing changed. Start the server to finish the database restore it has staged, or delete %s.restore-pending.json to cancel it, then run this again.\n", err, layout.dbPath)
		return 1
	}
	configBack, err := layout.recoverInterrupted()
	if err == nil && !configBack {
		err = layout.checkNoStrayAside()
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 1
	}
	if configBack {
		fmt.Fprintln(os.Stderr, "config.yaml was put back too, so this run's settings are out of date: run the same command again to restore the archive")
		return 1
	}
	layout.clearLeftovers()
	return layout.restore(context.Background(), &zr.Reader, plan, source)
}

// restore runs a checked archive: unpack, verify, carry, take the safety archive, swap. Any failure
// before the swap leaves the live files as they were.
func (l *restoreLayout) restore(ctx context.Context, zr *zip.Reader, plan *archivePlan, source string) int {
	fail := func(format string, args ...any) int {
		l.discardStaging()
		fmt.Fprintf(os.Stderr, "error: "+format+" — nothing was changed\n", args...)
		return 1
	}
	if err := l.prepare(ctx, zr, plan); err != nil {
		return fail("%v", err)
	}

	pre, err := l.planSwap(filepath.Base(source))
	if err != nil {
		return fail("%v", err)
	}
	safety, raw := "", false
	if pre.hasLiveFiles() {
		if safety, raw, err = l.safetyArchive(ctx); err != nil {
			return fail("could not take the pre-restore archive of the current files: %v", err)
		}
	}
	dropSafety := func() {
		if safety != "" {
			_ = os.Remove(safety)
		}
	}
	if !preserveFloors(ctx, l.dbPath) {
		dropSafety()
		l.discardStaging()
		return 1
	}
	staged := filepath.Join(l.dbRoot().staging(), filepath.Base(l.dbPath))
	if err := db.RaiseWSSeqFloorFromArchive(l.dbPath, staged); err != nil {
		dropSafety()
		return fail("could not carry the archive's event sequence floor: %v", err)
	}

	// Planned again after every read of the live database: a read-only open can leave an empty -wal and
	// -shm beside it, which must go aside with it rather than sit beside the restored file.
	j, err := l.planSwap(filepath.Base(source))
	if err != nil {
		dropSafety()
		return fail("%v", err)
	}
	if err := l.swap(j); err != nil {
		if admin.ArchiveRestoreInterrupted(l.dataDir) == nil {
			dropSafety()
			l.discardStaging()
		}
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 1
	}
	return l.finish(source, safety, raw)
}

// prepare unpacks the archive beside the live files and makes the staged set ready to install: the
// database checked, missing keys carried, the erasure markers merged and, with --with-config, the
// archive's config.yaml checked. Nothing live is written.
func (l *restoreLayout) prepare(ctx context.Context, zr *zip.Reader, plan *archivePlan) error {
	reserve := l.cfg.Server.MinFreeDiskBytes()
	for key, need := range plan.needByRoot {
		if free, err := diskutil.FreeBytes(l.root(key).dir); err == nil && (free < need || free-need < reserve) {
			return fmt.Errorf("unpacking needs about %d MB in %s, %d MB is free and %d MB is kept in reserve (server.min_free_disk_mb)", need>>20, l.root(key).dir, free>>20, reserve>>20)
		}
	}
	if err := l.unpack(zr, plan); err != nil {
		return fmt.Errorf("unpacking the archive: %w", err)
	}
	if err := verifyStagedDatabase(ctx, filepath.Join(l.dbRoot().staging(), filepath.Base(l.dbPath))); err != nil {
		return err
	}
	if err := l.carryKeys(); err != nil {
		return err
	}
	if err := l.mergeMarkers(ctx); err != nil {
		return err
	}
	switch {
	case l.withConfig && plan.config == nil:
		fmt.Fprintf(os.Stderr, "note: the archive holds no config.yaml, so %s is left as it is\n", l.cfgPath)
	case !l.withConfig && plan.config != nil:
		if differs, err := configDiffers(plan.config, l.cfgPath); err == nil && differs {
			fmt.Fprintf(os.Stderr, "note: the archive's config.yaml differs from %s and was not applied; add --with-config to apply it\n", l.cfgPath)
		}
	}
	return l.checkRestoredSettings(plan)
}

// checkRestoredSettings works out the settings the restored server will start with (the config.yaml it
// will have, with the archive's config-overrides.json, which the restore installs) and refuses unless
// they put the data folder, the database, uploads and backups where this run puts the files: otherwise
// the restored server would look elsewhere, and the swap and its undo would disagree on the folders.
func (l *restoreLayout) checkRestoredSettings(plan *archivePlan) error {
	cfgFile := l.cfgPath
	if l.withConfig && plan.config != nil {
		cfgFile = filepath.Join(l.root("config").staging(), filepath.Base(l.cfgPath))
	}
	cfg, err := config.Preview(cfgFile, config.OverridesPath(l.root("data").staging()), nil)
	if err != nil {
		return fmt.Errorf("the restored settings do not load (%w); restore without --with-config, or check the archive's config.yaml and %s", err, config.OverridesFileName)
	}
	dbPath := cfg.Database.Path
	if dbPath == "" {
		dbPath = filepath.Join("data", "chatserver.db")
	}
	dataDir, realDB, uploadsDir, backupDir, err := restorePaths(cfg, dbPath)
	if err != nil {
		return fmt.Errorf("the restored settings: %w", err)
	}
	for _, p := range []struct{ what, restored, now string }{
		{"the data folder", dataDir, l.dataDir}, {"the database", realDB, l.dbPath},
		{"the uploads folder", uploadsDir, l.uploadsDir}, {"the backup folder", backupDir, l.backupDir},
	} {
		if p.restored != p.now {
			return fmt.Errorf("with the archive's settings (config.yaml and %s) %s would be %s, but it is %s now; set it in the admin panel to where the archive had it, or restore without --with-config, then run this again", config.OverridesFileName, p.what, p.restored, p.now)
		}
	}
	return nil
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

// carryKeys copies into the staged data folder each key file the archive lacks and the live folder has.
func (l *restoreLayout) carryKeys() error {
	stagedData := l.root("data").staging()
	for _, name := range restoreCarriedKeys {
		staged, current := filepath.Join(stagedData, name), filepath.Join(l.dataDir, name)
		if _, err := os.Lstat(staged); err == nil {
			continue
		}
		data, err := os.ReadFile(current) //nolint:gosec // G304: a key file in the configured data folder
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return fmt.Errorf("reading the live %s: %w", name, err)
		}
		if err := os.WriteFile(staged, data, 0o600); err != nil { //nolint:gosec // G703: a fixed key name in the restore's own staging folder
			return fmt.Errorf("carrying %s: %w", name, err)
		}
		fmt.Fprintf(os.Stderr, "note: the archive has no %s; the server's current one is kept\n", name)
	}
	return nil
}

// mergeMarkers replaces the archive's erasure marker file with the union of it and the live one, under
// the erasure key the restored server will run with, so no erasure or retention sweep recorded after the
// archive was taken is lost by restoring it.
func (l *restoreLayout) mergeMarkers(ctx context.Context) error {
	stagedData := l.root("data").staging()
	if os.Getenv(erasureKeyEnv) == "" && !exists(filepath.Join(stagedData, "erasure.key")) {
		return fmt.Errorf("neither the archive nor %s holds erasure.key, and %s is not set; run the command with the %s the server runs with", l.dataDir, erasureKeyEnv, erasureKeyEnv)
	}
	key, err := auth.LoadOrGenerateErasureKey(stagedData)
	if err != nil {
		return fmt.Errorf("the restored erasure key: %w", err)
	}
	archived := filepath.Join(stagedData, filepath.FromSlash(restoreMarkersRel))
	if err := os.MkdirAll(filepath.Dir(archived), 0o700); err != nil {
		return fmt.Errorf("creating %s: %w", filepath.Dir(archived), err)
	}
	merged := filepath.Join(filepath.Dir(archived), ".markers-merged.sqlite")
	live := filepath.Join(l.dataDir, filepath.FromSlash(restoreMarkersRel))
	outcome, err := db.MergeMarkerFilesForRestore(ctx, live, archived, merged, key)
	if errors.Is(err, db.ErrMarkerKeyMismatch) || errors.Is(err, db.ErrMarkerKeyUnverified) {
		return fmt.Errorf("%w. The erasure key the restored server would run with (the archive's erasure.key, or OWNCORD_ERASURE_KEY) is not the one these erasure markers were written under, so they could not be kept and erased accounts could come back. Restore with the erasure key those markers were written under (docs/security.md, \"Erasure marker key\")", err)
	}
	if err != nil {
		return fmt.Errorf("carrying the erasure markers: %w", err)
	}
	if outcome.SkippedLive {
		fmt.Fprintln(os.Stderr, "note: the current erasure marker file was written under another erasure key and holds no markers, so it was not kept")
	}
	if outcome.SkippedArchived {
		fmt.Fprintln(os.Stderr, "note: the archive's erasure marker file was written under another erasure key and holds no markers, so it was not kept")
	}
	if !outcome.Wrote && !outcome.SkippedArchived {
		return nil
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Remove(archived + suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("replacing the archive's marker file: %w", err)
		}
	}
	if !outcome.Wrote {
		return nil
	}
	if err := os.Rename(merged, archived); err != nil {
		return fmt.Errorf("replacing the archive's marker file: %w", err)
	}
	return nil
}

// safetyArchive writes the pre-restore archive of the live files: from a snapshot of the live database
// when it is readable, otherwise (raw) with its files as they lie.
func (l *restoreLayout) safetyArchive(ctx context.Context) (path string, raw bool, err error) {
	var live *db.DB
	if db.CheckBackupIntegrity(ctx, l.dbPath) == nil {
		opened, err := db.OpenShared(l.dbPath)
		if err != nil {
			return "", false, fmt.Errorf("opening the live database: %w", err)
		}
		defer opened.Close() //nolint:errcheck
		opened.SetBackupDiskReserve(l.cfg.Server.MinFreeDiskBytes())
		live = opened
	} else {
		fmt.Fprintln(os.Stderr, "warning: the live database is missing or unreadable; the pre-restore archive keeps its files as they are")
	}
	path, err = admin.WritePreRestoreArchive(ctx, l.cfg, l.cfgPath, live)
	if err != nil {
		return "", false, fmt.Errorf("writing the pre-restore archive: %w", err)
	}
	return path, live == nil, nil
}

// finish commits the swap by removing the journal, records the outcome for the next start's admin
// attention panel, then clears the working folders and trims old pre-restore archives. A journal that
// cannot be removed leaves everything in place, so the next run undoes the swap whole and redoes it.
func (l *restoreLayout) finish(source, safety string, raw bool) int {
	if err := removeRestoreJournal(l.dataDir); err != nil {
		fmt.Fprintf(os.Stderr, "error: the files were swapped, but %v; the server will not start until \"chatserver restore --force %s\" runs again\n", err, source)
		return 1
	}
	res := db.RestoreResult{Status: db.RestoreStatusApplied, Backup: filepath.Base(source), AppliedAt: time.Now().UTC()}
	if err := db.RecordRestoreResult(l.dbPath, res); err != nil {
		fmt.Fprintf(os.Stderr, "warning: could not record the result for the admin panel: %v\n", err)
	}
	l.clearLeftovers()
	fmt.Printf("restored %s from %s\n", l.dataDir, source)
	if safety != "" {
		if removed, err := admin.PruneSafetyCopies(l.backupDir, admin.SafetyCopiesKept, safety, source); err != nil {
			fmt.Fprintf(os.Stderr, "warning: could not prune old safety copies: %v\n", err)
		} else if len(removed) > 0 {
			fmt.Printf("pruned %d old safety copies\n", len(removed))
		}
		if raw {
			fmt.Printf("pre-restore archive of the previous files: %s. It holds the unreadable database as it lay, so restoring it is refused while that database stays unreadable; take what you need from it by hand\n", safety)
		} else {
			fmt.Printf("pre-restore archive of the previous files: %s (restore it the same way to go back)\n", safety)
		}
	}
	fmt.Println("start the server to load the restored data")
	return 0
}
