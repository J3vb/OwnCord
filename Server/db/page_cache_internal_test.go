package db

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// Readers keep a small page cache each; the single writer keeps the large one.
func TestOpen_ReaderPageCacheSmallerThanWriter(t *testing.T) {
	t.Parallel()
	d, err := Open(filepath.Join(t.TempDir(), "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	for _, tc := range []struct {
		name string
		pool *sql.DB
		want int
	}{{"writer", d.writer, -64000}, {"reader", d.reader, -8000}} {
		var got int
		if err := tc.pool.QueryRow("PRAGMA cache_size").Scan(&got); err != nil {
			t.Fatalf("%s PRAGMA cache_size: %v", tc.name, err)
		}
		if got != tc.want {
			t.Errorf("%s cache_size = %d, want %d", tc.name, got, tc.want)
		}
	}
}
