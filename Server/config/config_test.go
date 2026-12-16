package config_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

func TestLoadDefaults(t *testing.T) {
	// When no config file exists, Load should return defaults.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() with missing file returned error", err)

	tests := []struct {
		name string
		got  any
		want any
	}{
		{"Server.Port", cfg.Server.Port, 8443},
		{"Server.Name", cfg.Server.Name, "OwnCord Server"},
		{"Server.DataDir", cfg.Server.DataDir, "data"},
		{"Database.Path", cfg.Database.Path, "data/chatserver.db"},
		{"TLS.Mode", cfg.TLS.Mode, "self_signed"},
		{"Upload.MaxSizeMB", cfg.Upload.MaxSizeMB, 100},
		{"Upload.StorageDir", cfg.Upload.StorageDir, "data/uploads"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if tc.got != tc.want {
				t.Errorf("got %v, want %v", tc.got, tc.want)
			}
		})
	}
}

func TestLoadGeneratesDefaultFile(t *testing.T) {
	// When no config file exists, Load should write a default config.yaml.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	_, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if _, statErr := os.Stat(cfgPath); os.IsNotExist(statErr) {
		t.Error("Load() did not generate default config.yaml")
	}
}

func TestLoadMergesYAML(t *testing.T) {
	// When a YAML file exists with overrides, they should be merged with defaults.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := `
server:
  port: 9000
  name: "My Custom Server"
database:
  path: "custom/path.db"
`
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if cfg.Server.Port != 9000 {
		t.Errorf("Server.Port = %d, want 9000", cfg.Server.Port)
	}
	if cfg.Server.Name != "My Custom Server" {
		t.Errorf("Server.Name = %q, want 'My Custom Server'", cfg.Server.Name)
	}
	if cfg.Database.Path != "custom/path.db" {
		t.Errorf("Database.Path = %q, want 'custom/path.db'", cfg.Database.Path)
	}
	// Non-overridden defaults should still be present.
	if cfg.Server.DataDir != "data" {
		t.Errorf("Server.DataDir = %q, want 'data'", cfg.Server.DataDir)
	}
	if cfg.Upload.MaxSizeMB != 100 {
		t.Errorf("Upload.MaxSizeMB = %d, want 100", cfg.Upload.MaxSizeMB)
	}
}

func TestLoadEnvironmentVariableOverrides(t *testing.T) {
	// Environment variables with OWNCORD_ prefix should override config values.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	t.Setenv("OWNCORD_SERVER_PORT", "7777")
	t.Setenv("OWNCORD_SERVER_NAME", "Env Server")
	t.Setenv("OWNCORD_DATABASE_PATH", "env/path.db")
	t.Setenv("OWNCORD_TLS_MODE", "manual")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if cfg.Server.Port != 7777 {
		t.Errorf("Server.Port = %d, want 7777", cfg.Server.Port)
	}
	if cfg.Server.Name != "Env Server" {
		t.Errorf("Server.Name = %q, want 'Env Server'", cfg.Server.Name)
	}
	if cfg.Database.Path != "env/path.db" {
		t.Errorf("Database.Path = %q, want 'env/path.db'", cfg.Database.Path)
	}
	if cfg.TLS.Mode != "manual" {
		t.Errorf("TLS.Mode = %q, want 'manual'", cfg.TLS.Mode)
	}
}

func TestLoadInvalidYAML(t *testing.T) {
	// Malformed YAML (bad indentation/tab mix) should return an error.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	// Tabs in YAML indentation are illegal per the YAML spec.
	invalidYAML := "server:\n\tport: 9000\n"
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(invalidYAML), 0o644))

	_, err := config.Load(cfgPath)
	if err == nil {
		t.Error("Load() with invalid YAML should return error, got nil")
	}
}

func TestLoadTLSModeValues(t *testing.T) {
	// Test that all valid TLS modes are accepted.
	validModes := []string{"self_signed", "acme", "manual", "off"}

	for _, mode := range validModes {
		t.Run(mode, func(t *testing.T) {
			tmpDir := t.TempDir()
			cfgPath := filepath.Join(tmpDir, "config.yaml")

			yaml := "tls:\n  mode: " + mode + "\n"
			mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

			cfg, err := config.Load(cfgPath)
			mustDo(t, "Load() returned error", err)
			if cfg.TLS.Mode != mode {
				t.Errorf("TLS.Mode = %q, want %q", cfg.TLS.Mode, mode)
			}
		})
	}
}

func TestLoadEnvVarNoUnderscore(t *testing.T) {
	// Test an env var that maps to a top-level key (no section separator).
	// OWNCORD_PORT (no second underscore) — should not crash, just map to "port".
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	t.Setenv("OWNCORD_PORT", "1234")

	// Load should succeed without panicking.
	_, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
}

func TestLoadEnvVarStorageDir(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	t.Setenv("OWNCORD_UPLOAD_STORAGE_DIR", "/mnt/data/uploads")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Upload.StorageDir != "/mnt/data/uploads" {
		t.Errorf("Upload.StorageDir = %q, want '/mnt/data/uploads'", cfg.Upload.StorageDir)
	}
}

func TestLoadTLSCertAndKeyFields(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := `
tls:
  mode: "manual"
  cert_file: "/etc/ssl/cert.pem"
  key_file: "/etc/ssl/key.pem"
  domain: "example.com"
`
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.TLS.CertFile != "/etc/ssl/cert.pem" {
		t.Errorf("TLS.CertFile = %q, want '/etc/ssl/cert.pem'", cfg.TLS.CertFile)
	}
	if cfg.TLS.KeyFile != "/etc/ssl/key.pem" {
		t.Errorf("TLS.KeyFile = %q, want '/etc/ssl/key.pem'", cfg.TLS.KeyFile)
	}
	if cfg.TLS.Domain != "example.com" {
		t.Errorf("TLS.Domain = %q, want 'example.com'", cfg.TLS.Domain)
	}
}

func TestLoadVoiceConfigDefaults(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if cfg.Voice.Quality != "medium" {
		t.Errorf("Voice.Quality = %q, want 'medium'", cfg.Voice.Quality)
	}
	if cfg.Voice.LiveKitURL != "ws://localhost:7880" {
		t.Errorf("Voice.LiveKitURL = %q, want 'ws://localhost:7880'", cfg.Voice.LiveKitURL)
	}
	// Key and secret should be auto-generated (non-empty, not the old defaults).
	if cfg.Voice.LiveKitAPIKey == "" {
		t.Error("Voice.LiveKitAPIKey should be auto-generated, got empty")
	}
	if cfg.Voice.LiveKitAPIKey == config.DefaultLiveKitAPIKey {
		t.Error("Voice.LiveKitAPIKey should not be the well-known default")
	}
	if cfg.Voice.LiveKitAPISecret == "" {
		t.Error("Voice.LiveKitAPISecret should be auto-generated, got empty")
	}
	if cfg.Voice.LiveKitAPISecret == config.DefaultLiveKitAPISecret {
		t.Error("Voice.LiveKitAPISecret should not be the well-known default")
	}
}

func TestLoadVoiceConfigFromYAML(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := `
voice:
  quality: high
  livekit_api_key: "mykey"
  livekit_api_secret: "mysecret"
  livekit_url: "ws://lk.example.com:7880"
  advertise_internal_ip: true
`
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if cfg.Voice.Quality != "high" {
		t.Errorf("Voice.Quality = %q, want 'high'", cfg.Voice.Quality)
	}
	if cfg.Voice.LiveKitAPIKey != "mykey" {
		t.Errorf("Voice.LiveKitAPIKey = %q, want 'mykey'", cfg.Voice.LiveKitAPIKey)
	}
	if cfg.Voice.LiveKitAPISecret != "mysecret" {
		t.Errorf("Voice.LiveKitAPISecret = %q, want 'mysecret'", cfg.Voice.LiveKitAPISecret)
	}
	if cfg.Voice.LiveKitURL != "ws://lk.example.com:7880" {
		t.Errorf("Voice.LiveKitURL = %q, want 'ws://lk.example.com:7880'", cfg.Voice.LiveKitURL)
	}
	if !cfg.Voice.AdvertiseInternalIP {
		t.Error("Voice.AdvertiseInternalIP = false, want true")
	}
}

func TestLoadVoiceAdvertiseInternalIPFromEnv(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte("voice:\n  quality: high\n"), 0o644))

	t.Setenv("OWNCORD_VOICE_ADVERTISE_INTERNAL_IP", "true")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if !cfg.Voice.AdvertiseInternalIP {
		t.Error("Voice.AdvertiseInternalIP = false, want true from env override")
	}
}

func TestLoadEnvOverridesPrecedenceOverYAML(t *testing.T) {
	// Env vars should override values set in the YAML file.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := `
server:
  port: 9000
  name: "YAML Server"
`
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	t.Setenv("OWNCORD_SERVER_PORT", "5555")
	t.Setenv("OWNCORD_SERVER_NAME", "Env Wins")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if cfg.Server.Port != 5555 {
		t.Errorf("Server.Port = %d, want 5555 (env should override YAML)", cfg.Server.Port)
	}
	if cfg.Server.Name != "Env Wins" {
		t.Errorf("Server.Name = %q, want 'Env Wins' (env should override YAML)", cfg.Server.Name)
	}
}

func TestLoadUnreadableConfigFile(t *testing.T) {
	// A config file that exists but can't be read should return an error.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	// Create a directory where a file is expected — os.ReadFile will fail.
	mustDo(t, "failed to create directory", os.Mkdir(cfgPath, 0o755))

	_, err := config.Load(cfgPath)
	if err == nil {
		t.Error("Load() should error when config path is a directory")
	}
}

func TestLoadVoiceDefaultCredentialsCleared(t *testing.T) {
	// When YAML sets the well-known default dev credentials, Load should clear them.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := `
voice:
  livekit_api_key: "devkey"
  livekit_api_secret: "owncord-dev-secret-key-min-32chars"
`
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if cfg.Voice.LiveKitAPIKey != "" {
		t.Errorf("Voice.LiveKitAPIKey = %q, want empty (dev creds should be cleared)", cfg.Voice.LiveKitAPIKey)
	}
	if cfg.Voice.LiveKitAPISecret != "" {
		t.Errorf("Voice.LiveKitAPISecret = %q, want empty (dev creds should be cleared)", cfg.Voice.LiveKitAPISecret)
	}
}

func TestLoadVoiceEmptySectionGetsDefaults(t *testing.T) {
	// An empty voice section in YAML should still get defaults applied.
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := "voice:\n"
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)

	if cfg.Voice.LiveKitURL != "ws://localhost:7880" {
		t.Errorf("Voice.LiveKitURL = %q, want default 'ws://localhost:7880'", cfg.Voice.LiveKitURL)
	}
	if cfg.Voice.Quality != "medium" {
		t.Errorf("Voice.Quality = %q, want default 'medium'", cfg.Voice.Quality)
	}
	// Key and secret should be auto-generated (non-empty).
	if cfg.Voice.LiveKitAPIKey == "" {
		t.Error("Voice.LiveKitAPIKey should be auto-generated, got empty")
	}
	if cfg.Voice.LiveKitAPISecret == "" {
		t.Error("Voice.LiveKitAPISecret should be auto-generated, got empty")
	}
}

func TestIsDefaultVoiceCredentials(t *testing.T) {
	cases := []struct {
		name   string
		key    string
		secret string
		want   bool
	}{
		{"both default", config.DefaultLiveKitAPIKey, config.DefaultLiveKitAPISecret, true},
		{"only key default", config.DefaultLiveKitAPIKey, "custom-secret-long-enough-32chars", true},
		{"only secret default", "custom-key", config.DefaultLiveKitAPISecret, true},
		{"neither default", "custom-key", "custom-secret-long-enough-32chars", false},
		{"both empty", "", "", false},
		{"env.example placeholders", "change-me-api-key", "change-me-api-secret-must-be-at-least-32-characters", true},
		{"only key placeholder", "change-me-api-key", "custom-secret-long-enough-32chars", true},
		{"only secret placeholder", "custom-key", "change-me-api-secret-must-be-at-least-32-characters", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			v := &config.VoiceConfig{
				LiveKitAPIKey:    tc.key,
				LiveKitAPISecret: tc.secret,
			}
			got := config.IsDefaultVoiceCredentials(v)
			if got != tc.want {
				t.Errorf("IsDefaultVoiceCredentials() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestLoadGitHubToken(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := `
github:
  token: "ghp_test123"
`
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.GitHub.Token != "ghp_test123" {
		t.Errorf("GitHub.Token = %q, want 'ghp_test123'", cfg.GitHub.Token)
	}
}

func TestLoadUploadBoundaryValues(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := "upload:\n  max_size_mb: 0\n"
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Upload.MaxSizeMB != 0 {
		t.Errorf("Upload.MaxSizeMB = %d, want 0", cfg.Upload.MaxSizeMB)
	}
}

// TestLoadUploadNegativeMaxSizeMB pins OC-0425: upload.max_size_mb was never
// range-checked, so a negative value reached storage.Save's
// int64(maxSizeMB)*1024*1024 unchanged. There, a negative N makes
// io.LimitReader read nothing, so io.Copy writes 0 bytes with a nil error and
// the over-size probe (gated on written == maxBytes) never fires for a
// negative maxBytes — the upload is silently discarded and acknowledged as a
// 0-byte success. A negative value must instead fall back to the compiled
// default, the same way every other bounded key does.
func TestLoadUploadNegativeMaxSizeMB(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	yaml := "upload:\n  max_size_mb: -1\n"
	mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Upload.MaxSizeMB != 100 {
		t.Errorf("Upload.MaxSizeMB = %d, want 100 (the compiled default)", cfg.Upload.MaxSizeMB)
	}
}

func TestLoadEnvOverride_EventPersistence(t *testing.T) {
	// event_persistence is the only multi-word config section; cutting the
	// env key at the first underscore produces the dead path
	// event.persistence_enabled and the documented override is silently
	// dropped (docs/server-configuration.md).
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")

	// Enabled defaults to true, so override it to false — the meaningful
	// direction for proving the env path is alive.
	t.Setenv("OWNCORD_EVENT_PERSISTENCE_ENABLED", "false")
	t.Setenv("OWNCORD_EVENT_PERSISTENCE_RETENTION_HOURS", "48")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.EventPersistence.Enabled {
		t.Error("EventPersistence.Enabled = true, want env override false")
	}
	if cfg.EventPersistence.RetentionHours != 48 {
		t.Errorf("EventPersistence.RetentionHours = %d, want 48", cfg.EventPersistence.RetentionHours)
	}
}

func TestLoadRestartMode(t *testing.T) {
	// server.restart_mode drives the self-restart handoff (see main.go's
	// resolveRestartMode): default "auto", overridable via YAML and via
	// OWNCORD_SERVER_RESTART_MODE — the env case pins envKeyToPath's
	// server_restart_mode -> server.restart_mode mapping.
	t.Run("default", func(t *testing.T) {
		cfg, err := config.Load(filepath.Join(t.TempDir(), "config.yaml"))
		mustDo(t, "Load() returned error", err)
		if cfg.Server.RestartMode != "auto" {
			t.Errorf("Server.RestartMode = %q, want %q", cfg.Server.RestartMode, "auto")
		}
	})

	t.Run("yaml override", func(t *testing.T) {
		cfgPath := filepath.Join(t.TempDir(), "config.yaml")
		yaml := "server:\n  restart_mode: \"supervised\"\n"
		mustDo(t, "failed to write yaml", os.WriteFile(cfgPath, []byte(yaml), 0o644))
		cfg, err := config.Load(cfgPath)
		mustDo(t, "Load() returned error", err)
		if cfg.Server.RestartMode != "supervised" {
			t.Errorf("Server.RestartMode = %q, want %q", cfg.Server.RestartMode, "supervised")
		}
	})

	t.Run("env override", func(t *testing.T) {
		t.Setenv("OWNCORD_SERVER_RESTART_MODE", "spawn")
		cfg, err := config.Load(filepath.Join(t.TempDir(), "config.yaml"))
		mustDo(t, "Load() returned error", err)
		if cfg.Server.RestartMode != "spawn" {
			t.Errorf("Server.RestartMode = %q, want %q", cfg.Server.RestartMode, "spawn")
		}
	})
}

// TestLoadBrowserClientHostingDisabledByDefault pins BG-01's first closure
// clause at the configuration boundary: a fresh install hosts no browser
// client unless the owner opts in. Load writes defaultYAML and then loads it
// back, so this covers the shipped template too — an accidentally
// uncommented `browser_client_enabled: true` line fails here, which a test
// that only built defaults() in Go could not see.
func TestLoadBrowserClientHostingDisabledByDefault(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Server.BrowserClientEnabled {
		t.Error("server.browser_client_enabled is true on a fresh install; browser hosting must be owner opt-in (BG-01)")
	}

	written, err := os.ReadFile(cfgPath)
	mustDo(t, "read generated config", err)
	for line := range strings.Lines(string(written)) {
		if trimmed := strings.TrimSpace(line); strings.HasPrefix(trimmed, "browser_client_enabled:") {
			t.Errorf("the shipped template sets the key live: %q — keep it commented so the compiled default wins", trimmed)
		}
	}
}

// TestLoadPushDisabledByDefault pins B5-4's owner gate: a fresh install
// stores no Web Push subscriptions until the owner opts in, modelled on
// TestLoadBrowserClientHostingDisabledByDefault.
func TestLoadPushDisabledByDefault(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Push.Enabled {
		t.Error("push.enabled is true on a fresh install; Web Push must be owner opt-in")
	}
	if cfg.Push.SubscriptionTTLDays != 90 {
		t.Errorf("push.subscription_ttl_days = %d, want 90", cfg.Push.SubscriptionTTLDays)
	}

	written, err := os.ReadFile(cfgPath)
	mustDo(t, "read generated config", err)
	for line := range strings.Lines(string(written)) {
		if strings.TrimSpace(line) == "push:" {
			t.Error("the shipped template sets the push: section live — keep it commented so the compiled default wins")
		}
	}
}

// TestLoadPushDefaultsAndTemplate pins the fresh-install push state: off, no contact, and a shipped
// template that keeps the push keys commented so the compiled defaults win.
func TestLoadPushDefaultsAndTemplate(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Push.Enabled {
		t.Error("push.enabled is true on a fresh install; push must be an owner opt-in")
	}
	if cfg.Push.Contact != "" {
		t.Errorf("push.contact = %q, want empty by default", cfg.Push.Contact)
	}

	written, err := os.ReadFile(cfgPath)
	mustDo(t, "read generated config", err)
	for line := range strings.Lines(string(written)) {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "dispatch_enabled:") || strings.HasPrefix(trimmed, "contact:") {
			t.Errorf("the shipped template sets %q live — keep it commented so the compiled default wins", trimmed)
		}
	}
	if strings.Contains(string(written), "dispatch_enabled") {
		t.Error("the shipped template still mentions the retired push.dispatch_enabled key")
	}
}

// loadYAMLCapturingLog writes body as config.yaml, loads it with the default logger
// capturing every level, and returns the config and the log text.
func loadYAMLCapturingLog(t *testing.T, body string) (*config.Config, string) {
	t.Helper()
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	mustDo(t, "write config", os.WriteFile(cfgPath, []byte(body), 0o600))
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(prev)
	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	return cfg, buf.String()
}

// TestLoadPushRetiredDispatchKey proves a config file that still names the retired
// push.dispatch_enabled loads without error, changes nothing, and is reported like any other unknown
// key, so the operator sees it has no effect.
func TestLoadPushRetiredDispatchKey(t *testing.T) {
	for _, tc := range []struct {
		name string
		yaml string
	}{
		{name: "file false", yaml: "push:\n  enabled: true\n  dispatch_enabled: false\n"},
		{name: "file true", yaml: "push:\n  enabled: true\n  dispatch_enabled: true\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg, out := loadYAMLCapturingLog(t, tc.yaml)
			if !cfg.Push.Enabled {
				t.Error("push.enabled = false, want true")
			}
			if !strings.Contains(out, "unknown key") || !strings.Contains(out, "push.dispatch_enabled") {
				t.Errorf("retired key not reported as unknown; log:\n%s", out)
			}
		})
	}
}

// TestLoadPushRetiredDispatchOverride proves a stored settings override for the retired
// push.dispatch_enabled loads without error and is skipped like any other key the panel cannot edit.
func TestLoadPushRetiredDispatchOverride(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")
	mustDo(t, "write config", os.WriteFile(cfgPath, []byte("server:\n  data_dir: "+filepath.ToSlash(dir)+"\npush:\n  enabled: true\n"), 0o600))
	ovPath := config.OverridesPath(dir)
	mustDo(t, "write overrides", os.WriteFile(ovPath, []byte(`{"push.dispatch_enabled": true}`), 0o600))

	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)
	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if !cfg.Push.Enabled {
		t.Error("push.enabled = false, want true")
	}
	out := buf.String()
	if !strings.Contains(out, "ignoring non-editable key") || !strings.Contains(out, "push.dispatch_enabled") {
		t.Errorf("retired override not reported as skipped; log:\n%s", out)
	}
}

// TestLoadPushContactEnvOverride proves OWNCORD_PUSH_CONTACT reaches config.Push.
func TestLoadPushContactEnvOverride(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	t.Setenv("OWNCORD_PUSH_CONTACT", "ops@example.invalid")
	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Push.Contact != "ops@example.invalid" {
		t.Errorf("push.contact = %q, want the environment value", cfg.Push.Contact)
	}
}

// ─── B5-2: the two bounded storage keys and the applyBounds seam ───────────

// TestLoadStorageBoundsDefaults pins the compiled defaults through a fresh
// Load, the way TestLoadBrowserClientHostingDisabledByDefault does: the
// per-user quota is unlimited (decision 11 — no install changes on upgrade)
// and the headroom floor is the 256 MiB the banner and /health always used.
// The shipped template must keep both keys commented so those defaults win.
func TestLoadStorageBoundsDefaults(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Upload.UserQuotaMB != 0 || cfg.Upload.UserQuotaBytes() != 0 {
		t.Errorf("upload.user_quota_mb = %d (bytes %d), want 0 = unlimited", cfg.Upload.UserQuotaMB, cfg.Upload.UserQuotaBytes())
	}
	if cfg.Server.MinFreeDiskMB != 256 || cfg.Server.MinFreeDiskBytes() != 256<<20 {
		t.Errorf("server.min_free_disk_mb = %d (bytes %d), want 256", cfg.Server.MinFreeDiskMB, cfg.Server.MinFreeDiskBytes())
	}
	written, err := os.ReadFile(cfgPath)
	mustDo(t, "read generated config", err)
	for line := range strings.Lines(string(written)) {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "user_quota_mb:") || strings.HasPrefix(trimmed, "min_free_disk_mb:") {
			t.Errorf("the shipped template sets a storage bound live: %q — keep it commented so the compiled default wins", trimmed)
		}
	}
}

// TestLoadStorageBoundsEnvOverride proves the generic env binding reaches both
// keys — run, not read (B5-3's rule for a new key).
func TestLoadStorageBoundsEnvOverride(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	t.Setenv("OWNCORD_UPLOAD_USER_QUOTA_MB", "512")
	t.Setenv("OWNCORD_SERVER_MIN_FREE_DISK_MB", "1024")
	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Upload.UserQuotaMB != 512 {
		t.Errorf("upload.user_quota_mb = %d, want 512 from the environment", cfg.Upload.UserQuotaMB)
	}
	if cfg.Server.MinFreeDiskMB != 1024 {
		t.Errorf("server.min_free_disk_mb = %d, want 1024 from the environment", cfg.Server.MinFreeDiskMB)
	}
}

// TestLoadPushEnvOverride proves OWNCORD_PUSH_ENABLED and
// OWNCORD_PUSH_SUBSCRIPTION_TTL_DAYS reach config.Push — run, not read
// (server-configuration.md documents both; this is what verifies the claim).
func TestLoadPushEnvOverride(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	t.Setenv("OWNCORD_PUSH_ENABLED", "true")
	t.Setenv("OWNCORD_PUSH_SUBSCRIPTION_TTL_DAYS", "30")
	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if !cfg.Push.Enabled {
		t.Error("push.enabled = false, want true from OWNCORD_PUSH_ENABLED")
	}
	if cfg.Push.SubscriptionTTLDays != 30 {
		t.Errorf("push.subscription_ttl_days = %d, want 30 from the environment", cfg.Push.SubscriptionTTLDays)
	}
}

// TestLoadStorageBoundsAreClamped is the validation seam's contract: an
// out-of-range value is brought into range and Load still succeeds
// (warn-only — a bad number must not brick a working install). A negative
// headroom falls back to the DEFAULT floor, not to 0: clamping it to 0 would
// silently turn the floor off, which is the fail-open the floor exists to
// prevent (an operator who wants it off writes 0). A value past
// MaxInt64>>20 lands on that bound so the byte helper cannot overflow.
func TestLoadStorageBoundsAreClamped(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	yaml := "server:\n  min_free_disk_mb: -5\nupload:\n  user_quota_mb: 9223372036854775807\npush:\n  subscription_ttl_days: 0\n"
	mustDo(t, "WriteFile", os.WriteFile(cfgPath, []byte(yaml), 0o600))
	cfg, err := config.Load(cfgPath)
	if err != nil {
		t.Fatalf("Load() returned error: %v — out-of-range values must warn and clamp, never fail", err)
	}
	if cfg.Server.MinFreeDiskMB != 256 || cfg.Server.MinFreeDiskBytes() == 0 {
		t.Errorf("server.min_free_disk_mb = %d after -5, want the default 256 (a negative floor must not fail open)", cfg.Server.MinFreeDiskMB)
	}
	if cfg.Push.SubscriptionTTLDays != 90 {
		t.Errorf("push.subscription_ttl_days = %d after 0 (below the minimum of 1), want the default 90", cfg.Push.SubscriptionTTLDays)
	}
	pushHigh := filepath.Join(t.TempDir(), "config.yaml")
	mustDo(t, "WriteFile", os.WriteFile(pushHigh, []byte("push:\n  subscription_ttl_days: 5000\n"), 0o600))
	if high, err := config.Load(pushHigh); err != nil || high.Push.SubscriptionTTLDays != 3650 {
		t.Errorf("push.subscription_ttl_days after 5000 = %v, %v; want clamped to 3650", high, err)
	}
	explicitOff := filepath.Join(t.TempDir(), "config.yaml")
	mustDo(t, "WriteFile", os.WriteFile(explicitOff, []byte("server:\n  min_free_disk_mb: 0\n"), 0o600))
	if off, err := config.Load(explicitOff); err != nil || off.Server.MinFreeDiskMB != 0 {
		t.Errorf("an explicit 0 must stay 0 (the operator's opt-out): got %v, err %v", off, err)
	}
	const maxMiB = 9223372036854775807 >> 20
	if cfg.Upload.UserQuotaMB != maxMiB {
		t.Errorf("upload.user_quota_mb = %d, want clamped to %d", cfg.Upload.UserQuotaMB, maxMiB)
	}
	if cfg.Upload.UserQuotaBytes() <= 0 {
		t.Errorf("UserQuotaBytes() = %d after the clamp; the byte helper overflowed", cfg.Upload.UserQuotaBytes())
	}
}

// TestLoadVoiceUDPPortOutOfRangeFallsBackToRange pins that a mistyped
// voice.udp_port in EITHER direction falls back to 0 (the documented
// 50000-60000 range) instead of clamping to 65535: a clamp would run LiveKit
// on a port the owner never chose and never forwarded.
func TestLoadVoiceUDPPortOutOfRangeFallsBackToRange(t *testing.T) {
	for _, tc := range []struct {
		value string
		want  int
	}{{"70000", 0}, {"-5", 0}, {"7882", 7882}} {
		cfgPath := filepath.Join(t.TempDir(), "config.yaml")
		mustDo(t, "WriteFile", os.WriteFile(cfgPath, []byte("voice:\n  udp_port: "+tc.value+"\n"), 0o600))
		cfg, err := config.Load(cfgPath)
		if err != nil {
			t.Fatalf("Load() with udp_port %s returned error: %v", tc.value, err)
		}
		if cfg.Voice.UDPPort != tc.want {
			t.Errorf("voice.udp_port after %s = %d, want %d", tc.value, cfg.Voice.UDPPort, tc.want)
		}
	}
}

// TestLoadReachabilityReportDisabledByDefault pins B6-6's owner gate, modelled
// on TestLoadBrowserClientHostingDisabledByDefault.
//
// The reachability block enumerates every address on every interface. H-8
// already restricted the diagnostics endpoint to admins because it reveals
// network topology; this is the owner's second switch over the most
// topology-revealing part of it, and it is off until they ask for it.
func TestLoadReachabilityReportDisabledByDefault(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if cfg.Server.ReachabilityReportEnabled {
		t.Error("server.reachability_report_enabled is true on a fresh install; the interface enumeration must be owner opt-in (B6-6)")
	}

	written, err := os.ReadFile(cfgPath)
	mustDo(t, "read generated config", err)
	for line := range strings.Lines(string(written)) {
		if trimmed := strings.TrimSpace(line); strings.HasPrefix(trimmed, "reachability_report_enabled:") {
			t.Errorf("the shipped template sets the key live: %q — keep it commented so the compiled default wins", trimmed)
		}
	}
}

// recordingHandler collects the message text of every record emitted through
// it, so a test can assert on what an operator would have been warned about.
type recordingHandler struct {
	mu       sync.Mutex
	messages []string
}

func (h *recordingHandler) Enabled(context.Context, slog.Level) bool { return true }

func (h *recordingHandler) Handle(_ context.Context, r slog.Record) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.messages = append(h.messages, r.Message)
	return nil
}

func (h *recordingHandler) WithAttrs([]slog.Attr) slog.Handler { return h }
func (h *recordingHandler) WithGroup(string) slog.Handler      { return h }

// warned reports whether any collected message mentions substr.
func (h *recordingHandler) warned(substr string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, m := range h.messages {
		if strings.Contains(m, substr) {
			return true
		}
	}
	return false
}

// adminPerimeterWarning is a distinctive phrase from the empty-allowlist
// warning. Asserting on the message rather than on the key name is what keeps
// the test off config.Load's neighbouring trusted_proxies warning, which fires
// for the default config and names the same key, so a key-name assertion would
// fail the defaults half for the wrong reason.
const adminPerimeterWarning = "the /admin IP perimeter is disabled"

// TestLoadWarnsOnEmptyAdminCIDRs pins the warning that fires when
// server.admin_allowed_cidrs is empty.
//
// An empty list is legal YAML but is not the compiled default (private
// networks), and api.AdminIPRestrict admits every address when the list is
// empty — so an operator who empty-lists the key has switched the /admin IP
// perimeter off with nothing to say so. The second half of the test is the
// mirror case: the shipped default must stay silent, or the warning is noise
// on every install and an operator learns to ignore it.
func TestLoadWarnsOnEmptyAdminCIDRs(t *testing.T) {
	rec := &recordingHandler{}
	prev := slog.Default()
	slog.SetDefault(slog.New(rec))
	t.Cleanup(func() { slog.SetDefault(prev) })

	// Defaults first: nothing was configured open, so there is nothing to warn
	// about. This is also the assertion that would catch the check being
	// written the other way round (warning on the default instead of on empty).
	if _, err := config.Load(filepath.Join(t.TempDir(), "config.yaml")); err != nil {
		t.Fatalf("Load() with defaults returned error: %v", err)
	}
	if rec.warned(adminPerimeterWarning) {
		t.Error("Load() warned about the /admin IP perimeter on a fresh install; the compiled default is private networks")
	}

	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	mustDo(t, "write config", os.WriteFile(cfgPath, []byte("server:\n  admin_allowed_cidrs: []\n"), 0o600))
	cfg, err := config.Load(cfgPath)
	mustDo(t, "Load() returned error", err)
	if len(cfg.Server.AdminAllowedCIDRs) != 0 {
		t.Fatalf("config.yaml did not clear the allowlist: got %v", cfg.Server.AdminAllowedCIDRs)
	}
	if !rec.warned(adminPerimeterWarning) {
		t.Error("Load() did not warn that an empty server.admin_allowed_cidrs disables the /admin IP perimeter")
	}
}

// TestLoadDoesNotWarnOnDefaultAdminCIDRs pins that a default config loads
// without a trusted_proxies warning. The relay case is reported where it can
// be told apart: at start-up for a container or TLS off (api's
// warnOnAdminPeerAddress) and at runtime for a proxy sending X-Forwarded-For
// (api.AdminIPRestrict).
func TestLoadDoesNotWarnOnDefaultAdminCIDRs(t *testing.T) {
	rec := &recordingHandler{}
	prev := slog.Default()
	slog.SetDefault(slog.New(rec))
	t.Cleanup(func() { slog.SetDefault(prev) })

	if _, err := config.Load(filepath.Join(t.TempDir(), "config.yaml")); err != nil {
		t.Fatalf("Load() with defaults returned error: %v", err)
	}
	if rec.warned("trusted_proxies is empty") {
		t.Error("Load() with the default admin_allowed_cidrs warned about trusted_proxies on every boot")
	}
}

// TestLoadEventPersistenceBoundsAreClamped: a value past the panel's range in
// config.yaml or the environment is brought into range with a warning, as the
// admin panel would have refused it; Load still succeeds.
func TestLoadEventPersistenceBoundsAreClamped(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	yaml := "event_persistence:\n  batch_size: 9223372036854775807\n  replay_ring_size: 9223372036854775807\n  retention_hours: 9223372036854775807\n  batch_flush_ms: 0\n"
	mustDo(t, "WriteFile", os.WriteFile(cfgPath, []byte(yaml), 0o600))
	t.Setenv("OWNCORD_EVENT_PERSISTENCE_REPLAY_COLD_LIMIT", "9223372036854775807")
	cfg, err := config.Load(cfgPath)
	if err != nil {
		t.Fatalf("Load() returned error: %v — out-of-range values must warn and clamp, never fail", err)
	}
	ep := cfg.EventPersistence
	if ep.BatchSize != 10_000 || ep.ReplayRingSize != 1_000_000 || ep.RetentionHours != 8_760 || ep.ReplayColdLimit != 1_000_000 {
		t.Errorf("event_persistence = %+v, want batch_size 10000, replay_ring_size 1000000, retention_hours 8760, replay_cold_limit 1000000", ep)
	}
	if ep.BatchFlushMs != 100 {
		t.Errorf("batch_flush_ms = %d after 0 (below the minimum of 1), want the default 100", ep.BatchFlushMs)
	}
}

// TestLoadRefusesCatchAllTrustedProxy pins that a trusted-proxy entry covering
// every address fails the load from either the file or the environment, and
// that ordinary proxy hops still load.
func TestLoadRefusesCatchAllTrustedProxy(t *testing.T) {
	write := func(t *testing.T, body string) string {
		t.Helper()
		cfgPath := filepath.Join(t.TempDir(), "config.yaml")
		mustDo(t, "WriteFile", os.WriteFile(cfgPath, []byte(body), 0o600))
		return cfgPath
	}

	for _, entry := range []string{"0.0.0.0/0", "::/0", "::ffff:0.0.0.0/96"} {
		t.Run("file "+entry, func(t *testing.T) {
			cfgPath := write(t, "server:\n  trusted_proxies:\n    - \"10.0.0.2/32\"\n    - \""+entry+"\"\n")
			_, err := config.Load(cfgPath)
			if !errors.Is(err, config.ErrCatchAllTrustedProxy) {
				t.Fatalf("Load() error = %v, want ErrCatchAllTrustedProxy", err)
			}
			if !strings.Contains(err.Error(), entry) {
				t.Errorf("error %q does not name the entry %q", err, entry)
			}
		})
	}

	t.Run("environment", func(t *testing.T) {
		t.Setenv("OWNCORD_SERVER_TRUSTED_PROXIES", "0.0.0.0/0")
		_, err := config.Load(write(t, "server:\n  name: \"x\"\n"))
		if !errors.Is(err, config.ErrCatchAllTrustedProxy) {
			t.Fatalf("Load() error = %v, want ErrCatchAllTrustedProxy", err)
		}
	})

	t.Run("proxy hops load", func(t *testing.T) {
		cfg, err := config.Load(write(t, "server:\n  trusted_proxies:\n    - \"10.0.0.2/32\"\n    - \"172.16.0.0/12\"\n    - \"fd00::1/128\"\n"))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if len(cfg.Server.TrustedProxies) != 3 {
			t.Errorf("TrustedProxies = %v, want the three entries", cfg.Server.TrustedProxies)
		}
	})
}

// TestLoad_ReservedPluginsHTTPAllowlistStillLoads: plugins.http_allowlist is
// reserved (no plugin capability reads it), but a config.yaml that sets it must
// keep loading without error or an unknown-key warning, and keep its value.
func TestLoad_ReservedPluginsHTTPAllowlistStillLoads(t *testing.T) {
	cfg, out := loadYAMLCapturingLog(t, "plugins:\n  enabled: false\n  http_allowlist: [\"api.example.com\"]\n")
	if got := cfg.Plugins.HTTPAllowlist; len(got) != 1 || got[0] != "api.example.com" {
		t.Errorf("plugins.http_allowlist = %q, want [api.example.com]", got)
	}
	if strings.Contains(out, "unknown key") {
		t.Errorf("plugins.http_allowlist was reported as an unknown key; log:\n%s", out)
	}
}

func TestLoadVoiceUDPPortReservedBounds(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		port int
		want int
	}{
		{port: 7880, want: 0},
		{port: 7881, want: 0},
		{port: 7882, want: 7882},
	} {
		t.Run(fmt.Sprintf("port_%d", tc.port), func(t *testing.T) {
			t.Parallel()
			cfgPath := filepath.Join(t.TempDir(), "config.yaml")
			raw := fmt.Sprintf("voice:\n  udp_port: %d\n", tc.port)
			mustDo(t, "WriteFile", os.WriteFile(cfgPath, []byte(raw), 0o600))
			cfg, err := config.Load(cfgPath)
			mustDo(t, "Load()", err)
			if cfg.Voice.UDPPort != tc.want {
				t.Errorf("voice.udp_port = %d after %d, want %d", cfg.Voice.UDPPort, tc.port, tc.want)
			}
		})
	}
}
