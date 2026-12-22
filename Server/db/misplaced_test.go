package db

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"testing"
	"time"
)

// specialFolders are folder names SQLite reads meaning into when they reach a file: URI unescaped.
func specialFolders() []string {
	names := []string{"my#chat", "my%41chat", "my%chat", "my%23chat"}
	if runtime.GOOS != "windows" {
		names = append(names, "my?chat")
	}
	return names
}

func filesUnder(t *testing.T, root string) []string {
	t.Helper()
	var out []string
	if err := filepath.WalkDir(root, func(p string, e fs.DirEntry, err error) error {
		if err == nil && !e.IsDir() {
			rel, relErr := filepath.Rel(root, p)
			if relErr != nil {
				return relErr
			}
			out = append(out, filepath.ToSlash(rel))
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func mustMkdir(t *testing.T, dir string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	return dir
}

// writeOldDatabase leaves a migrated database at path holding the setting probe=value, with its
// newest rows still in the -wal as after a crash.
func writeOldDatabase(t *testing.T, path, value string, markerKey []byte, record func(*MarkerStore)) {
	t.Helper()
	live := filepath.Join(t.TempDir(), "live.db")
	d, err := Open(live)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close() //nolint:errcheck
	if err := Migrate(d); err != nil {
		t.Fatal(err)
	}
	if markerKey != nil {
		ms, err := OpenMarkerStore(live, markerKey)
		if err != nil {
			t.Fatal(err)
		}
		record(ms)
		if err := ms.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := d.writer.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.writer.Exec(`INSERT INTO settings (key, value) VALUES ('probe', ?)`, value); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal"} {
		if err := copyMarkerFile(live+suffix, path+suffix); err != nil {
			t.Fatal(err)
		}
	}
	if info, err := os.Stat(path + "-wal"); err != nil || info.Size() == 0 {
		t.Fatalf("the old database has no -wal to lose: %v", err)
	}
}

func readProbe(t *testing.T, d *DB) string {
	t.Helper()
	var value string
	err := d.reader.QueryRow(`SELECT value FROM settings WHERE key = 'probe'`).Scan(&value)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		t.Fatal(err)
	}
	return value
}

func moveDatabase(t *testing.T, from, to string) {
	t.Helper()
	for _, suffix := range sqliteSidecars {
		if err := os.Remove(to + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		if err := os.Rename(from+suffix, to+suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
	}
}

func setAge(t *testing.T, path string, age time.Duration) {
	t.Helper()
	when := time.Now().Add(-age)
	for _, p := range []string{path, path + "-wal"} {
		if err := os.Chtimes(p, when, when); err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
	}
}

func TestOpen_KeepsEveryFileInTheConfiguredFolder(t *testing.T) {
	t.Parallel()
	for i, name := range specialFolders() {
		// The name stays out of the subtest's, which t.TempDir puts in root's own path.
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			t.Parallel()
			t.Logf("folder %q", name)
			root := t.TempDir()
			data := mustMkdir(t, filepath.Join(root, name, "data"))
			path := filepath.Join(data, "chatserver.db")
			d, err := Open(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := Migrate(d); err != nil {
				t.Fatal(err)
			}
			if _, err := d.writer.Exec(`INSERT INTO settings (key, value) VALUES ('probe', 'kept')`); err != nil {
				t.Fatal(err)
			}
			markerPath := filepath.Join(data, "erasure", "markers.sqlite")
			ms, err := OpenMarkerStore(markerPath, bytes.Repeat([]byte{1}, 32))
			if err != nil {
				t.Fatal(err)
			}
			if err := errors.Join(ms.Close(), d.Close()); err != nil {
				t.Fatal(err)
			}
			if n, err := countRawMarkers(markerPath); err != nil || n != 0 {
				t.Errorf("countRawMarkers = %d, %v", n, err)
			}

			entries, err := os.ReadDir(root)
			if err != nil {
				t.Fatal(err)
			}
			if len(entries) != 1 {
				t.Errorf("files outside the configured folder: %v", filesUnder(t, root))
			}
			for _, p := range []string{path, markerPath} {
				if info, err := os.Stat(p); err != nil || info.Size() == 0 {
					t.Errorf("%s is missing or empty: %v", p, err)
				}
			}
			if runtime.GOOS != "windows" {
				if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
					t.Errorf("database mode = %v, %v; want 0600", info.Mode(), err)
				}
			}

			d, err = Open(path)
			if err != nil {
				t.Fatalf("reopening: %v", err)
			}
			defer d.Close() //nolint:errcheck
			if got := readProbe(t, d); got != "kept" {
				t.Errorf("probe after reopening = %q", got)
			}
		})
	}
}

// The start-up check is only as good as unescapedTarget's match with SQLite's own URI parser.
func TestUnescapedTarget_MatchesSQLite(t *testing.T) {
	t.Parallel()
	names := []string{
		"plain.db", "a#b.db", "a%41b.db", "a%4", "a%zzb.db", "a%25b.db", "a%23b#c.db", "a%00b.db", "a%c3%a9.db", "100%",
	}
	if runtime.GOOS != "windows" {
		names = append(names, "a?b.db", "a?b#c.db", "a#b?c.db", "a%3Fb.db")
	}
	for i, name := range names {
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			t.Parallel()
			path := filepath.Join(t.TempDir(), name)
			conn, err := sql.Open("sqlite", "file:"+path)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close() //nolint:errcheck
			var used string
			if err := conn.QueryRow(`SELECT file FROM pragma_database_list WHERE name = 'main'`).Scan(&used); err != nil {
				t.Fatal(err)
			}
			want := unescapedTarget(path)
			if want == "" {
				want = path
			}
			if filepath.Base(used) != filepath.Base(want) {
				t.Errorf("SQLite opened %q, unescapedTarget says %q", used, want)
			}
		})
	}
	if got := unescapedTarget("file:/srv/a%23b.db"); got != "" {
		t.Errorf("a file: URI has no unescaped target, got %q", got)
	}
}

func TestOpen_RefusesWhileTheDatabaseIsMisplaced(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name        string
		placeholder bool // the empty file earlier versions created at the configured path
	}{{"empty file at the configured path", true}, {"no file at the configured path", false}} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			old := filepath.Join(root, "my")
			writeOldDatabase(t, old, "original", nil, nil)
			before, err := fileSHA256(old)
			if err != nil {
				t.Fatal(err)
			}

			// Two installations whose paths were cut to the same file: neither may take it.
			var paths []string
			for _, name := range []string{"my#chat", "my#other"} {
				path := filepath.Join(mustMkdir(t, filepath.Join(root, name)), "chatserver.db")
				if tc.placeholder {
					if err := os.WriteFile(path, nil, 0o600); err != nil {
						t.Fatal(err)
					}
				}
				paths = append(paths, path)
			}
			for _, path := range paths {
				for what, open := range map[string]func(string) (*DB, error){"Open": Open, "OpenShared": OpenShared} {
					if d, err := open(path); !errors.Is(err, ErrDatabaseMisplaced) {
						if err == nil {
							_ = d.Close()
						}
						t.Fatalf("%s(%s) = %v, want ErrDatabaseMisplaced", what, path, err)
					}
				}
				if info, err := os.Stat(path); err == nil && info.Size() > 0 || tc.placeholder != (err == nil) {
					t.Errorf("a refused open changed %s: %v", path, err)
				}
			}
			if after, err := fileSHA256(old); err != nil || after != before {
				t.Errorf("a refused open changed the old database: %v", err)
			}

			moveDatabase(t, old, paths[0])
			d, err := Open(paths[0])
			if err != nil {
				t.Fatalf("after moving the files: %v", err)
			}
			defer d.Close() //nolint:errcheck
			if got := readProbe(t, d); got != "original" {
				t.Errorf("probe after the move = %q, want the row from the old -wal", got)
			}
		})
	}
}

