// Package testdb opens in-memory databases built from the real migrations, so
// a test runs against the schema production has.
package testdb

import (
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// Open returns an in-memory database with every production migration applied.
// It is closed when the test finishes.
func Open(tb testing.TB) *db.DB {
	tb.Helper()
	database, err := db.Open(":memory:")
	if err != nil {
		tb.Fatalf("db.Open: %v", err)
	}
	tb.Cleanup(func() { _ = database.Close() })
	if err := db.Migrate(database); err != nil {
		tb.Fatalf("db.Migrate: %v", err)
	}
	return database
}
