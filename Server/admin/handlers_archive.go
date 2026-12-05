package admin

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/diskutil"
	"github.com/J3vb/OwnCord/Server/httperr"
)

// archiveName is the download's fixed name; it keeps a browser from confusing two archives.
const archiveName = "owncord-archive.zip"

// archiveWorkPrefix names each build's work dir under the backup dir so the maintenance sweep can reclaim one
// a killed process left.
const archiveWorkPrefix = "owncord-archive-"

// handleArchive serves GET /admin/api/archive: one zip with everything a restore needs that a database backup
// does not (the data directory incl. uploads, key files, erasure markers, TLS material, and config.yaml). The
// live SQLite file is replaced by a VACUUM INTO snapshot, so it is consistent while running.
//
// Owner or RESTORE_BACKUPS holder only: it holds password hashes and key files. The panel uses a single-use
// link (archive_link.go) so the archive is never buffered in the page; this route stays for direct API
// callers.
func handleArchive(database *db.DB, opts SetupOptions, paths backupPaths) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serveArchive(w, r, database, opts, paths, actorFromContext(r))
	})
}

var archiveBusy atomic.Bool

func writeArchiveBusy(w http.ResponseWriter) {
	writeErr(w, http.StatusConflict, httperr.CodeArchiveInProgress, "An archive is already being prepared. Try again when it finishes.")
}

// serveArchive builds and streams the archive for actor (audit attribution); the caller has already
// authorised the request.
func serveArchive(w http.ResponseWriter, r *http.Request, database *db.DB, opts SetupOptions, paths backupPaths, actor int64) {
	if opts.RunningCfg == nil {
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "server configuration unavailable")
		return
	}
	// One archive at a time over build and transfer: two builds would each pass the free-space check before
	// either wrote.
	if !archiveBusy.CompareAndSwap(false, true) {
		writeArchiveBusy(w)
		return
	}
	defer archiveBusy.Store(false)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	deadline := startArchive(w, r, cancel, archiveProgressTimeout, archiveMaxLifetime)
	defer deadline.release()

	// The work dir is under backup.dir, already where backups write, and the snapshot is a VACUUM INTO target.
	if err := os.MkdirAll(paths.dir, 0o750); err != nil {
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "could not prepare the archive")
		return
	}
	work, err := os.MkdirTemp(paths.dir, archiveWorkPrefix)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "could not prepare the archive")
		return
	}
	defer func() { _ = os.RemoveAll(work) }()

	zipPath, err := buildArchive(ctx, database, opts, paths, work)
	if errors.Is(err, errArchiveNoSpace) || errors.Is(err, db.ErrBackupNoSpace) {
		writeErr(w, http.StatusInsufficientStorage, httperr.CodeStorageLowDisk, err.Error())
		return
	}
	if err != nil {
		slog.Error("backup archive build failed", "err", err)
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "could not build the archive")
		return
	}

	f, err := os.Open(zipPath) //nolint:gosec // G304: path is our own temp file
	if err != nil {
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "could not build the archive")
		return
	}
	defer f.Close() //nolint:errcheck
	info, err := f.Stat()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "could not build the archive")
		return
	}

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+archiveName+`"`)
	w.Header().Set("Content-Length", fmt.Sprintf("%d", info.Size()))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")

	slog.Warn("backup archive downloaded", "actor_id", actor, "bytes", info.Size())
	db.WriteAudit(context.WithoutCancel(r.Context()), database, actor, "backup_archive", "server", 0,
		fmt.Sprintf("downloaded full archive (%d bytes)", info.Size()))

	if _, err := io.Copy(deadline, f); err != nil {
		// Headers are committed; the client sees a truncated download. Log it for the operator.
		slog.Warn("backup archive download interrupted", "err", err)
	}
}

// archiveBeforeSnapshotHook, when set, runs between the space check and the
// snapshot; tests use it to land an upload in that window.
var archiveBeforeSnapshotHook func()

// buildArchive writes work/owncord-archive.zip and returns its path. It snapshots the live database with
// VACUUM INTO and walks the data directory wholesale (docs/deployment.md: copy data/, never a hand list),
// replacing the live database file with the snapshot and leaving out the backup directory. Before the
// snapshot it refuses with errArchiveNoSpace if the build would take the backup volume below
// server.min_free_disk_mb; the plan is then retaken so the zip follows the snapshot.
func buildArchive(ctx context.Context, database *db.DB, opts SetupOptions, paths backupPaths, work string) (string, error) {
	return buildArchiveWith(ctx, database, opts, paths, work, archiveBuildOptions{})
}

