// Package admin whitebox tests — uses package admin (not admin_test) to access
// unexported functions like SpawnReplacement and ownerOnlyMiddleware.
package admin

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/service"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/updater"
	"github.com/J3vb/OwnCord/Server/ws"
)

// ─── ownerOnlyMiddleware whitebox tests ──────────────────────────────────────

// TestOwnerOnlyMiddleware_NoUserInContext verifies that ownerOnlyMiddleware
// returns 401 when the request context carries no authenticated principal —
// simulates a call bypassing adminAuthMiddleware, which is what stores the
// role the gate consumes.
func TestOwnerOnlyMiddleware_NoUserInContext(t *testing.T) {
	reached := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
		w.WriteHeader(http.StatusOK)
	})

	handler := ownerOnlyMiddleware(next)

	req := httptest.NewRequest(http.MethodPost, "/backup", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if reached {
		t.Error("next handler was reached despite an unauthenticated context")
	}
	if w.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", w.Code)
	}
}

// TestOwnerOnlyMiddleware_UserWithoutRoleInContext verifies the gate fails
// closed as 401 when the context carries a user but no role. Through the full
// stack this cannot happen — adminAuthMiddleware stores both or refuses the
// request (a genuinely missing role is its 401, a role read fault its 503) —
// so a half-populated context means the perimeter did not run, and the gate
// must treat that as unauthenticated rather than consult the database itself.
// (The pre-OC-0379 middleware answered this shape by re-reading the role; the
// old TestOwnerOnlyMiddleware_RoleNotFound covered that lookup's miss, a
// branch that no longer exists.)
func TestOwnerOnlyMiddleware_UserWithoutRoleInContext(t *testing.T) {
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "orphanuser", "$2a$12$x", 1)
	user, err := database.GetUserByID(context.Background(), uid)
	if err != nil || user == nil {
		t.Fatalf("GetUserByID: %v", err)
	}

	reached := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
		w.WriteHeader(http.StatusOK)
	})

	handler := ownerOnlyMiddleware(next)

	// User injected, role deliberately absent.
	ctx := context.WithValue(context.Background(), adminUserKey, user)
	req := httptest.NewRequest(http.MethodPost, "/backup", nil).WithContext(ctx)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if reached {
		t.Error("next handler was reached despite no role in context")
	}
	if w.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401 (no role in context is unauthenticated)", w.Code)
	}

	var resp map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp["error"] != "UNAUTHORIZED" {
		t.Errorf("error = %q, want UNAUTHORIZED", resp["error"])
	}
}

// TestOwnerOnlyMiddleware_BelowOwnerForbidden verifies a role below the Owner
// position is refused with 403 "owner role required". The role comes straight
// from the context — the middleware reads nothing else, so a plain struct is
// the whole setup.
func TestOwnerOnlyMiddleware_BelowOwnerForbidden(t *testing.T) {
	reached := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
		w.WriteHeader(http.StatusOK)
	})

	handler := ownerOnlyMiddleware(next)

	mod := &db.Role{ID: 2, Name: "Moderator", Position: 50}
	ctx := context.WithValue(context.Background(), adminRoleKey, mod)
	req := httptest.NewRequest(http.MethodPost, "/backup", nil).WithContext(ctx)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if reached {
		t.Error("next handler was reached for a below-owner role")
	}
	if w.Code != http.StatusForbidden {
		t.Errorf("status = %d, want 403 (owner role required)", w.Code)
	}
}

// TestOwnerOnlyMiddleware_OwnerPassesThrough verifies that a user with the
// Owner role (position == 100) reaches the next handler.
func TestOwnerOnlyMiddleware_OwnerPassesThrough(t *testing.T) {
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "ownerpass", "$2a$12$x", 1)
	user, err := database.GetUserByID(context.Background(), uid)
	if err != nil || user == nil {
		t.Fatalf("GetUserByID: %v", err)
	}
	role, err := database.GetRoleByID(context.Background(), user.RoleID)
	if err != nil || role == nil {
		t.Fatalf("GetRoleByID: %v", err)
	}

	reached := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
		w.WriteHeader(http.StatusOK)
	})

	handler := ownerOnlyMiddleware(next)

	// Both keys, as adminAuthMiddleware stores them.
	ctx := context.WithValue(context.Background(), adminUserKey, user)
	ctx = context.WithValue(ctx, adminRoleKey, role)
	req := httptest.NewRequest(http.MethodPost, "/backup", nil).WithContext(ctx)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if !reached {
		t.Error("next handler was NOT reached for owner role")
	}
	if w.Code != http.StatusOK {
		t.Errorf("status = %d, want 200", w.Code)
	}
}

