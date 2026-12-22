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

// fileURI is the file: URI, without parameters, that makes SQLite open exactly path.
func fileURI(path string) string { return "file:" + uriPathEscaper.Replace(path) }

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

// refuseMisplacedDatabase returns ErrDatabaseMisplaced when an earlier version's database lies at
// the unescaped target of path and path holds nothing newer. It changes nothing: two installations
// can share that file, so only the operator can say whose it is. The caller holds the process lock.
func refuseMisplacedDatabase(path string) error {
	old := misplacedFile(path)
	if old == "" {
		return nil
	}
	advice := "Stop every OwnCord server that uses it, then move it"
	if info, err := os.Stat(path); err == nil && info.Size() > 0 {
		if !lastWrite(old).After(lastWrite(path)) {
			if ours, err := hasTable(old, "schema_versions"); err == nil && ours {
				slog.Warn("db: an earlier version kept this server's database in another file, which is no longer used; delete it once nothing else needs it",
					"path", path, "old_file", absOrSame(old))
			}
			return nil
		}
		advice = "The file at the configured path is older. To keep that one, move the newer file away; otherwise stop every OwnCord server that uses the newer file, delete the older one with its -wal and -shm files, then move the newer one"
	}
	ours, err := hasTable(old, "schema_versions")
	if err != nil {
		return fmt.Errorf("%w: could not check %s, which an earlier version may have used instead of %s: %w",
			ErrDatabaseMisplaced, absOrSame(old), absOrSame(path), err)
	}
	if !ours {
		return nil
	}
	return fmt.Errorf("%w: an earlier version kept it in %s because the path %s contains #, ? or %%. Nothing was changed. %s, together with its -wal and -shm files if they exist, to the configured path and start again (docs/server-configuration.md, \"Moving a misplaced database\")",
		ErrDatabaseMisplaced, absOrSame(old), absOrSame(path), advice)
}

// misplacedFile is the SQLite file at the unescaped target of path; "" when there is none or path
// already leads to it.
func misplacedFile(path string) string {
	old := unescapedTarget(path)
	if old == "" {
		return ""
	}
	oldInfo, err := os.Stat(old)
	if err != nil || !oldInfo.Mode().IsRegular() || oldInfo.Size() == 0 {
		return ""
	}
	if info, err := os.Stat(path); err == nil && os.SameFile(info, oldInfo) {
		return ""
	}
	f, err := os.Open(old)
	if err != nil {
		return old // The caller's own read reports why.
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
	for _, p := range []string{path, path + "-wal"} {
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
// itself, when both paths were cut to the same file, or in the file the store's own unescaped path
// named. found reports whether there were any. Database's copy is dropped once the store holds it;
// the other file is left alone. Markers under another erasure key refuse, as OpenMarkerStore does.
func (m *MarkerStore) AdoptMisplaced(ctx context.Context, database *DB) (found bool, err error) {
	if isMemoryPath(m.path) {
		return false, nil
	}
	if base, ok := strings.CutSuffix(database.walPath, "-wal"); ok {
		var inside bool
		if err := database.reader.QueryRowContext(ctx,
			`SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'deletion_markers')`).Scan(&inside); err != nil {
			return false, fmt.Errorf("marker store: looking for markers in the database: %w", err)
		}
		if inside {
			if err := m.adoptFrom(ctx, base); err != nil {
				return false, err
			}
			if err := database.dropMarkerTables(ctx); err != nil {
				return false, err
			}
			found = true
		}
	}
	old := misplacedFile(m.path)
	if old == "" {
		return found, nil
	}
	has, err := hasTable(old, "deletion_markers")
	if err != nil {
		return found, fmt.Errorf("marker store: %w", err)
	}
	if !has {
		return found, nil
	}
	if err := m.adoptFrom(ctx, old); err != nil {
		return found, err
	}
	slog.Warn("erasure markers: read the markers an earlier version kept in another file; delete it once nothing else needs it",
		"path", m.path, "old_file", absOrSame(old))
	return true, nil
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
// scratch marker file, so OpenMarkerStore upgrades an older layout and checks the key.
func (m *MarkerStore) adoptFrom(ctx context.Context, src string) error {
	tmp := m.path + ".misplaced"
	if err := removeAll(tmp); err != nil {
		return fmt.Errorf("marker store: %w", err)
	}
	defer func() { _ = removeAll(tmp) }()
	if err := copyMarkerTables(ctx, src, tmp); err != nil {
		return fmt.Errorf("marker store: reading the markers in %s: %w", absOrSame(src), err)
	}
	other, err := OpenMarkerStore(tmp, m.key)
	if err != nil {
		return fmt.Errorf("the erasure markers an earlier version kept in %s: %w", absOrSame(src), err)
	}
	defer other.Close() //nolint:errcheck
	return mergeMarkerInto(ctx, m, other)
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
	for _, table := range markerTables {
		var has bool
		if err := sqlDB.QueryRowContext(ctx,
			`SELECT EXISTS (SELECT 1 FROM src.sqlite_master WHERE type = 'table' AND name = ?)`, table).Scan(&has); err != nil {
			return fmt.Errorf("looking for %s: %w", table, err)
		}
		if !has {
			continue
		}
		if _, err := sqlDB.ExecContext(ctx, `CREATE TABLE main.`+table+` AS SELECT * FROM src.`+table); err != nil {
			return fmt.Errorf("copying %s: %w", table, err)
		}
	}
	return nil
}