// archiveBuildOptions tunes buildArchive for the scheduled job, which keeps its archive: the snapshot is
// checked before it is zipped, the file is flushed to disk, and the build leaves extra room on the volume.
type archiveBuildOptions struct {
	// headroomPercent is free space kept above server.min_free_disk_mb, as a percent of the build's size.
	headroomPercent uint64
	// durable checks the snapshot, syncs the finished zip and confirms the zip carries the database.
	durable bool
	// raw archives the database files as they lie (main file, -wal, -shm) instead of a snapshot; the offline
	// restore uses it for a live database it cannot read, which a snapshot would fail on.
	raw bool
	// heldLock is another process-lock file left out: the offline restore holds the base path's open when
	// the panel moved the database.
	heldLock string
}

// archiveOutWrapper, when set, wraps the zip's output; tests use it to fail a write part way, as a disk that
// fills does.
var archiveOutWrapper func(io.Writer) io.Writer

func buildArchiveWith(ctx context.Context, database *db.DB, opts SetupOptions, paths backupPaths, work string, bo archiveBuildOptions) (string, error) {
	cfg := opts.RunningCfg
	snapshot := filepath.Join(work, "snapshot.db")
	plan := func() (*archiveTree, error) {
		t, err := planTrees(ctx, cfg.Server.DataDir, cfg.Upload.StorageDir, paths, work, snapshot, bo.raw)
		if err == nil && bo.heldLock != "" {
			if t.heldLock, err = resolvePath(bo.heldLock); err != nil {
				return nil, fmt.Errorf("resolving the held lock path: %w", err)
			}
		}
		return t, err
	}
	t, err := plan()
	if err != nil {
		return "", err
	}
	need := t.need()
	if err := checkArchiveSpace(work, need, cfg.Server.MinFreeDiskBytes()+need/100*bo.headroomPercent); err != nil {
		return "", err
	}
	if archiveBeforeSnapshotHook != nil {
		archiveBeforeSnapshotHook()
	}
	if !bo.raw {
		if err := snapshotDatabase(ctx, database, snapshot, work, bo.durable); err != nil {
			return "", err
		}
	}
	// Write from a plan taken after the snapshot: an upload lands its file before its row, so every file a
	// snapshotted row names is on disk now, while the first plan may predate it.
	if t, err = plan(); err != nil {
		return "", err
	}

	outPath := filepath.Join(work, archiveName)
	out, err := os.OpenFile(outPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // G304: our own temp path
	if err != nil {
		return "", fmt.Errorf("creating archive: %w", err)
	}
	defer out.Close() //nolint:errcheck
	var sink io.Writer = out
	if archiveOutWrapper != nil {
		sink = archiveOutWrapper(out)
	}
	zw := zip.NewWriter(sink)

	if err := t.write(zw); err != nil {
		_ = zw.Close()
		return "", err
	}
	if err := addConfig(zw, opts.ConfigPath); err != nil {
		_ = zw.Close()
		return "", err
	}
	if err := zw.Close(); err != nil {
		return "", fmt.Errorf("finalizing archive: %w", err)
	}
	if bo.durable {
		if err := out.Sync(); err != nil {
			return "", fmt.Errorf("flushing archive: %w", err)
		}
	}
	if err := out.Close(); err != nil {
		return "", fmt.Errorf("closing archive: %w", err)
	}
	if bo.durable && (!bo.raw || t.dbEntry != "") {
		if err := checkStoredArchive(outPath, t.dbEntry); err != nil {
			return "", err
		}
	}
	return outPath, nil
}

// snapshotDatabase writes the consistent VACUUM INTO copy the archive carries, owner-only, and with
// verify checks it before it is zipped.
func snapshotDatabase(ctx context.Context, database *db.DB, snapshot, work string, verify bool) error {
	if err := database.BackupToSafe(ctx, snapshot, work); err != nil {
		return fmt.Errorf("snapshotting database: %w", err)
	}
	if err := os.Chmod(snapshot, 0o600); err != nil {
		return fmt.Errorf("restricting snapshot: %w", err)
	}
	if verify {
		if err := db.CheckBackupIntegrity(ctx, snapshot); err != nil {
			return fmt.Errorf("snapshot failed verification: %w", err)
		}
	}
	return nil
}

// resolvePath is filepath.Abs with symlinks in the longest existing prefix resolved, so a link below a
// directory cannot carry a path out of it. A dangling link is an error: where it leads is unknown.
func resolvePath(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	rest := ""
	for dir := abs; ; dir = filepath.Dir(dir) {
		if real, err := filepath.EvalSymlinks(dir); err == nil {
			return filepath.Join(real, rest), nil
		}
		if info, err := os.Lstat(dir); err == nil && info.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("%s: dangling symlink", dir)
		}
		if parent := filepath.Dir(dir); parent == dir {
			return abs, nil
		}
		rest = filepath.Join(filepath.Base(dir), rest)
	}
}