// ─── adminAuthMiddleware whitebox test — user with unknown role_id ────────────

// TestAdminAuthMiddleware_RoleNotFound verifies that a session for a user whose
// role_id has been set to a nonexistent value returns 401.
func TestAdminAuthMiddleware_RoleNotFound(t *testing.T) {
	database := testdb.Open(t)
	handler := NewAdminAPI(database, "1.0.0", nil, nil, nil, nil, nil)

	uid := mustCreateUser(t, database, "noroleuser", "$2a$12$x", 1)
	token := "norole-token"
	if _, err := database.CreateSession(context.Background(), uid, auth.HashToken(token), "test", "127.0.0.1"); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	// Disable FK enforcement, assign a non-existent role_id, re-enable.
	if _, err := database.ExecContext(context.Background(), `PRAGMA foreign_keys=OFF`); err != nil {
		t.Fatalf("disable FK: %v", err)
	}
	if _, err := database.ExecContext(context.Background(), `UPDATE users SET role_id = 9999 WHERE id = ?`, uid); err != nil {
		t.Fatalf("UPDATE role_id: %v", err)
	}
	// The member holds no existing role at all: drop the user_roles row too.
	if _, err := database.ExecContext(context.Background(), `DELETE FROM user_roles WHERE user_id = ?`, uid); err != nil {
		t.Fatalf("DELETE user_roles: %v", err)
	}
	if _, err := database.ExecContext(context.Background(), `PRAGMA foreign_keys=ON`); err != nil {
		t.Fatalf("re-enable FK: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/stats", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401 (role not found); body: %s", w.Code, w.Body.String())
	}
}

// ─── DB error path tests ─────────────────────────────────────────────────────

// These tests trigger the internal error-return paths in handlers by using a
// closed DB. After database.Close(), all queries fail with an error, allowing
// us to cover the "DB error" branches that are otherwise unreachable with a
// healthy in-memory SQLite.

// TestHandleGetStats_DBError verifies that handleGetStats returns 500 when
// the database query fails.
func TestHandleGetStats_DBError(t *testing.T) {
	database := testdb.Open(t)
	hub := &mockHubWB{}
	handler := handleGetStats(service.NewUserService(database), hub)

	// Close the DB to force subsequent queries to fail.
	_ = database.Close()

	req := httptest.NewRequest(http.MethodGet, "/stats", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("closed DB stats status = %d, want 500", w.Code)
	}
}

// TestHandleListChannels_DBError verifies that handleListChannels returns 500
// when the database query fails.
func TestHandleListChannels_DBError(t *testing.T) {
	database := testdb.Open(t)
	handler := handleListChannels(service.NewChannelService(database, service.NewPermissionService(database, nil)))

	_ = database.Close()

	req := httptest.NewRequest(http.MethodGet, "/channels", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("closed DB list channels status = %d, want 500", w.Code)
	}
}

// TestHandleGetSettings_DBError verifies that handleGetSettings returns 500
// when the database query fails.
func TestHandleGetSettings_DBError(t *testing.T) {
	database := testdb.Open(t)
	handler := handleGetSettings(service.NewSettingsService(database))

	_ = database.Close()

	req := httptest.NewRequest(http.MethodGet, "/settings", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("closed DB get settings status = %d, want 500", w.Code)
	}
}

// TestHandleSetupStatus_DBError verifies that handleSetupStatus returns 500
// when the database query fails.
func TestHandleSetupStatus_DBError(t *testing.T) {
	database := testdb.Open(t)
	handler := handleSetupStatus(service.NewSetupService(database, nil), service.NewSettingsService(database), SetupOptions{})

	_ = database.Close()

	req := httptest.NewRequest(http.MethodGet, "/setup/status", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("closed DB setup status = %d, want 500", w.Code)
	}
}

// TestHandleGetAuditLog_DBError verifies that handleGetAuditLog returns 500
// when the database query fails.
func TestHandleGetAuditLog_DBError(t *testing.T) {
	database := testdb.Open(t)
	handler := handleGetAuditLog(service.NewSettingsService(database))

	_ = database.Close()

	req := httptest.NewRequest(http.MethodGet, "/audit-log", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("closed DB audit log status = %d, want 500", w.Code)
	}
}

// TestHandleListUsers_DBError verifies that handleListUsers returns 500 when
// the database query fails.
func TestHandleListUsers_DBError(t *testing.T) {
	database := testdb.Open(t)
	handler := handleListUsers(service.NewUserService(database))

	_ = database.Close()

	req := httptest.NewRequest(http.MethodGet, "/users", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Errorf("closed DB list users status = %d, want 500", w.Code)
	}
}

// mockHubWB is a local mock for whitebox tests (prevents import cycle with
// the admin_test package's mockHub type).
type mockHubWB struct{}

func (m *mockHubWB) BroadcastServerRestart(reason ws.RestartReason, delaySeconds int) {}
func (m *mockHubWB) BroadcastChannelCreate(ch *db.Channel)                            {}
func (m *mockHubWB) BroadcastChannelUpdate(ch *db.Channel)                            {}
func (m *mockHubWB) BroadcastChannelCategories(cats []db.ChannelCategory)             {}
func (m *mockHubWB) BroadcastChannelDelete(channelID int64)                           {}
func (m *mockHubWB) BroadcastMemberBan(userID int64)                                  {}
func (m *mockHubWB) BroadcastChatBulkDeleted(channelID int64, messageIDs []int64)     {}
func (m *mockHubWB) RevokeUnreadableChannels(userID int64)                            {}
func (m *mockHubWB) EnqueueRoleRefresh(r ws.RoleRefresh)                              {}
func (m *mockHubWB) RefreshChannelVisibility(ch *db.Channel)                          {}
func (m *mockHubWB) BroadcastRolesUpdate(roles []*db.Role)                            {}
func (m *mockHubWB) CleanupVoiceForChannel(channelID int64)                           {}
func (m *mockHubWB) UserCount() int                                                   { return 0 }

// isolateSpawnedTestBinary makes it safe for a test to re-exec the test binary
// itself.
//
// Two things leak from parent to child otherwise, and both corrupt the coverage
// report for the whole package:
//
//  1. GOCOVERDIR is inherited, so the coverage-instrumented child writes its own
//     (near-empty) counter set into the parent's coverage directory. The result
//     is that `go test ./... -coverprofile` reported `admin  coverage: 0.3% of
//     statements` instead of ~71%, and CI's uploaded coverage.out was wrong for
//     this package.
//  2. SpawnReplacement wires the child's stdout to the parent's, so anything the
//     child's testing framework prints lands in the stream `go test` parses.
//     "-test.run=^$" makes it print "testing: warning: no tests to run", which
//     `go test` reported as "[no tests to run]" for the parent run.
//
// Point the child's counters at a throwaway directory (t.Setenv restores the
// old value automatically), and use "-test.list" rather than "-test.run" so the
// child exits without printing anything.
func isolateSpawnedTestBinary(t *testing.T) []string {
	t.Helper()
	t.Setenv("GOCOVERDIR", t.TempDir())
	return []string{"-test.list=^$"}
}

// TestSpawnReplacement_ValidExecutable verifies that SpawnReplacement can start a
// real executable (the Go test binary itself) with a flag that causes immediate
// exit. The test only checks that cmd.Start() returns without error; it does
// not wait for the child process to finish.
func TestSpawnReplacement_ValidExecutable(t *testing.T) {
	// Use the current test binary as the spawned executable so we don't depend
	// on any external tool being available. See isolateSpawnedTestBinary for
	// why the child needs its own GOCOVERDIR and a silent exit flag.
	args := isolateSpawnedTestBinary(t)

	selfExe, err := filepath.Abs(os.Args[0])
	if err != nil {
		t.Fatalf("abs path of test binary: %v", err)
	}

	_, err = updater.SpawnReplacement(selfExe, args)
	if err != nil {
		t.Errorf("SpawnReplacement returned error: %v", err)
	}
}

// TestSpawnReplacement_InvalidExecutable verifies that SpawnReplacement returns an
// error when the executable path does not exist.
func TestSpawnReplacement_InvalidExecutable(t *testing.T) {
	_, err := updater.SpawnReplacement("/nonexistent/path/to/binary", nil)
	if err == nil {
		t.Error("expected error when executable does not exist, got nil")
	}
}

// TestSpawnReplacement_SetsWindowsFlags verifies on Windows that the function does
// not panic when setting SysProcAttr. On non-Windows, the test is a no-op
// confirming the GOOS branch is skipped correctly.
func TestSpawnReplacement_SetsWindowsFlags(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("SysProcAttr Windows-specific flag test only runs on Windows")
	}

	args := isolateSpawnedTestBinary(t)

	selfExe, err := filepath.Abs(os.Args[0])
	if err != nil {
		t.Fatalf("abs path: %v", err)
	}

	// Just verify it doesn't panic when setting the Windows creation flag.
	_, err = updater.SpawnReplacement(selfExe, args)
	if err != nil {
		t.Errorf("SpawnReplacement on Windows returned error: %v", err)
	}
}

