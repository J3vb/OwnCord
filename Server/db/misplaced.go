package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Earlier versions put a path into its file: URI unescaped, so SQLite cut it at the first '#' or
// '?' and decoded %XX: /srv/my#chat/data/chatserver.db was really /srv/my. This file finds what
// they left at such a path.

// ErrDatabaseMisplaced is the refusal to open an empty or older database at the configured path
// while the one an earlier version really used lies elsewhere.
var ErrDatabaseMisplaced = errors.New("the database is not at its configured path")

// fileURI is the file: URI, without parameters, that makes SQLite open exactly path. A leading //
// (a network share) needs an empty authority before it, or its first part is read as one. A path that
// is a URI already is the caller's to escape.
func fileURI(path string) string {
	if strings.HasPrefix(path, "file:") {
		return path
	}
	if strings.HasPrefix(path, "//") {
		path = "//" + path
	}
	return "file:" + uriPathEscaper.Replace(path)
}

// unescapedTarget is the file SQLite opened for "file:"+path, or "" when that was path itself.
func unescapedTarget(path string) string {
	if strings.HasPrefix(path, "file:") {
		return ""
	}
	cut := path
	if i := strings.IndexAny(cut, "?#"); i >= 0 {
		cut = cut[:i]
	}
	var out strings.Builder
	for i := 0; i < len(cut); i++ {
		if cut[i] == '%' && i+2 < len(cut) {
			if octet, err := strconv.ParseUint(cut[i+1:i+3], 16, 8); err == nil {
				if octet == 0 {
					break // SQLite ignores the rest of the path after %00.
				}
				out.WriteByte(byte(octet))
				i += 2
				continue
			}
		}
		out.WriteByte(cut[i])
	}
	if out.String() == path {
		return ""
	}
	return out.String()
}

// pathConfirmedSuffix names the file beside a database that settles which of two databases is right.
// An operator creates it empty to keep the one at the configured path; the server then records in it
// the other file as it was, so a file that changes or turns up later is asked about again.
const pathConfirmedSuffix = ".path-confirmed"

// refuseMisplacedDatabase returns ErrDatabaseMisplaced when an earlier version's database lies at
// the unescaped target of path, unless the operator chose the one at path. It changes nothing: two
// installations can share that file, and an earlier version's restore wrote path while the server
// went on using the other, so only the operator can choose.
func refuseMisplacedDatabase(path string) error {
	old := misplacedFile(path)
	if old == "" {
		return nil
	}
	ours, err := hasTable(old, "schema_versions")
	oldAbs, pathAbs := absOrSame(old), absOrSame(path)
	if err != nil {
		return fmt.Errorf("%w: could not check %s, which an earlier version may have used instead of %s: %w",
			ErrDatabaseMisplaced, oldAbs, pathAbs, err)
	}
	if !ours {
		return nil
	}
	const doc = `See "Moving a misplaced database" in docs/server-configuration.md before you move or delete anything`
	base := sidecarBase(path)
	// A restore interrupted mid-swap has parked the configured database; the apply puts it back.
	if !hasContent(path) && !hasContent(base+restoreRollbackSuffix) {
		return fmt.Errorf("%w: an earlier version kept it in %s because the configured path %s contains #, ? or %%. Nothing was changed. Stop every OwnCord server that uses that file, move it to the configured path together with its -wal and -shm files if they exist, and start again. %s",
			ErrDatabaseMisplaced, oldAbs, pathAbs, doc)
	}
	confirm := base + pathConfirmedSuffix
	if chosen, err := os.ReadFile(confirm); err == nil && (len(chosen) == 0 || string(chosen) == fileState(old)) {
		slog.Warn("db: another database lies where an earlier version would have kept this one; it is not used",
			"path", pathAbs, "last_changed", lastWrite(path), "other_file", oldAbs, "other_last_changed", lastWrite(old))
		return nil
	}
	return fmt.Errorf("%w: an earlier version used %s (last changed %s), but the configured path %s holds a database too (last changed %s). Nothing was changed. Choose which one this server goes on with; to keep the one at the configured path, make %s an empty file, but if the other file started out empty or belongs to another server, move that one away instead. %s",
		ErrDatabaseMisplaced, oldAbs, lastWrite(old).Format(time.RFC3339), pathAbs, lastWrite(path).Format(time.RFC3339), absOrSame(confirm), doc)
}

