package admin_test

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/db/audittest"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// TestAuditCoverage_AdminMutations is the B2-6 audit table for the
// admin-owned security-sensitive mutations: channel permission edits (role
// and user layer), API-token create/revoke, settings changes and the setup
// wizard's config write. The closing subtest runs the detail denylist over
// the recorded corpus (plan docs/archive/plans/b2-protocol-trust-compat-2026-08-28.md
// § B2-6).
func TestAuditCoverage_AdminMutations(t *testing.T) {

	// fixture returns a handler, an owner token and a channel id, with the
	// recorder installed after seeding.
	fixture := func(t *testing.T, opts ...admin.SetupOptions) (http.Handler, *db.DB, string, int64) {
		t.Helper()
		database := testdb.Open(t)
		handler := admin.NewAdminAPI(database, "1.0.0", &mockHub{}, nil, nil, nil, newTestServices(database), opts...)
		token := createAdminUser(t, database)
		chID := mustCreateChannel(t, database, "secret", "text")
		return handler, database, token, chID
	}
	rows := []struct {
		name   string
		action string
		run    func(t *testing.T) (*audittest.Recorder, []string)
	}{
		{"recovery credential issued", "recovery_assist_issued", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, _ := fixture(t)
			target := mustCreateUser(t, database, "locked-out", "hash", 4)
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPost, "/users/"+itoa(target)+"/recovery-credential", token,
				map[string]any{"verification": "in_person"})
			requireStatus(t, w, http.StatusCreated)
			issue := decodeBody[struct {
				Credential string `json:"credential"`
			}](t, w)
			stored, _ := database.GetRecoveryAssist(context.Background(), target)
			return rec, []string{issue.Credential, stored.Verifier}
		}},
		{"channel role perms set", "channel_perms_update", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, chID := fixture(t)
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPut, "/channels/"+itoa(chID)+"/permissions/4", token,
				map[string]any{"allow": 0, "deny": permissions.ReadMessages})
			requireStatus(t, w, http.StatusOK)
			return rec, nil
		}},
		{"channel role perms clear", "channel_perms_clear", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, chID := fixture(t)
			if w := doRequest(t, handler, http.MethodPut, "/channels/"+itoa(chID)+"/permissions/4", token,
				map[string]any{"allow": 0, "deny": permissions.ReadMessages}); w.Code != http.StatusOK {
				t.Fatalf("seed override: status = %d; body = %s", w.Code, w.Body.String())
			}
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodDelete, "/channels/"+itoa(chID)+"/permissions/4", token, nil)
			if w.Code != http.StatusNoContent && w.Code != http.StatusOK {
				t.Fatalf("status = %d; body = %s", w.Code, w.Body.String())
			}
			return rec, nil
		}},
		{"channel user perms set", "channel_user_perms_update", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, chID := fixture(t)
			target := seedOverrideTarget(t, database, "override-target")
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPut, "/channels/"+itoa(chID)+"/user-permissions/"+itoa(target), token,
				map[string]any{"allow": permissions.ReadMessages, "deny": permissions.SendMessages})
			requireStatus(t, w, http.StatusOK)
			return rec, nil
		}},
		{"channel user perms clear", "channel_user_perms_clear", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, chID := fixture(t)
			target := seedOverrideTarget(t, database, "override-target")
			if w := doRequest(t, handler, http.MethodPut, "/channels/"+itoa(chID)+"/user-permissions/"+itoa(target), token,
				map[string]any{"allow": permissions.ReadMessages, "deny": permissions.SendMessages}); w.Code != http.StatusOK {
				t.Fatalf("seed override: status = %d; body = %s", w.Code, w.Body.String())
			}
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodDelete, "/channels/"+itoa(chID)+"/user-permissions/"+itoa(target), token, nil)
			if w.Code != http.StatusNoContent && w.Code != http.StatusOK {
				t.Fatalf("status = %d; body = %s", w.Code, w.Body.String())
			}
			return rec, nil
		}},
		{"api token create", "api_token_create", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, _ := fixture(t)
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPost, "/tokens", token,
				map[string]any{"label": "ci bot", "username": "adminuser"})
			requireStatus(t, w, http.StatusCreated)
			resp := decodeBody[struct {
				Token string `json:"token"`
			}](t, w)
			return rec, []string{resp.Token, token}
		}},
		{"api token revoke", "api_token_revoke", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, _ := fixture(t)
			w := doRequest(t, handler, http.MethodPost, "/tokens", token,
				map[string]any{"label": "ci bot", "username": "adminuser"})
			requireStatus(t, w, http.StatusCreated)
			resp := decodeBody[struct {
				ID    int64  `json:"id"`
				Token string `json:"token"`
			}](t, w)
			rec := audittest.Install(t, database)
			if w := doRequest(t, handler, http.MethodDelete, "/tokens/"+itoa(resp.ID), token, nil); w.Code != http.StatusNoContent {
				t.Fatalf("status = %d; body = %s", w.Code, w.Body.String())
			}
			return rec, []string{resp.Token, token}
		}},
		{"setting change", "setting_change", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, _ := fixture(t)
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPatch, "/settings", token,
				map[string]string{"motd": "welcome 4d0d1405"})
			requireStatus(t, w, http.StatusOK)
			return rec, []string{"welcome 4d0d1405", token}
		}},
		{"registration mode change", "registration_mode_change", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, _ := fixture(t)
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPatch, "/settings", token,
				map[string]string{"registration_mode": "closed"})
			requireStatus(t, w, http.StatusOK)
			return rec, []string{token}
		}},
		{"backup archive download", "backup_archive", func(t *testing.T) (*audittest.Recorder, []string) {
			f := newArchiveFixture(t)
			rec := audittest.Install(t, f.database)
			w := doRequest(t, f.handler, http.MethodGet, "/archive", f.token, nil)
			requireStatus(t, w, http.StatusOK)
			return rec, nil
		}},
		{"backup link issued", "backup_link", func(t *testing.T) (*audittest.Recorder, []string) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "b.db"), []byte("backup"), 0o600); err != nil {
				t.Fatal(err)
			}
			handler, database, token, _ := fixture(t, admin.SetupOptions{BackupDir: dir})
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPost, "/backups/b.db/link", token, map[string]any{})
			requireStatus(t, w, http.StatusOK)
			link := decodeBody[struct {
				Path string `json:"path"`
			}](t, w)
			u, _ := url.Parse(link.Path)
			return rec, []string{token, u.Query().Get("token")}
		}},
		{"archive link issued", "archive_link", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token, _ := fixture(t, admin.SetupOptions{BackupDir: t.TempDir()})
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPost, "/archive/link", token, map[string]any{})
			requireStatus(t, w, http.StatusOK)
			link := decodeBody[struct {
				Path string `json:"path"`
			}](t, w)
			u, _ := url.Parse(link.Path)
			return rec, []string{token, u.Query().Get("token")}
		}},
		{"backup download", "backup_download", func(t *testing.T) (*audittest.Recorder, []string) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "b.db"), []byte("backup"), 0o600); err != nil {
				t.Fatal(err)
			}
			handler, database, token, _ := fixture(t, admin.SetupOptions{BackupDir: dir})
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPost, "/backups/b.db/link", token, map[string]any{})
			requireStatus(t, w, http.StatusOK)
			link := decodeBody[struct {
				Path string `json:"path"`
			}](t, w)
			req := httptest.NewRequest(http.MethodGet, strings.TrimPrefix(link.Path, "/admin/api"), nil)
			dl := httptest.NewRecorder()
			handler.ServeHTTP(dl, req)
			requireStatus(t, dl, http.StatusOK)
			u, _ := url.Parse(link.Path)
			return rec, []string{token, u.Query().Get("token")}
		}},
		{"log level debug on", "log_level_debug_on", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token := logLevelFixture(t)
			rec := audittest.Install(t, database)
			w := doRequest(t, handler, http.MethodPatch, "/logs/level", token,
				map[string]any{"level": "debug", "duration_seconds": 900})
			requireStatus(t, w, http.StatusOK)
			return rec, []string{token}
		}},
		{"log level reverted", "log_level_reverted", func(t *testing.T) (*audittest.Recorder, []string) {
			handler, database, token := logLevelFixture(t)
			rec := audittest.Install(t, database)
			if w := doRequest(t, handler, http.MethodDelete, "/logs/level", token, nil); w.Code != http.StatusOK {
				t.Fatalf("status = %d; body = %s", w.Code, w.Body.String())
			}
			return rec, []string{token}
		}},
		{"config write (setup wizard)", "config_write", func(t *testing.T) (*audittest.Recorder, []string) {
			database := testdb.Open(t)
			cfgPath := filepath.Join(t.TempDir(), "config.yaml")
			handler := wizardHandler(t, database, cfgPath, make(chan string, 1))
			rec := audittest.Install(t, database)
			const password = "SecurePass123!"
			w := doRequest(t, handler, http.MethodPost, "/setup", "", map[string]any{
				"username": "owner",
				"password": password,
				"wizard":   map[string]any{"server_name": "Audit Server"},
			})
			requireStatus(t, w, http.StatusCreated)
			resp := decodeBody[struct {
				Token string `json:"token"`
			}](t, w)
			return rec, []string{password, resp.Token}
		}},
	}

	var corpus []db.AuditEntry
	var secrets []string
	for _, row := range rows {
		t.Run(row.name, func(t *testing.T) {
			rec, s := row.run(t)
			rec.Wait(t, row.action)
			corpus = append(corpus, rec.Entries()...)
			secrets = append(secrets, s...)
		})
	}
	t.Run("detail denylist", func(t *testing.T) {
		if len(corpus) == 0 {
			t.Fatal("no audit entries recorded")
		}
		audittest.AssertSafeDetails(t, corpus, secrets...)
	})
}

// logLevelFixture builds the admin API with a runtime log-level controller.
func logLevelFixture(t *testing.T) (http.Handler, *db.DB, string) {
	t.Helper()
	database := testdb.Open(t)
	var lv slog.LevelVar
	lvl := admin.NewLogLevelController(&lv, slog.LevelInfo)
	t.Cleanup(lvl.Close)
	handler := admin.NewAdminAPI(database, "1.0.0", &mockHub{}, nil, nil, nil, newTestServices(database),
		admin.SetupOptions{LogLevel: lvl})
	return handler, database, createAdminUser(t, database)
}
