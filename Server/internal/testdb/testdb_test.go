package testdb_test

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func TestOpenAppliesProductionMigrations(t *testing.T) {
	database := testdb.Open(t)
	var n int
	err := database.QueryRowContext(context.Background(),
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'roles', 'channels', 'messages')`).Scan(&n)
	if err != nil {
		t.Fatalf("query sqlite_master: %v", err)
	}
	if n != 4 {
		t.Fatalf("core tables present = %d, want 4", n)
	}
	var roles int
	if err := database.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM roles`).Scan(&roles); err != nil {
		t.Fatalf("count roles: %v", err)
	}
	if roles == 0 {
		t.Fatal("migrations seeded no roles")
	}
}
