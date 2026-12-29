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
	d := openForTest(t, live)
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

func openForTest(t *testing.T, path string) *DB {
	t.Helper()
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func specialDataFolder(t *testing.T) (dir, dbPath string, key []byte) {
	t.Helper()
	dir = mustMkdir(t, filepath.Join(t.TempDir(), "my#chat"))
	return dir, filepath.Join(dir, "chatserver.db"), bytes.Repeat([]byte{7}, 32)
}

func openStoreIn(t *testing.T, dataDir string, key []byte) *MarkerStore {
	t.Helper()
	ms, err := OpenMarkerStore(filepath.Join(dataDir, "erasure", "markers.sqlite"), key)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ms.Close() })
	return ms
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
			defer d.Close()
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
			defer conn.Close()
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
			paths := make([]string, 0, 2)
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
			defer d.Close()
			if got := readProbe(t, d); got != "original" {
				t.Errorf("probe after the move = %q, want the row from the old -wal", got)
			}
		})
	}
}

// A restore made by an earlier version wrote the configured path while the server went on using the
// other file, so neither may win unasked.
func TestOpen_TwoDatabasesTheOperatorDecides(t *testing.T) {
	t.Parallel()
	key := bytes.Repeat([]byte{7}, 32)
	setUp := func(t *testing.T) (old, path string) {
		t.Helper()
		root := t.TempDir()
		old = filepath.Join(root, "my")
		path = filepath.Join(mustMkdir(t, filepath.Join(root, "my#chat")), "chatserver.db")
		writeOldDatabase(t, old, "misplaced", key, recordTestMarker(t, 41))
		writeOldDatabase(t, path, "configured", nil, nil)
		if _, err := Open(path); !errors.Is(err, ErrDatabaseMisplaced) {
			t.Fatalf("Open = %v, want ErrDatabaseMisplaced", err)
		}
		return old, path
	}
	open := func(t *testing.T, path, want string) *DB {
		t.Helper()
		d := openForTest(t, path)
		if got := readProbe(t, d); got != want {
			t.Errorf("probe = %q, want %q", got, want)
		}
		return d
	}
	t.Run("the other file", func(t *testing.T) {
		t.Parallel()
		old, path := setUp(t)
		moveDatabase(t, old, path)
		open(t, path, "misplaced")
	})
	// The markers written since the restored backup are only in the file that is not kept.
	t.Run("the configured file", func(t *testing.T) {
		t.Parallel()
		_, path := setUp(t)
		if err := os.WriteFile(path+pathConfirmedSuffix, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		d := open(t, path, "configured")
		ms := openStoreIn(t, filepath.Dir(path), key)
		if adopted, err := ms.AdoptMisplaced(context.Background(), d); err != nil || !adopted {
			t.Fatalf("AdoptMisplaced = %v, %v", adopted, err)
		}
		if tokens := markerTokens(t, ms); len(tokens) != 1 || tokens[0] != ms.SubjectToken(41) {
			t.Errorf("markers = %v, want the unused file's", tokens)
		}
	})
}

// The operator's choice covers the other file as it was. A server that went back to an earlier version
// writes there again, and only the operator knows whether that is newer data or an unrelated start.
func TestOpen_AChoiceCoversOnlyTheFileTheOperatorSaw(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	old := filepath.Join(root, "my")
	path := filepath.Join(mustMkdir(t, filepath.Join(root, "my#chat")), "chatserver.db")
	opens := func(when string) {
		t.Helper()
		d, err := Open(path)
		if err != nil {
			t.Fatalf("%s: %v", when, err)
		}
		if err := errors.Join(Migrate(d), d.Close()); err != nil {
			t.Fatalf("%s: %v", when, err)
		}
	}
	refuses := func(when string) {
		t.Helper()
		if _, err := Open(path); !errors.Is(err, ErrDatabaseMisplaced) {
			t.Fatalf("%s: Open = %v, want ErrDatabaseMisplaced", when, err)
		}
	}
	choose := func() {
		t.Helper()
		if err := os.WriteFile(path+pathConfirmedSuffix, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	opens("first start")
	writeOldDatabase(t, old, "later", nil, nil)
	refuses("another database turned up")
	choose()
	opens("chosen")
	opens("the start after the choice")

	// A restore that crashed mid-swap leaves the database parked beside its path.
	moveDatabase(t, path, path+restoreRollbackSuffix)
	opens("after an interrupted restore")
	if !hasContent(path) {
		t.Fatal("the parked database was not put back")
	}

	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(old, later, later); err != nil {
		t.Fatal(err)
	}
	refuses("the other database changed")

	choose()
	moveDatabase(t, old, old+".kept")
	opens("the other database was moved away")
	moveDatabase(t, old+".kept", old)
	refuses("it came back after the choice was spent")

	choose()
	if err := removeAll(path); err != nil {
		t.Fatal(err)
	}
	refuses("the configured database is gone")
}

func TestFileURI_NetworkSharePath(t *testing.T) {
	t.Parallel()
	if got, want := fileURI("//nas/my#chat/a.db"), "file:////nas/my%23chat/a.db"; got != want {
		t.Errorf("fileURI = %q, want %q", got, want)
	}
	if runtime.GOOS == "windows" {
		return
	}
	d, err := Open("/" + filepath.Join(t.TempDir(), "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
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
		"a database that is not a server's": func(t *testing.T, old, _ string) {
			t.Helper()
			ms, err := OpenMarkerStore(old, bytes.Repeat([]byte{1}, 32))
			if err != nil {
				t.Fatal(err)
			}
			if err := ms.Close(); err != nil {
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
	tokens := make([]string, 0, len(markers))
	for _, m := range markers {
		tokens = append(tokens, m.SubjectToken)
	}
	return tokens
}

// Both paths were cut to the same file, so the moved database carries the marker tables.
func TestAdoptMisplaced_MarkersInsideTheDatabase(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	data, path, key := specialDataFolder(t)
	writeOldDatabase(t, path, "moved", key, func(ms *MarkerStore) {
		recordTestMarker(t, 41)(ms)
		// The layout before sweeps were named and floors were probed.
		for _, stmt := range []string{`ALTER TABLE deletion_markers DROP COLUMN sweep_id`, `DROP TABLE floor_probes`} {
			if _, err := ms.sqlDB.Exec(stmt); err != nil {
				t.Fatal(err)
			}
		}
	})
	d := openForTest(t, path)
	ms := openStoreIn(t, data, key)
	recordTestMarker(t, 42)(ms)

	// A crash after the merge and before the drop repeats the whole step.
	if took, err := ms.adoptFrom(ctx, path); err != nil || !took {
		t.Fatalf("adoptFrom = %v, %v", took, err)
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
	d := openForTest(t, path)
	ms := openStoreIn(t, data, bytes.Repeat([]byte{8}, 32))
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

// With no markers there is no erasure to keep, so another key does not refuse; the server's own markers
// and floors stay as they were.
func TestAdoptMisplaced_SkipsEmptyTablesUnderAnotherKey(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	otherKey, key := bytes.Repeat([]byte{7}, 32), bytes.Repeat([]byte{8}, 32)
	root := t.TempDir()
	data := filepath.Join(root, "my#chat")
	path := filepath.Join(data, "chatserver.db")
	floorOnly := func(ms *MarkerStore) {
		if err := ms.RaiseSequenceFloor(ctx, SequenceFloorUsers, 900); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatal(err)
	}
	writeOldDatabase(t, path, "restored", otherKey, floorOnly)
	if err := CarryMarkersForRestore(ctx, path); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(root, "my")
	other, err := OpenMarkerStore(old, otherKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := other.Close(); err != nil {
		t.Fatal(err)
	}

	d := openForTest(t, path)
	ms := openStoreIn(t, data, key)
	recordTestMarker(t, 41)(ms)
	for i := range 2 {
		if adopted, err := ms.AdoptMisplaced(ctx, d); err != nil || adopted {
			t.Fatalf("AdoptMisplaced call %d = %v, %v; want nothing adopted", i+1, adopted, err)
		}
	}
	for _, table := range markerTables {
		if has, err := hasTable(path, table); err != nil || has {
			t.Errorf("the database still has %s: %v, %v", table, has, err)
		}
	}
	if left, err := carriedMarkerFiles(path); err != nil || len(left) != 0 {
		t.Errorf("carried files left: %v, %v", left, err)
	}
	if tokens := markerTokens(t, ms); len(tokens) != 1 || tokens[0] != ms.SubjectToken(41) {
		t.Errorf("markers = %v, want only this server's own", tokens)
	}
	if floors, err := ms.SequenceFloors(ctx); err != nil || floors[SequenceFloorUsers] != 51 {
		t.Errorf("floors = %v, %v; want users 51", floors, err)
	}
	if got := readProbe(t, d); got != "restored" {
		t.Errorf("probe = %q", got)
	}

	// The server using the other file erases an account: now it holds something that must not be skipped.
	again, err := OpenMarkerStore(old, otherKey)
	if err != nil {
		t.Fatal(err)
	}
	recordTestMarker(t, 43)(again)
	if err := again.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := ms.AdoptMisplaced(ctx, d); !errors.Is(err, ErrMarkerKeyMismatch) {
		t.Errorf("AdoptMisplaced after a marker = %v, want ErrMarkerKeyMismatch", err)
	}
}

// A restore set this server's own markers aside and brought in another server's empty tables, or the
// other way round. What was taken over is reported either way.
func TestAdoptMisplaced_OwnMarkersBesideEmptyTablesUnderAnotherKey(t *testing.T) {
	t.Parallel()
	otherKey, key := bytes.Repeat([]byte{7}, 32), bytes.Repeat([]byte{8}, 32)
	nothing := func(*MarkerStore) {}
	for name, ownCarried := range map[string]bool{"own markers carried": true, "own markers in the database": false} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			data := t.TempDir()
			path := filepath.Join(data, "chatserver.db")
			carriedKey, insideKey := otherKey, key
			carried, inside := nothing, recordTestMarker(t, 41)
			if ownCarried {
				carriedKey, insideKey = insideKey, carriedKey
				carried, inside = inside, carried
			}
			writeOldDatabase(t, path, "replaced", carriedKey, carried)
			if err := CarryMarkersForRestore(ctx, path); err != nil {
				t.Fatal(err)
			}
			if err := removeAll(path); err != nil {
				t.Fatal(err)
			}
			writeOldDatabase(t, path, "restored", insideKey, inside)
			d := openForTest(t, path)
			ms := openStoreIn(t, data, key)
			if adopted, err := ms.AdoptMisplaced(ctx, d); err != nil || !adopted {
				t.Fatalf("AdoptMisplaced = %v, %v; want the own markers adopted", adopted, err)
			}
			if tokens := markerTokens(t, ms); len(tokens) != 1 || tokens[0] != ms.SubjectToken(41) {
				t.Errorf("markers = %v, want this server's own", tokens)
			}
			if has, err := hasTable(path, "deletion_markers"); err != nil || has {
				t.Errorf("the database still has marker tables: %v, %v", has, err)
			}
			if left, err := carriedMarkerFiles(path); err != nil || len(left) != 0 {
				t.Errorf("carried files left: %v, %v", left, err)
			}
		})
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
	d := openForTest(t, ":memory:")
	ms := openStoreIn(t, filepath.Join(root, "my#chat"), key)
	if found, err := ms.AdoptMisplaced(ctx, d); err != nil || !found {
		t.Fatalf("AdoptMisplaced = %v, %v", found, err)
	}
	if tokens := markerTokens(t, ms); len(tokens) != 1 || tokens[0] != ms.SubjectToken(41) {
		t.Errorf("markers = %v", tokens)
	}
	if n, err := countRawMarkers(old); err != nil || n != 1 {
		t.Errorf("the old file holds %d markers, %v; want it untouched", n, err)
	}

	// An unchanged file is not read again, so an operator's later floor acknowledgement stands.
	if err := ms.MarkFloorProbed(ctx, SequenceFloorUsers); err != nil {
		t.Fatal(err)
	}
	if adopted, err := ms.AdoptMisplaced(ctx, d); err != nil || adopted {
		t.Fatalf("second AdoptMisplaced = %v, %v; want nothing new", adopted, err)
	}
	if probed, err := ms.FloorProbed(ctx, SequenceFloorUsers); err != nil || !probed {
		t.Errorf("the floor acknowledgement was undone: %v", err)
	}

	// A downgraded server wrote to it again.
	again, err := OpenMarkerStore(old, key)
	if err != nil {
		t.Fatal(err)
	}
	recordTestMarker(t, 43)(again)
	if err := again.Close(); err != nil {
		t.Fatal(err)
	}
	if adopted, err := ms.AdoptMisplaced(ctx, d); err != nil || !adopted {
		t.Fatalf("AdoptMisplaced after a change = %v, %v", adopted, err)
	}
	if tokens := markerTokens(t, ms); !slices.Contains(tokens, ms.SubjectToken(43)) {
		t.Errorf("markers = %v, want the new one too", tokens)
	}
}

// A restore staged before the old database was moved replaces it on the first start that opens it.
func TestApplyStagedRestore_KeepsMarkersInsideTheReplacedDatabase(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	data, path, key := specialDataFolder(t)
	writeOldDatabase(t, path, "live", key, recordTestMarker(t, 41))
	live, err := Open(filepath.Join(t.TempDir(), "source.db"))
	if err != nil {
		t.Fatal(err)
	}
	backups := t.TempDir()
	backup := filepath.Join(backups, "backup.db")
	if err := errors.Join(Migrate(live), live.BackupToSafe(ctx, backup, backups), live.Close()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path+".carrying-markers", []byte("left by a crash"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := StageRestore(ctx, path, backup, StagedRestoreMarker{Backup: "backup.db"}); err != nil {
		t.Fatal(err)
	}

	d := openForTest(t, path)
	if got := readProbe(t, d); got != "" {
		t.Fatalf("probe = %q, the restore was not applied", got)
	}
	ms := openStoreIn(t, data, key)
	if adopted, err := ms.AdoptMisplaced(ctx, d); err != nil || !adopted {
		t.Fatalf("AdoptMisplaced = %v, %v", adopted, err)
	}
	if tokens := markerTokens(t, ms); len(tokens) != 1 || tokens[0] != ms.SubjectToken(41) {
		t.Errorf("markers = %v, want the replaced database's", tokens)
	}
	if left, err := carriedMarkerFiles(path); err != nil || len(left) != 0 {
		t.Errorf("carried files left after adopting: %v, %v", left, err)
	}
}

func TestCarryMarkersForRestore_ADamagedDatabaseDoesNotBlock(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "chatserver.db")
	if err := os.WriteFile(path, bytes.Repeat([]byte("damaged "), 1024), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{path, path + ".missing"} {
		if err := CarryMarkersForRestore(context.Background(), p); err != nil {
			t.Errorf("CarryMarkersForRestore(%s) = %v", filepath.Base(p), err)
		}
	}
	if left, err := carriedMarkerFiles(path); err != nil || len(left) != 0 {
		t.Errorf("carried files = %v, %v", left, err)
	}
}
