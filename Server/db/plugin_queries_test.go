package db_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

// Plugin persistence (migration 015) had no coverage.

func installTestPlugin(t *testing.T, database interface {
	InstallPlugin(ctx context.Context, name, version, manifestJSON string) (int64, error)
}, name string) int64 {
	t.Helper()
	id, err := database.InstallPlugin(context.Background(), name, "1.0.0", `{"name":"`+name+`"}`)
	if err != nil {
		t.Fatalf("InstallPlugin(%s): %v", name, err)
	}
	return id
}

func TestInstallPlugin_AndGetPlugin(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()

	id := installTestPlugin(t, database, "hello")
	if id == 0 {
		t.Fatal("InstallPlugin returned id 0")
	}

	got, err := database.GetPlugin(ctx, id)
	mustDo(t, "GetPlugin", err)
	if got.Name != "hello" {
		t.Errorf("Name = %q, want %q", got.Name, "hello")
	}
	if got.Version != "1.0.0" {
		t.Errorf("Version = %q, want %q", got.Version, "1.0.0")
	}
	if got.Enabled {
		t.Error("Enabled = true; a freshly installed plugin must default to disabled")
	}
	if got.InstalledAt.IsZero() {
		t.Error("InstalledAt is zero; scanPluginRow should have parsed the timestamp")
	}
}

func TestInstallPlugin_ReinstallUpdatesInPlace(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()

	first := installTestPlugin(t, database, "hello")

	// ON CONFLICT(name) DO UPDATE — a reinstall must upgrade the existing row
	// rather than create a second one, and must return the same id (the path
	// where LastInsertId is 0 and the code falls back to a lookup by name).
	second, err := database.InstallPlugin(ctx, "hello", "2.0.0", `{"name":"hello","v":2}`)
	mustDo(t, "InstallPlugin reinstall", err)
	if second != first {
		t.Errorf("reinstall returned id %d, want the original %d", second, first)
	}

	got, err := database.GetPlugin(ctx, first)
	mustDo(t, "GetPlugin", err)
	if got.Version != "2.0.0" {
		t.Errorf("Version = %q after reinstall, want %q", got.Version, "2.0.0")
	}

	all, err := database.ListPlugins(ctx)
	mustDo(t, "ListPlugins", err)
	if len(all) != 1 {
		t.Errorf("ListPlugins len = %d after reinstall, want 1", len(all))
	}
}

func TestEnableDisablePlugin(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	id := installTestPlugin(t, database, "hello")

	mustDo(t, "EnablePlugin", database.EnablePlugin(ctx, id))
	got, err := database.GetPlugin(ctx, id)
	mustDo(t, "GetPlugin", err)
	if !got.Enabled {
		t.Error("Enabled = false after EnablePlugin")
	}

	mustDo(t, "DisablePlugin", database.DisablePlugin(ctx, id))
	got, err = database.GetPlugin(ctx, id)
	mustDo(t, "GetPlugin", err)
	if got.Enabled {
		t.Error("Enabled = true after DisablePlugin")
	}
}

func TestGetPluginByName(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	id := installTestPlugin(t, database, "hello")

	got, err := database.GetPluginByName(ctx, "hello")
	mustDo(t, "GetPluginByName", err)
	if got.ID != id {
		t.Errorf("ID = %d, want %d", got.ID, id)
	}

	_, err = database.GetPluginByName(ctx, "does-not-exist")
	if !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("GetPluginByName on a missing name = %v, want sql.ErrNoRows", err)
	}
}

func TestGetPlugin_Missing(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	_, err := database.GetPlugin(context.Background(), 4242)
	if !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("GetPlugin on a missing id = %v, want sql.ErrNoRows", err)
	}
}

func TestUninstallPlugin_CascadesKV(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	id := installTestPlugin(t, database, "hello")

	if _, err := database.ExecContext(ctx,
		`INSERT INTO plugin_kv (plugin_id, key, value) VALUES (?, ?, ?)`, id, "k", []byte("v")); err != nil {
		t.Fatalf("seed plugin_kv: %v", err)
	}
	mustDo(t, "UninstallPlugin", database.UninstallPlugin(ctx, id))

	if _, err := database.GetPlugin(ctx, id); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("GetPlugin after uninstall = %v, want sql.ErrNoRows", err)
	}

	// plugin_kv has ON DELETE CASCADE; an uninstall must not leave the removed
	// plugin's stored data behind for whatever reinstalls under that id.
	var leftover int
	row := database.QueryRowContext(ctx, `SELECT COUNT(*) FROM plugin_kv WHERE plugin_id = ?`, id)
	mustDo(t, "count plugin_kv", row.Scan(&leftover))
	if leftover != 0 {
		t.Errorf("%d plugin_kv rows survived the uninstall, want 0", leftover)
	}
}

func TestListPlugins_OrderedByName(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()

	empty, err := database.ListPlugins(ctx)
	mustDo(t, "ListPlugins on empty", err)
	if len(empty) != 0 {
		t.Errorf("ListPlugins on empty = %v, want none", empty)
	}

	for _, name := range []string{"zeta", "alpha", "mid"} {
		installTestPlugin(t, database, name)
	}

	got, err := database.ListPlugins(ctx)
	mustDo(t, "ListPlugins", err)
	want := []string{"alpha", "mid", "zeta"}
	if len(got) != len(want) {
		t.Fatalf("ListPlugins len = %d, want %d", len(got), len(want))
	}
	for i, w := range want {
		if got[i].Name != w {
			t.Errorf("ListPlugins[%d].Name = %q, want %q", i, got[i].Name, w)
		}
	}
}

func TestInstallPlugin_ReinstallReturnsCorrectID_AfterOtherWrites(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()

	id1, err := database.InstallPlugin(ctx, "rowid-plugin", "1.0", "{}")
	mustDo(t, "InstallPlugin", err)

	// Other INSERTs on the shared single writer connection move
	// last_insert_rowid past the plugin's id; the upsert's UPDATE branch
	// does not reset it.
	seedUser(t, database, "rowid-mover-1")
	seedUser(t, database, "rowid-mover-2")
	seedUser(t, database, "rowid-mover-3")

	id2, err := database.InstallPlugin(ctx, "rowid-plugin", "2.0", "{}")
	mustDo(t, "InstallPlugin reinstall", err)
	if id2 != id1 {
		t.Errorf("reinstall returned id %d, want %d — EnablePlugin/plugin_kv would target a nonexistent row", id2, id1)
	}
}