// A restore made by an earlier version wrote the configured path while the server went on using the
// other file, so only a newer file at the configured path may win.
func TestOpen_TwoDatabasesTheNewerDecides(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name           string
		oldAge, newAge time.Duration
		refuse         bool
	}{
		{"configured file is older", time.Hour, 2 * time.Hour, true},
		{"configured file is newer", 2 * time.Hour, time.Hour, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			old := filepath.Join(root, "my")
			path := filepath.Join(mustMkdir(t, filepath.Join(root, "my#chat")), "chatserver.db")
			writeOldDatabase(t, old, "misplaced", nil, nil)
			writeOldDatabase(t, path, "configured", nil, nil)
			setAge(t, old, tc.oldAge)
			setAge(t, path, tc.newAge)
			d, err := Open(path)
			if tc.refuse {
				if !errors.Is(err, ErrDatabaseMisplaced) {
					t.Fatalf("Open = %v, want ErrDatabaseMisplaced", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			defer d.Close() //nolint:errcheck
			if got := readProbe(t, d); got != "configured" {
				t.Errorf("probe = %q, want the configured file's", got)
			}
		})
	}
}

func TestOpen_IgnoresFilesThatAreNotAnOldDatabase(t *testing.T) {
	t.Parallel()
	for name, create := range map[string]func(t *testing.T, old, path string){
		"nothing there": func(*testing.T, string, string) {},
		"a folder":      func(t *testing.T, old, _ string) { t.Helper(); mustMkdir(t, old) },
		"a text file": func(t *testing.T, old, _ string) {
			t.Helper()
			if err := os.WriteFile(old, []byte("not a database, but long enough to look"), 0o600); err != nil {
				t.Fatal(err)
			}
		},
		"another program's database": func(t *testing.T, old, _ string) {
			t.Helper()
			conn, err := sql.Open("sqlite", old)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close() //nolint:errcheck
			if _, err := conn.Exec(`CREATE TABLE notes (id INTEGER)`); err != nil {
				t.Fatal(err)
			}
		},
		"the configured path links to it": func(t *testing.T, old, path string) {
			t.Helper()
			writeOldDatabase(t, old, "linked", nil, nil)
			if err := os.Symlink(old, path); err != nil {
				t.Skipf("symlinks unavailable: %v", err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			path := filepath.Join(mustMkdir(t, filepath.Join(root, "my#chat")), "chatserver.db")
			create(t, filepath.Join(root, "my"), path)
			d, err := Open(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := d.Close(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func recordTestMarker(t *testing.T, userID int64) func(*MarkerStore) {
	return func(ms *MarkerStore) {
		t.Helper()
		token, _, err := ms.RecordPendingAccount(context.Background(), userID, userID+10)
		if err != nil {
			t.Fatal(err)
		}
		if err := ms.ConfirmAccount(context.Background(), token); err != nil {
			t.Fatal(err)
		}
	}
}

func markerTokens(t *testing.T, ms *MarkerStore) []string {
	t.Helper()
	markers, err := ms.Markers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var tokens []string
	for _, m := range markers {
		tokens = append(tokens, m.SubjectToken)
	}
	return tokens
}

// Both paths were cut to the same file, so the moved database carries the marker tables.
func TestAdoptMisplaced_MarkersInsideTheDatabase(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	key := bytes.Repeat([]byte{7}, 32)
	data := mustMkdir(t, filepath.Join(t.TempDir(), "my#chat"))
	path := filepath.Join(data, "chatserver.db")
	writeOldDatabase(t, path, "moved", key, func(ms *MarkerStore) {
		recordTestMarker(t, 41)(ms)
		// The layout before sweeps were named and floors were probed.
		for _, stmt := range []string{`ALTER TABLE deletion_markers DROP COLUMN sweep_id`, `DROP TABLE floor_probes`} {
			if _, err := ms.sqlDB.Exec(stmt); err != nil {
				t.Fatal(err)
			}
		}
	})
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close() //nolint:errcheck
	ms, err := OpenMarkerStore(filepath.Join(data, "erasure", "markers.sqlite"), key)
	if err != nil {
		t.Fatal(err)
	}
	defer ms.Close() //nolint:errcheck
	recordTestMarker(t, 42)(ms)

	// A crash after the merge and before the drop repeats the whole step.
	if err := ms.adoptFrom(ctx, path); err != nil {
		t.Fatal(err)
	}
	for i, wantFound := range []bool{true, false} {
		if found, err := ms.AdoptMisplaced(ctx, d); err != nil || found != wantFound {
			t.Fatalf("AdoptMisplaced call %d = %v, %v; want %v", i+1, found, err, wantFound)
		}
	}
	tokens := markerTokens(t, ms)
	if len(tokens) != 2 || !slices.Contains(tokens, ms.SubjectToken(41)) || !slices.Contains(tokens, ms.SubjectToken(42)) {
		t.Errorf("markers after adopting = %v", tokens)
	}
	if floors, err := ms.SequenceFloors(ctx); err != nil || floors[SequenceFloorUsers] != 52 {
		t.Errorf("floors = %v, %v; want users 52", floors, err)
	}
	for _, table := range markerTables {
		if has, err := hasTable(path, table); err != nil || has {
			t.Errorf("the database still has %s: %v, %v", table, has, err)
		}
	}
	if got := readProbe(t, d); got != "moved" {
		t.Errorf("probe = %q", got)
	}
	if left, err := filepath.Glob(ms.path + ".misplaced*"); err != nil || len(left) > 0 {
		t.Errorf("scratch files left: %v, %v", left, err)
	}
}

func TestAdoptMisplaced_RefusesMarkersUnderAnotherKey(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	path := filepath.Join(data, "chatserver.db")
	writeOldDatabase(t, path, "moved", bytes.Repeat([]byte{7}, 32), recordTestMarker(t, 41))
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close() //nolint:errcheck
	ms, err := OpenMarkerStore(filepath.Join(data, "erasure", "markers.sqlite"), bytes.Repeat([]byte{8}, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer ms.Close() //nolint:errcheck
	if _, err := ms.AdoptMisplaced(context.Background(), d); !errors.Is(err, ErrMarkerKeyMismatch) {
		t.Fatalf("AdoptMisplaced = %v, want ErrMarkerKeyMismatch", err)
	}
	if has, err := hasTable(path, "deletion_markers"); err != nil || !has {
		t.Errorf("a refused adoption dropped the markers: %v, %v", has, err)
	}
	if tokens := markerTokens(t, ms); len(tokens) != 0 {
		t.Errorf("a refused adoption merged %v", tokens)
	}
}

// Only the data folder's path was cut: the markers lie alone in the other file, which stays.
func TestAdoptMisplaced_MarkersInAnotherFile(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	key := bytes.Repeat([]byte{7}, 32)
	root := t.TempDir()
	old := filepath.Join(root, "my")
	before, err := OpenMarkerStore(old, key)
	if err != nil {
		t.Fatal(err)
	}
	recordTestMarker(t, 41)(before)
	if err := before.Close(); err != nil {
		t.Fatal(err)
	}
	d, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close() //nolint:errcheck
	ms, err := OpenMarkerStore(filepath.Join(root, "my#chat", "erasure", "markers.sqlite"), key)
	if err != nil {
		t.Fatal(err)
	}
	defer ms.Close() //nolint:errcheck
	if found, err := ms.AdoptMisplaced(ctx, d); err != nil || !found {
		t.Fatalf("AdoptMisplaced = %v, %v", found, err)
	}
	if tokens := markerTokens(t, ms); len(tokens) != 1 || tokens[0] != ms.SubjectToken(41) {
		t.Errorf("markers = %v", tokens)
	}
	if n, err := countRawMarkers(old); err != nil || n != 1 {
		t.Errorf("the old file holds %d markers, %v; want it untouched", n, err)
	}
}