// fileState names a database file and when it last changed.
func fileState(path string) string {
	return absOrSame(path) + "\n" + lastWrite(path).UTC().Format(time.RFC3339Nano) + "\n"
}

// recordDatabaseChoice replaces the operator's empty file with the state of the database not chosen,
// or removes it when there is none, so the choice covers only what the operator saw. Only the
// server's own open does this.
func recordDatabaseChoice(path string, serverOpen bool) {
	confirm := sidecarBase(path) + pathConfirmedSuffix
	if !serverOpen || unescapedTarget(path) == "" || !fileExists(confirm) {
		return
	}
	var err error
	if old := misplacedFile(path); old != "" {
		err = writeFileAtomic(confirm, []byte(fileState(old)))
	} else {
		err = removeIfPresent(confirm)
	}
	if err != nil {
		slog.Warn("db: could not record which database was chosen", "path", confirm, "error", err)
	}
}

// sidecarBase is the real database file, behind any symlink, that path's sidecar files sit beside.
func sidecarBase(path string) string {
	p, err := dbFilePath(path)
	if err != nil {
		return path
	}
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		return resolved
	}
	return resolveDangling(p)
}

func hasContent(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Size() > 0
}

// misplacedFile is the SQLite file at the unescaped target of path; "" when there is none or path
// already leads to it.
func misplacedFile(path string) string {
	old := unescapedTarget(path)
	if old == "" {
		return ""
	}
	oldInfo, err := os.Stat(old)
	if errors.Is(err, os.ErrPermission) {
		return old // The caller's own read reports it.
	}
	if err != nil || !oldInfo.Mode().IsRegular() || oldInfo.Size() == 0 {
		return ""
	}
	if info, err := os.Stat(path); err == nil && os.SameFile(info, oldInfo) {
		return ""
	}
	f, err := os.Open(old)
	if err != nil {
		return old
	}
	defer f.Close() //nolint:errcheck
	const magic = "SQLite format 3\x00"
	head := make([]byte, len(magic))
	if _, err := io.ReadFull(f, head); err != nil || string(head) != magic {
		return ""
	}
	return old
}

// lastWrite is the newest modification time of a database file and its non-empty -wal.
func lastWrite(path string) time.Time {
	var newest time.Time
	for _, p := range []string{path, walFilePath(path)} {
		if info, err := os.Stat(p); err == nil && info.Size() > 0 && info.ModTime().After(newest) {
			newest = info.ModTime()
		}
	}
	return newest
}

func absOrSame(path string) string {
	if abs, err := filepath.Abs(path); err == nil {
		return abs
	}
	return path
}

// hasTable reads the SQLite file at path without changing it.
func hasTable(path, table string) (bool, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return false, fmt.Errorf("resolving %s: %w", path, err)
	}
	conn, err := sql.Open("sqlite", readOnlyURI(abs))
	if err != nil {
		return false, fmt.Errorf("opening %s: %w", path, err)
	}
	defer conn.Close() //nolint:errcheck
	var found bool
	if err := conn.QueryRow(`SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?)`, table).Scan(&found); err != nil {
		return false, fmt.Errorf("reading %s: %w", path, err)
	}
	return found, nil
}

var markerTables = [...]string{"deletion_markers", "sequence_floors", "floor_probes", "marker_meta"}

