package livekitproc

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

func TestVersionAtLeast(t *testing.T) {
	t.Parallel()
	for version, want := range map[string]bool{
		"1.14.0": true, "v1.14.0": true, "1.14.2": true, "1.15.0": true, "2.0.0": true,
		"1.13.11": false, "1.9.99": false, "0.15.0": false,
		"": false, "1.14": false, "1.14.x": false, "latest": false, "1.-14.0": false,
	} {
		if got := versionAtLeast(version, newKeysVersion); got != want {
			t.Errorf("versionAtLeast(%q) = %v, want %v", version, got, want)
		}
	}
}

// fakeVersionBinary writes a binary that answers --version with reply, or fails when reply is empty.
func fakeVersionBinary(t *testing.T, reply string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake")
	}
	bin := filepath.Join(t.TempDir(), "livekit-server")
	body := "#!/bin/sh\nexit 1\n"
	if reply != "" {
		body = "#!/bin/sh\necho '" + reply + "'\n"
	}
	mustDo(t, "write fake binary", os.WriteFile(bin, []byte(body), 0o700))
	return bin
}

// The generated config carries token_revocation and rtc.flexfec only for a livekit-server that takes it: an older one
// refuses to start on the unknown option.
func TestGenerateConfig_NewKeysFollowTheLiveKitVersion(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		cfg  func(t *testing.T) *config.VoiceConfig
		want bool
	}{
		{"built-in pin", func(*testing.T) *config.VoiceConfig { return &config.VoiceConfig{} }, true},
		{"pinned 1.14.1", func(*testing.T) *config.VoiceConfig { return &config.VoiceConfig{LiveKitVersion: "1.14.1"} }, true},
		{"pinned 1.13.11", func(*testing.T) *config.VoiceConfig { return &config.VoiceConfig{LiveKitVersion: "1.13.11"} }, false},
		{"own binary 1.14.0", func(t *testing.T) *config.VoiceConfig {
			return &config.VoiceConfig{LiveKitBinaryPath: fakeVersionBinary(t, "livekit-server version 1.14.0")}
		}, true},
		{"own binary 1.13.11", func(t *testing.T) *config.VoiceConfig {
			return &config.VoiceConfig{LiveKitBinaryPath: fakeVersionBinary(t, "livekit-server version 1.13.11")}
		}, false},
		{"own binary that fails", func(t *testing.T) *config.VoiceConfig {
			return &config.VoiceConfig{LiveKitBinaryPath: fakeVersionBinary(t, "")}
		}, false},
		{"missing binary", func(t *testing.T) *config.VoiceConfig {
			return &config.VoiceConfig{LiveKitBinaryPath: filepath.Join(t.TempDir(), "none")}
		}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg := tc.cfg(t)
			cfg.LiveKitAPIKey, cfg.LiveKitAPISecret, cfg.LiveKitURL = "k", "s", "ws://localhost:7880"
			path, err := New(cfg, &config.TLSConfig{}, t.TempDir()).GenerateConfigForTest()
			mustDo(t, "generateConfig", err)
			content, err := os.ReadFile(path)
			mustDo(t, "ReadFile", err)
			for _, key := range []string{"token_revocation:", "flexfec:"} {
				if got := strings.Contains(string(content), key); got != tc.want {
					t.Errorf("%s present = %v, want %v.\nGot:\n%s", key, got, tc.want, content)
				}
			}
		})
	}
}