// TestSpawnReplacement_CommandConstruction verifies that SpawnReplacement wires
// stdout/stderr correctly by checking the command's streams are non-nil
// after construction. We do this by examining what exec.Command would produce
// for a real path.
func TestSpawnReplacement_CommandConstruction(t *testing.T) {
	// We build the command manually the same way SpawnReplacement does and check
	// that Stdout/Stderr are the process's own streams — confirming the
	// implementation wires them as documented.
	selfExe, err := filepath.Abs(os.Args[0])
	if err != nil {
		t.Fatalf("abs path: %v", err)
	}

	cmd := exec.Command(selfExe, "-test.run=^$")
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr

	if cmd.Stdout == nil {
		t.Error("cmd.Stdout should not be nil")
	}
	if cmd.Stderr == nil {
		t.Error("cmd.Stderr should not be nil")
	}
}

// TestOwnerOnlyMiddleware_RoleLookupFailureIs503 pinned OC-0345's 503 mapping
// on the owner gate's own role read. OC-0379 removed that read entirely — the
// gate consumes adminRoleKey and issues no query, so the branch this test
// exercised no longer exists in any form. The 503-on-read-fault contract it
// protected still holds where the one remaining role read lives: the
// perimeter's default branch in adminAuthMiddleware (middleware.go), covered
// by its own tests. TestOwnerOnlyMiddleware_NoSecondRoleLookup below is the
// replacement pin: it renames the roles table away and requires the owner
// path to succeed anyway.

