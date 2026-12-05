package config_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

// unsetEnv removes the variables for the length of the test; t.Setenv(name, "") would set an empty
// value, which the environment layer applies.
func unsetEnv(t *testing.T, names ...string) {
	t.Helper()
	for _, name := range names {
		t.Setenv(name, "")
		mustDo(t, "unset "+name, os.Unsetenv(name))
	}
}

func dirEntries(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	mustDo(t, "read dir", err)
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// A container started with only the data volume has no config.yaml. An offline
// command run there must use the defaults and the OWNCORD_* environment, and
// must not drop a default config.yaml into the working directory the way the
// server's first boot does.
func TestLoadOffline_MissingFileUsesDefaultsAndEnvAndWritesNothing(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")
	t.Setenv("OWNCORD_SERVER_DATA_DIR", filepath.Join(dir, "data"))
	t.Setenv("OWNCORD_DATABASE_PATH", filepath.Join(dir, "env.db"))

	cfg, err := config.LoadOffline(cfgPath)
	mustDo(t, "LoadOffline", err)

	if cfg.Database.Path != filepath.Join(dir, "env.db") {
		t.Errorf("database.path = %q, want the OWNCORD_DATABASE_PATH value", cfg.Database.Path)
	}
	if cfg.Upload.MaxSizeMB != 100 {
		t.Errorf("upload.max_size_mb = %d, want the default 100", cfg.Upload.MaxSizeMB)
	}
	if got := dirEntries(t, dir); len(got) != 0 {
		t.Errorf("LoadOffline wrote %v, want nothing", got)
	}
}

func TestLoadOffline_FileThenOverridesThenEnv(t *testing.T) {
	dataDir := t.TempDir()
	unsetEnv(t, "OWNCORD_SERVER_DATA_DIR", "OWNCORD_DATABASE_PATH")
	cfgPath := writeYAML(t, dataDir, "database:\n  path: \"file.db\"\nupload:\n  max_size_mb: 20\n")
	mustDo(t, "save overrides", config.SaveOverrides(config.OverridesPath(dataDir),
		map[string]any{"upload.max_size_mb": 30}))

	cfg, err := config.LoadOffline(cfgPath)
	mustDo(t, "LoadOffline", err)
	if cfg.Database.Path != "file.db" {
		t.Errorf("database.path = %q, want config.yaml's file.db", cfg.Database.Path)
	}
	if cfg.Upload.MaxSizeMB != 30 {
		t.Errorf("upload.max_size_mb = %d, want the panel override 30 over config.yaml's 20", cfg.Upload.MaxSizeMB)
	}

	t.Setenv("OWNCORD_DATABASE_PATH", "env.db")
	cfg, err = config.LoadOffline(cfgPath)
	mustDo(t, "LoadOffline with env", err)
	if cfg.Database.Path != "env.db" {
		t.Errorf("database.path = %q, want OWNCORD_DATABASE_PATH over config.yaml", cfg.Database.Path)
	}
}

// Voice is the server's concern: an offline command neither needs LiveKit
// credentials nor should print the server's warnings about generating them.
func TestLoadOffline_GeneratesNoLiveKitCredential(t *testing.T) {
	unsetEnv(t, "OWNCORD_VOICE_LIVEKIT_API_KEY", "OWNCORD_VOICE_LIVEKIT_API_SECRET", "OWNCORD_SERVER_DATA_DIR")
	cfgPath := writeYAML(t, t.TempDir(), "voice:\n  livekit_api_key: \"\"\n  livekit_api_secret: \"\"\n")
	cfg, err := config.LoadOffline(cfgPath)
	mustDo(t, "LoadOffline", err)
	if cfg.Voice.LiveKitAPIKey != "" || cfg.Voice.LiveKitAPISecret != "" {
		t.Error("LoadOffline generated a LiveKit credential")
	}
}

func TestLoadOffline_Errors(t *testing.T) {
	dataDir := t.TempDir()
	unsetEnv(t, "OWNCORD_SERVER_DATA_DIR", "OWNCORD_SERVER_PORT")

	bad := writeYAML(t, dataDir, "server: [unclosed\n")
	if _, err := config.LoadOffline(bad); err == nil {
		t.Error("an unparseable config.yaml loaded, want an error")
	}

	good := writeYAML(t, dataDir, "")
	t.Setenv("OWNCORD_SERVER_PORT", "not-a-port")
	if _, err := config.LoadOffline(good); err == nil {
		t.Error("an unholdable OWNCORD_SERVER_PORT loaded, want an error")
	}

	if _, err := config.LoadOffline(t.TempDir()); err == nil {
		t.Error("a directory as config path loaded, want an error")
	}
}
