package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

func TestParseOffline(t *testing.T) {
	cases := []struct {
		name     string
		args     []string
		command  string
		cfgPath  string
		explicit bool
		rest     []string
	}{
		{"default config", []string{"token", "list"}, "token", config.DefaultPath, false, []string{"list"}},
		{"before the command", []string{"--config", "/etc/owncord.yaml", "token", "list"}, "token", "/etc/owncord.yaml", true, []string{"list"}},
		{"after the command", []string{"restore", "--config", "c.yaml", "--force", "b.db"}, "restore", "c.yaml", true, []string{"--force", "b.db"}},
		{"equals form", []string{"config", "--config=c.yaml", "reset-overrides", "--all"}, "config", "c.yaml", true, []string{"reset-overrides", "--all"}},
		{"single dash", []string{"healthcheck", "-config", "c.yaml"}, "healthcheck", "c.yaml", true, []string{}},
		{"single dash equals", []string{"-config=c.yaml", "healthcheck"}, "healthcheck", "c.yaml", true, []string{}},
		{"after -- stays literal", []string{"token", "create", "--", "--config", "x"}, "token", config.DefaultPath, false, []string{"create", "--", "--config", "x"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			inv, ok, err := parseOffline(tc.args)
			if err != nil || !ok {
				t.Fatalf("parseOffline(%q) = ok %v, err %v; want an offline command", tc.args, ok, err)
			}
			if inv.command != tc.command || inv.cfgPath != tc.cfgPath || inv.explicit != tc.explicit {
				t.Errorf("parseOffline(%q) = %+v, want command %q cfgPath %q explicit %v",
					tc.args, inv, tc.command, tc.cfgPath, tc.explicit)
			}
			if !slices.Equal(inv.args, tc.rest) {
				t.Errorf("parseOffline(%q).args = %q, want %q", tc.args, inv.args, tc.rest)
			}
		})
	}
}

// Anything that is not an offline command starts the server, which reads config.yaml in its working
// directory and has no --config: given one, it is refused rather than silently ignored.
func TestParseOffline_ServerStart(t *testing.T) {
	for _, args := range [][]string{nil, {}, {"--unknown"}, {"serve"}} {
		if _, ok, err := parseOffline(args); ok || err != nil {
			t.Errorf("parseOffline(%q) = ok %v, err %v; want the server start path", args, ok, err)
		}
	}
	if _, _, err := parseOffline([]string{"--config", "c.yaml"}); err == nil {
		t.Error("--config with no offline command was accepted, want an error")
	}
}

func TestParseOffline_Misuse(t *testing.T) {
	for _, args := range [][]string{
		{"token", "list", "--config"},
		{"token", "--config="},
		{"token", "--config", ""},
		{"--config", "a.yaml", "token", "--config", "b.yaml"},
		{"--config", "a.yaml"},
	} {
		if _, _, err := parseOffline(args); err == nil {
			t.Errorf("parseOffline(%q) accepted, want an error", args)
		}
	}
}

func TestParseOffline_KnowsEveryOfflineCommand(t *testing.T) {
	for _, cmd := range []string{"healthcheck", "token", "restore", "config", "owner-recovery"} {
		if !strings.Contains(usageText, "chatserver "+cmd) {
			t.Errorf("usage text does not mention %q", cmd)
		}
		if _, ok, err := parseOffline([]string{cmd}); !ok || err != nil {
			t.Errorf("parseOffline(%q) = ok %v, err %v; want an offline command", cmd, ok, err)
		}
	}
	if !strings.Contains(usageText, "--config <path>") {
		t.Error("usage text does not document --config")
	}
}

// A --config that names a missing file is refused before the command runs: a typo would otherwise run
// on the defaults, against another database than the operator meant.
func TestRunOffline_ExplicitMissingConfigIsRefused(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	missing := filepath.Join(dir, "nope.yaml")
	code := runOffline(offlineInvocation{command: "token", cfgPath: missing, explicit: true, args: []string{"list"}})
	if code != 1 {
		t.Errorf("exit %d, want 1", code)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Errorf("a refused run left %d file(s) behind", len(entries))
	}

	code = runOffline(offlineInvocation{command: "token", cfgPath: dir, explicit: true, args: []string{"list"}})
	if code != 1 {
		t.Errorf("a directory as --config: exit %d, want 1", code)
	}
}

// The container case: no config.yaml, only the data volume and -e variables. The token CLI must find
// the database through the environment and write no config.yaml into the working directory.
func TestTokenCLI_NoConfigFileUsesEnvAndWritesNoConfig(t *testing.T) {
	work := t.TempDir()
	t.Chdir(work)
	data := t.TempDir()
	dbPath := filepath.Join(data, "chatserver.db")
	migratedTo(t, dbPath, nil)
	t.Setenv("OWNCORD_SERVER_DATA_DIR", data)
	t.Setenv("OWNCORD_DATABASE_PATH", dbPath)

	if code := runTokenCLI(config.DefaultPath, []string{"list"}); code != 0 {
		t.Fatalf("token list: exit %d, want 0", code)
	}
	if _, err := os.Stat(filepath.Join(work, config.DefaultPath)); !os.IsNotExist(err) {
		t.Errorf("token list wrote %s into the working directory (stat err %v)", config.DefaultPath, err)
	}
}

// --config names a file outside the working directory, and OWNCORD_* still wins over it.
func TestTokenCLI_ConfigPathAndEnvOverride(t *testing.T) {
	t.Chdir(t.TempDir())
	data := t.TempDir()
	dbPath := filepath.Join(data, "chatserver.db")
	migratedTo(t, dbPath, nil)
	cfgPath := filepath.Join(t.TempDir(), "owncord.yaml")
	body := "server:\n  data_dir: " + filepath.ToSlash(data) + "\ndatabase:\n  path: " + filepath.ToSlash(dbPath) + "\n"
	if err := os.WriteFile(cfgPath, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	unsetTokenEnv(t)

	if code := runTokenCLI(cfgPath, []string{"list"}); code != 0 {
		t.Fatalf("token list with --config: exit %d, want 0", code)
	}

	// The environment points at a directory that does not exist, so the open fails only if the
	// environment won over the file.
	t.Setenv("OWNCORD_DATABASE_PATH", filepath.Join(data, "missing-dir", "x.db"))
	if code := runTokenCLI(cfgPath, []string{"list"}); code == 0 {
		t.Error("token list ignored OWNCORD_DATABASE_PATH, want it to override --config's database.path")
	}
}

func unsetTokenEnv(t *testing.T) {
	t.Helper()
	for _, name := range []string{"OWNCORD_SERVER_DATA_DIR", "OWNCORD_DATABASE_PATH"} {
		t.Setenv(name, "")
		if err := os.Unsetenv(name); err != nil {
			t.Fatal(err)
		}
	}
}