func isWithin(path, root string) bool {
	return path == root || strings.HasPrefix(path, root+string(filepath.Separator))
}

// errArchiveNoSpace refuses a build that would take its volume below server.min_free_disk_mb.
var errArchiveNoSpace = errors.New("not enough free disk space in the backup directory to build the archive")

// checkArchiveSpace refuses when writing need bytes under dir would leave less than floor free; unreadable
// free space is not treated as full.
func checkArchiveSpace(dir string, need, floor uint64) error {
	free, err := diskutil.FreeBytes(dir)
	if err == nil && (free < need || free-need < floor) {
		return fmt.Errorf("%w: it needs about %d MB, %d MB is free, and %d MB is kept in reserve (server.min_free_disk_mb)",
			errArchiveNoSpace, need>>20, free>>20, floor>>20)
	}
	return nil
}

// planTrees plans the data directory as "data/..." and uploads outside it as "data/uploads/...". Left out:
// the backup and work dirs, the database's WAL sidecars and process lock file, and in-progress *.tmp files;
// the live database is replaced by the snapshot. Also left out: an offline restore's working folders and journal.
// raw keeps the database files as they lie (archiveBuildOptions.raw).
func planTrees(ctx context.Context, dataDir, uploadsDir string, paths backupPaths, work, snapshot string, raw bool) (*archiveTree, error) {
	absData, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("resolving data dir: %w", err)
	}
	realData, err := filepath.EvalSymlinks(absData)
	if err != nil {
		return nil, fmt.Errorf("resolving data dir: %w", err)
	}
	t := &archiveTree{ctx: ctx, snapshot: snapshot, raw: raw}
	if t.db, err = resolvePath(paths.dbFile); err != nil {
		return nil, fmt.Errorf("resolving database path: %w", err)
	}
	if t.dbLock, err = resolvePath(db.LockFilePath(paths.dbFile)); err != nil {
		return nil, fmt.Errorf("resolving database lock path: %w", err)
	}
	if t.uploads, err = resolvePath(uploadsDir); err != nil {
		return nil, fmt.Errorf("resolving uploads dir: %w", err)
	}
	// The import directory holds a partly received export, not data to restore.
	for _, dir := range []string{paths.dir, work, filepath.Join(dataDir, ImportDirName)} {
		abs, err := resolvePath(dir)
		if err != nil {
			return nil, fmt.Errorf("resolving %s: %w", dir, err)
		}
		t.skip = append(t.skip, abs)
	}

	if err := t.walk(realData, "data"); err != nil {
		return nil, fmt.Errorf("archiving data dir: %w", err)
	}
	if !isWithin(t.uploads, realData) {
		if _, err := os.Stat(t.uploads); err == nil {
			if err := t.walk(t.uploads, "data/uploads"); err != nil {
				return nil, fmt.Errorf("archiving uploads dir: %w", err)
			}
		}
	}
	return t, nil
}

type archiveEntry struct {
	name   string
	src    string
	info   os.FileInfo
	method uint16
}

// archiveTree plans directories into one zip, sharing exclusions and the live-database substitution across
// roots. Uploads are stored as-is: attachments are already-compressed media.
type archiveTree struct {
	ctx           context.Context
	db            string
	dbLock        string
	heldLock      string
	uploads       string
	snapshot      string
	skip          []string
	entries       []archiveEntry
	fileBytes     uint64 // planned file bytes, the database aside
	snapshotAdded bool
	dbEntry       string // the zip entry the database snapshot is written under
	raw           bool   // the database files go in as they lie, with no snapshot
}

// need is roughly the disk space the build takes: every file once in the zip, the database twice (snapshot,
// then its zip copy).
func (t *archiveTree) need() uint64 {
	var dbBytes uint64
	if info, err := os.Stat(t.db); err == nil {
		dbBytes = uint64(info.Size()) //nolint:gosec // G115: a file size is never negative
	}
	return t.fileBytes + 2*dbBytes
}