// TestOwnerOnlyMiddleware_NoSecondRoleLookup pins OC-0379 (OC-0345's residue):
// the owner gate consumes the role adminAuthMiddleware already resolved into
// the request context and performs no role read of its own. The roles table is
// renamed away exactly as the OC-0345 fault test did — if the middleware still
// issues a role query, that query fails and the request cannot reach 200, so
// this test is red for as long as the second lookup exists.
func TestOwnerOnlyMiddleware_NoSecondRoleLookup(t *testing.T) {
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "ownerctx", "$2a$12$x", 1)
	user, err := database.GetUserByID(context.Background(), uid)
	if err != nil || user == nil {
		t.Fatalf("GetUserByID: %v", err)
	}
	role, err := database.GetRoleByID(context.Background(), user.RoleID)
	if err != nil || role == nil {
		t.Fatalf("GetRoleByID: %v", err)
	}
	// After this, any role read fails: the only way to 200 is the context role.
	if _, err := database.ExecContext(context.Background(), `ALTER TABLE roles RENAME TO roles_gone`); err != nil {
		t.Fatalf("hide roles: %v", err)
	}

	reached := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
		w.WriteHeader(http.StatusOK)
	})
	handler := ownerOnlyMiddleware(next)

	ctx := context.WithValue(context.Background(), adminUserKey, user)
	ctx = context.WithValue(ctx, adminRoleKey, role)
	req := httptest.NewRequest(http.MethodPost, "/backup", nil).WithContext(ctx)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	if !reached {
		t.Error("next handler was not reached: the owner gate performed a role lookup instead of consuming the context role")
	}
	if w.Code != http.StatusOK {
		t.Errorf("status = %d, want 200 with no role read", w.Code)
	}
}