// AdoptMisplaced folds into the store the markers an earlier version wrote outside it: in database
// itself, when both paths were cut to the same file, in a copy a restore set aside
// (CarryMarkersForRestore), or in the file the store's own unescaped path named. adopted reports
// whether any of them was taken over. The first two are dropped once the store holds them; the other file is left
// alone and read again only when it has changed. Markers under another erasure key refuse, as
// OpenMarkerStore does; tables under another key that hold no markers are not taken over.
func (m *MarkerStore) AdoptMisplaced(ctx context.Context, database *DB) (adopted bool, err error) {
	if isMemoryPath(m.path) {
		return false, nil
	}
	if base, ok := strings.CutSuffix(database.walPath, "-wal"); ok {
		if adopted, err = m.adoptFromDatabase(ctx, database, base); err != nil {
			return false, err
		}
	}
	old := misplacedFile(m.path)
	if old == "" {
		return adopted, nil
	}
	seenName, seen := "adopted:"+absOrSame(old), fileState(old)
	var before string
	err = m.sqlDB.QueryRowContext(ctx, `SELECT value FROM marker_meta WHERE name = ?`, seenName).Scan(&before)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return adopted, fmt.Errorf("marker store: reading what was adopted: %w", err)
	}
	if before == seen {
		return adopted, nil
	}
	has, err := hasTable(old, "deletion_markers")
	if err != nil {
		return adopted, fmt.Errorf("marker store: %w", err)
	}
	if !has {
		return adopted, nil
	}
	if took, err := m.adoptFrom(ctx, old); err != nil || !took {
		return adopted, err
	}
	if _, err := m.sqlDB.ExecContext(ctx,
		`INSERT INTO marker_meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value`, seenName, seen); err != nil {
		return true, fmt.Errorf("marker store: recording what was adopted: %w", err)
	}
	slog.Warn("erasure markers: took over the markers an earlier version kept in another file; that file is no longer needed for them",
		"path", m.path, "old_file", absOrSame(old))
	return true, nil
}

// adoptFromDatabase takes the markers inside the database file base, and in the copies set aside beside it.
func (m *MarkerStore) adoptFromDatabase(ctx context.Context, database *DB, base string) (adopted bool, err error) {
	carried, err := carriedMarkerFiles(base)
	if err != nil {
		return false, err
	}
	for _, path := range carried {
		took, err := m.adoptFrom(ctx, path)
		if err != nil {
			return false, err
		}
		adopted = adopted || took
		if err := removeAll(path); err != nil {
			return false, fmt.Errorf("marker store: %w", err)
		}
	}
	var inside bool
	if err := database.reader.QueryRowContext(ctx,
		`SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'deletion_markers')`).Scan(&inside); err != nil {
		return false, fmt.Errorf("marker store: looking for markers in the database: %w", err)
	}
	if !inside {
		return adopted, nil
	}
	took, err := m.adoptFrom(ctx, base)
	if err != nil {
		return false, err
	}
	if err := database.dropMarkerTables(ctx); err != nil {
		return false, err
	}
	if !took {
		slog.Info("erasure markers: removed marker tables written under another erasure key from the database; they held no markers", "database", base)
		return adopted, nil
	}
	slog.Warn("erasure markers: took over the markers an earlier version kept inside the database; if this database was put back from a backup, accounts erased after that backup was made may be missing from them",
		"path", m.path)
	return true, nil
}

const carriedMarkersSuffix = ".carried-markers-"

// carriedMarkerFiles lists the copies CarryMarkersForRestore left beside the database file base.
func carriedMarkerFiles(base string) ([]string, error) {
	entries, err := os.ReadDir(filepath.Dir(base))
	if err != nil {
		return nil, fmt.Errorf("marker store: looking for carried markers: %w", err)
	}
	var out []string
	for _, e := range entries {
		n, ok := strings.CutPrefix(e.Name(), filepath.Base(base)+carriedMarkersSuffix)
		if _, err := strconv.ParseInt(n, 10, 64); ok && err == nil {
			out = append(out, filepath.Join(filepath.Dir(base), e.Name()))
		}
	}
	return out, nil
}