// write adds the planned entries to zw. A file removed since planning is left out; the snapshot must exist. A
// database outside the data dir still goes at the conventional path the restore docs expect.
func (t *archiveTree) write(zw *zip.Writer) error {
	for _, e := range t.entries {
		if err := t.ctx.Err(); err != nil {
			return err
		}
		if e.src == "" {
			if err := addDir(zw, e.name, e.info); err != nil {
				return err
			}
			continue
		}
		err := addFile(zw, e.name, e.src, e.info, e.method)
		if err != nil && (e.src == t.snapshot || !errors.Is(err, fs.ErrNotExist)) {
			return err
		}
	}
	if t.snapshotAdded {
		return nil
	}
	if t.raw {
		return t.writeRawOutsideDB(zw)
	}
	info, err := os.Stat(t.snapshot)
	if err != nil {
		return err
	}
	t.dbEntry = archiveDataDBEntry
	return addFile(zw, archiveDataDBEntry, t.snapshot, info, zip.Deflate)
}

// writeRawOutsideDB adds a database kept outside the data dir, and its -wal and -shm, as they lie under the
// conventional path; absent files are left out.
func (t *archiveTree) writeRawOutsideDB(zw *zip.Writer) error {
	for _, suffix := range []string{"", "-wal", "-shm"} {
		info, err := os.Stat(t.db + suffix)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if err := addFile(zw, archiveDataDBEntry+suffix, t.db+suffix, info, zip.Deflate); err != nil {
			return err
		}
		if suffix == "" {
			t.dbEntry = archiveDataDBEntry
		}
	}
	return nil
}

func (t *archiveTree) walk(root, prefix string) error {
	return filepath.WalkDir(root, func(path string, d os.DirEntry, walkErr error) error {
		return t.visit(root, prefix, path, d, walkErr)
	})
}

// leftOut reports whether path stays out of the archive, with filepath.SkipDir for a folder skipped whole.
// WAL sidecars are superseded by the snapshot; the lock file holds no data and the running server keeps it
// open (on Windows with no sharing, so it cannot be read); *.tmp files are in-progress writes; the
// restore's working folders and journal belong to no state worth restoring.
func (t *archiveTree) leftOut(root, path string, d os.DirEntry) (bool, error) {
	if !d.IsDir() && ((!t.raw && strings.HasPrefix(path, t.db+"-")) || path == t.dbLock || (t.heldLock != "" && path == t.heldLock) || strings.HasSuffix(path, ".tmp")) {
		return true, nil
	}
	if path != root && IsRestoreWorkName(d.Name()) {
		if d.IsDir() {
			return true, filepath.SkipDir
		}
		return true, nil
	}
	return false, nil
}

// visit plans one entry. root itself is never skipped and must exist; any other entry removed mid-walk (the
// live server deletes uploads and renames temps) is left out rather than failing the archive.
func (t *archiveTree) visit(root, prefix, path string, d os.DirEntry, walkErr error) error {
	if err := t.ctx.Err(); err != nil {
		return err
	}
	vanished := func(err error) bool { return path != root && errors.Is(err, fs.ErrNotExist) }
	if walkErr != nil {
		if vanished(walkErr) {
			return nil
		}
		return walkErr
	}
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return err
	}
	name := filepath.ToSlash(filepath.Join(prefix, rel))
	if out, err := t.leftOut(root, path, d); out {
		return err
	}
	info, err := d.Info()
	if err != nil {
		if vanished(err) {
			return nil
		}
		return err
	}

	if d.IsDir() {
		if rel == "." {
			return nil
		}
		if slices.Contains(t.skip, path) {
			return filepath.SkipDir
		}
		t.entries = append(t.entries, archiveEntry{name: name, info: info})
		return nil
	}
	if !d.Type().IsRegular() {
		return nil // symlinks, sockets and devices are not backed up
	}
	if path == t.db {
		src := t.snapshot
		if t.raw {
			src = path
		}
		t.entries = append(t.entries, archiveEntry{name: name, src: src, info: info, method: zip.Deflate})
		t.snapshotAdded = true
		t.dbEntry = name
		return nil
	}
	method := zip.Deflate
	if isWithin(path, t.uploads) {
		method = zip.Store
	}
	t.entries = append(t.entries, archiveEntry{name: name, src: path, info: info, method: method})
	t.fileBytes += uint64(info.Size()) //nolint:gosec // G115: a file size is never negative
	return nil
}
