package config_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

func TestBindAddress_DefaultListensEverywhere(t *testing.T) {
	cfg := loadBody(t, "")
	if cfg.Server.BindAddress != "" {
		t.Fatalf("default bind_address = %q, want empty", cfg.Server.BindAddress)
	}
	if got := cfg.Server.ListenAddr(8443); got != ":8443" {
		t.Errorf("ListenAddr(8443) = %q, want \":8443\" (every interface, as before the key existed)", got)
	}
	if got := config.LocalDialHost(cfg.Server.BindAddress); got != "127.0.0.1" {
		t.Errorf("LocalDialHost() = %q, want 127.0.0.1", got)
	}
	if cfg.Server.LoopbackOnly() {
		t.Error("LoopbackOnly() = true for the default")
	}
}

func TestBindAddress_AcceptsIPLiterals(t *testing.T) {
	cases := []struct {
		in, stored, listen, dial string
		loopback                 bool
	}{
		{`"0.0.0.0"`, "0.0.0.0", "0.0.0.0:8443", "127.0.0.1", false},
		{`"::"`, "::", "[::]:8443", "127.0.0.1", false},
		{`"127.0.0.1"`, "127.0.0.1", "127.0.0.1:8443", "127.0.0.1", true},
		{`"::1"`, "::1", "[::1]:8443", "::1", true},
		{`" 192.168.1.10 "`, "192.168.1.10", "192.168.1.10:8443", "192.168.1.10", false},
		{`"::ffff:127.0.0.1"`, "127.0.0.1", "127.0.0.1:8443", "127.0.0.1", true},
		{`"FD00::0001"`, "fd00::1", "[fd00::1]:8443", "fd00::1", false},
	}
	for _, tc := range cases {
		t.Run(tc.in, func(t *testing.T) {
			cfg := loadBody(t, "server:\n  bind_address: "+tc.in+"\n")
			if cfg.Server.BindAddress != tc.stored {
				t.Errorf("bind_address = %q, want %q", cfg.Server.BindAddress, tc.stored)
			}
			if got := cfg.Server.ListenAddr(8443); got != tc.listen {
				t.Errorf("ListenAddr = %q, want %q", got, tc.listen)
			}
			if got := config.LocalDialHost(cfg.Server.BindAddress); got != tc.dial {
				t.Errorf("LocalDialHost = %q, want %q", got, tc.dial)
			}
			if got := cfg.Server.LoopbackOnly(); got != tc.loopback {
				t.Errorf("LoopbackOnly = %v, want %v", got, tc.loopback)
			}
		})
	}
}

func TestBindAddress_RefusesNonLiterals(t *testing.T) {
	cases := map[string]string{
		`"localhost"`:          `"127.0.0.1"`,
		`"chat.example.com"`:   "IP address",
		`"127.0.0.1:8443"`:     "server.port",
		`"[::1]"`:              "without the brackets",
		`"fe80::1%eth0"`:       "zone",
		`"fe80::1"`:            "link-local",
		`"169.254.10.1"`:       "link-local",
		`"256.1.1.1"`:          "IP address",
		`"http://127.0.0.1/"`:  "IP address",
		`"127.0.0.1 10.0.0.1"`: "IP address",
	}
	for in, hint := range cases {
		t.Run(in, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.yaml")
			mustDo(t, "WriteFile", os.WriteFile(path, []byte("server:\n  bind_address: "+in+"\n"), 0o600))
			_, err := config.Load(path)
			if !errors.Is(err, config.ErrInvalidBindAddress) {
				t.Fatalf("Load = %v, want ErrInvalidBindAddress", err)
			}
			if !strings.Contains(err.Error(), hint) {
				t.Errorf("error %q does not carry the hint %q", err, hint)
			}
		})
	}
}

func TestBindAddress_EnvironmentIsValidatedToo(t *testing.T) {
	t.Setenv("OWNCORD_SERVER_BIND_ADDRESS", "::1")
	if cfg := loadBody(t, ""); cfg.Server.BindAddress != "::1" {
		t.Errorf("env bind_address = %q, want ::1", cfg.Server.BindAddress)
	}
	t.Setenv("OWNCORD_SERVER_BIND_ADDRESS", "localhost")
	path := filepath.Join(t.TempDir(), "config.yaml")
	mustDo(t, "WriteFile", os.WriteFile(path, nil, 0o600))
	if _, err := config.Load(path); !errors.Is(err, config.ErrInvalidBindAddress) {
		t.Errorf("Load with OWNCORD_SERVER_BIND_ADDRESS=localhost = %v, want ErrInvalidBindAddress", err)
	}
}

func TestBindAddress_NotEditableFromThePanel(t *testing.T) {
	for _, k := range config.EditableKeys() {
		if k == "server.bind_address" {
			t.Fatal("server.bind_address is panel-editable; a wrong value would lock the panel out")
		}
	}
}

func TestMaxWSConnections_DefaultCeiling(t *testing.T) {
	if got := loadBody(t, "").Server.MaxWSConnections; got != config.DefaultMaxWSConnections || got <= 0 {
		t.Errorf("default max_ws_connections = %d, want the bounded default %d", got, config.DefaultMaxWSConnections)
	}
	if got := loadBody(t, "server:\n  max_ws_connections: 0\n").Server.MaxWSConnections; got != 0 {
		t.Errorf("explicit 0 = %d, want 0 (an owner's no-limit choice survives)", got)
	}
}