// CarryMarkersForRestore must run after the live database is closed and before a restore replaces it.
// It copies marker tables an earlier version kept inside that database to a file beside it, which the
// next start merges into the marker store. A missing or damaged live database carries nothing; any
// other failure means the restore must not go on.
func CarryMarkersForRestore(ctx context.Context, dbPath string) error {
	base := sidecarBase(dbPath)
	if !hasContent(base) {
		return nil
	}
	inside, err := hasTable(base, "deletion_markers")
	if err == nil && !inside {
		return nil
	}
	if err == nil {
		if err = carryMarkerTables(ctx, base); err == nil {
			return nil
		}
	}
	if CheckBackupIntegrity(ctx, base) != nil {
		slog.Warn("restore: the live database is damaged, so erasure markers inside it could not be kept", "error", err)
		return nil //nolint:nilerr // a damaged database is what restores are for
	}
	return fmt.Errorf("keeping the erasure markers inside the live database: %w", err)
}

// carryMarkerTables writes the copy under a working name first, so a crash never leaves half a one.
func carryMarkerTables(ctx context.Context, base string) error {
	tmp := base + ".carrying-markers"
	if err := removeIfPresent(tmp, tmp+"-journal"); err != nil {
		return err
	}
	if err := copyMarkerTables(ctx, base, tmp); err != nil {
		_ = removeIfPresent(tmp, tmp+"-journal")
		return err
	}
	return moveFile(tmp, base+carriedMarkersSuffix+strconv.FormatInt(time.Now().UnixNano(), 10))
}

func (d *DB) dropMarkerTables(ctx context.Context) error {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("marker store: dropping the database's marker tables: %w", err)
	}
	defer tx.Rollback()
	for _, table := range markerTables {
		if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS `+table); err != nil {
			return fmt.Errorf("marker store: dropping the database's marker tables: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("marker store: dropping the database's marker tables: %w", err)
	}
	return nil
}

// adoptFrom merges the marker tables of the SQLite file src into the store. They go through a
// scratch marker file, so OpenMarkerStore upgrades an older layout and checks the key. took is false when
// src is under another key and holds no markers: its floors guard only ids that markers name.
func (m *MarkerStore) adoptFrom(ctx context.Context, src string) (took bool, err error) {
	tmp := m.path + ".misplaced"
	if err := removeAll(tmp); err != nil {
		return false, fmt.Errorf("marker store: %w", err)
	}
	defer func() { _ = removeAll(tmp) }()
	if err := copyMarkerTables(ctx, src, tmp); err != nil {
		return false, fmt.Errorf("marker store: reading the markers in %s: %w", absOrSame(src), err)
	}
	other, err := openMarkerStore(tmp, src, m.key)
	if errors.Is(err, errNoMarkersToAdopt) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("the erasure markers an earlier version kept in %s: %w", absOrSame(src), err)
	}
	defer other.Close() //nolint:errcheck
	if err := mergeMarkerInto(ctx, m, other); err != nil {
		return false, err
	}
	return true, nil
}

func copyMarkerTables(ctx context.Context, src, dst string) error {
	abs, err := filepath.Abs(src)
	if err != nil {
		return fmt.Errorf("resolving path: %w", err)
	}
	createOwnerOnlyIfMissing(dst)
	sqlDB, err := sql.Open("sqlite", fileURI(dst))
	if err != nil {
		return fmt.Errorf("opening the scratch file: %w", err)
	}
	defer sqlDB.Close() //nolint:errcheck
	sqlDB.SetMaxOpenConns(1)
	if _, err := sqlDB.ExecContext(ctx, `ATTACH DATABASE ? AS src`, readOnlyURI(abs)); err != nil {
		return fmt.Errorf("attaching: %w", err)
	}
	tx, err := sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("starting the copy: %w", err)
	}
	defer tx.Rollback()
	for _, table := range markerTables {
		var has bool
		if err := tx.QueryRowContext(ctx,
			`SELECT EXISTS (SELECT 1 FROM src.sqlite_master WHERE type = 'table' AND name = ?)`, table).Scan(&has); err != nil {
			return fmt.Errorf("looking for %s: %w", table, err)
		}
		if !has {
			continue
		}
		if _, err := tx.ExecContext(ctx, `CREATE TABLE main.`+table+` AS SELECT * FROM src.`+table); err != nil {
			return fmt.Errorf("copying %s: %w", table, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("finishing the copy: %w", err)
	}
	return nil
}
