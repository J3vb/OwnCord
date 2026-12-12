package db_test

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// ─── GetServerStats ────────────────────────────────────────────────────────────

func TestGetServerStats_EmptyDB(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	stats, err := database.GetServerStats(context.Background())
	mustDo(t, "GetServerStats() error", err)
	if stats == nil {
		t.Fatal("GetServerStats() returned nil")
	}
	if stats.UserCount != 0 {
		t.Errorf("UserCount = %d, want 0", stats.UserCount)
	}
	if stats.MessageCount != 0 {
		t.Errorf("MessageCount = %d, want 0", stats.MessageCount)
	}
	if stats.ChannelCount != 0 {
		t.Errorf("ChannelCount = %d, want 0", stats.ChannelCount)
	}
	if stats.InviteCount != 0 {
		t.Errorf("InviteCount = %d, want 0", stats.InviteCount)
	}
	if stats.DBSizeBytes < 0 {
		t.Errorf("DBSizeBytes = %d, want >= 0", stats.DBSizeBytes)
	}
}

func TestGetServerStats_WithData(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	_ = mustCreateUser(t, database, "statuser", "hash", 4)

	_ = mustCreateChannel(t, database, "general", "text", "", "", 0)

	stats, err := database.GetServerStats(context.Background())
	mustDo(t, "GetServerStats() error", err)
	if stats.UserCount != 1 {
		t.Errorf("UserCount = %d, want 1", stats.UserCount)
	}
	if stats.ChannelCount != 1 {
		t.Errorf("ChannelCount = %d, want 1", stats.ChannelCount)
	}
}

// ─── ListAllUsers ──────────────────────────────────────────────────────────────

func TestListAllUsers_Empty(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	users, err := database.ListAllUsers(context.Background(), db.UserListFilter{}, 50, 0)
	mustDo(t, "ListAllUsers() error", err)
	if len(users) != 0 {
		t.Errorf("ListAllUsers() = %d users, want 0", len(users))
	}
}

func TestListAllUsers_WithRoleName(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	_ = mustCreateUser(t, database, "alice", "hash", 4)

	users, err := database.ListAllUsers(context.Background(), db.UserListFilter{}, 50, 0)
	mustDo(t, "ListAllUsers() error", err)
	if len(users) != 1 {
		t.Fatalf("ListAllUsers() = %d users, want 1", len(users))
	}
	if users[0].Username != "alice" {
		t.Errorf("Username = %q, want 'alice'", users[0].Username)
	}
	// RoleName comes from JOIN with roles table
	if users[0].RoleName == "" {
		t.Error("RoleName should not be empty — JOIN with roles table failed")
	}
}

func TestListAllUsers_Pagination(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	for i := range 5 {
		_, err := database.CreateUser(context.Background(),
			strings.Repeat("u", i+1),
			"hash",
			4,
		)
		if err != nil {
			t.Fatalf("CreateUser[%d] error: %v", i, err)
		}
	}

	page1, err := database.ListAllUsers(context.Background(), db.UserListFilter{}, 3, 0)
	mustDo(t, "ListAllUsers page1 error", err)
	if len(page1) != 3 {
		t.Errorf("page1 len = %d, want 3", len(page1))
	}

	page2, err := database.ListAllUsers(context.Background(), db.UserListFilter{}, 3, 3)
	mustDo(t, "ListAllUsers page2 error", err)
	if len(page2) != 2 {
		t.Errorf("page2 len = %d, want 2", len(page2))
	}
}

func TestListAllUsers_ZeroLimit(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	_, _ = database.CreateUser(context.Background(), "zerotest", "hash", 4)

	users, err := database.ListAllUsers(context.Background(), db.UserListFilter{}, 0, 0)
	mustDo(t, "ListAllUsers(0, 0) error", err)
	// limit=0 should return nothing
	if len(users) != 0 {
		t.Errorf("ListAllUsers(0, 0) = %d users, want 0", len(users))
	}
}

// The Members page searches, filters by role and lists bans server-side, so
// a filter narrows the whole table rather than the fetched page.
func TestListAllUsers_Filter(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	ids := map[string]int64{}
	for _, u := range []struct {
		name string
		role int
	}{{"Alice", 4}, {"malice", 3}, {"bob", 4}, {"carol", 4}, {"dave", 4}} {
		id, err := database.CreateUser(ctx, u.name, "hash", u.role)
		if err != nil {
			t.Fatalf("CreateUser(%s): %v", u.name, err)
		}
		ids[u.name] = id
	}
	future := time.Now().Add(time.Hour)
	past := time.Now().Add(-time.Hour)
	mustDo(t, "BanUser", database.BanUser(ctx, ids["bob"], "spam", nil))
	mustDo(t, "BanUser", database.BanUser(ctx, ids["carol"], "", &future))
	mustDo(t, "BanUser", database.BanUser(ctx, ids["dave"], "", &past))

	names := func(f db.UserListFilter) []string {
		t.Helper()
		rows, err := database.ListAllUsers(ctx, f, 50, 0)
		if err != nil {
			t.Fatalf("ListAllUsers(%+v): %v", f, err)
		}
		out := make([]string, len(rows))
		for i, r := range rows {
			out[i] = r.Username
		}
		return out
	}
	for _, tc := range []struct {
		f    db.UserListFilter
		want string
	}{
		{db.UserListFilter{}, "Alice,malice,bob,carol,dave"},
		// Case-insensitive substring, not a prefix.
		{db.UserListFilter{Query: "ALICE"}, "Alice,malice"},
		// No LIKE wildcards: % and _ are literal.
		{db.UserListFilter{Query: "%"}, ""},
		{db.UserListFilter{Query: "_"}, ""},
		{db.UserListFilter{RoleID: 3}, "malice"},
		{db.UserListFilter{Query: "alice", RoleID: 4}, "Alice"},
		// A lapsed temporary ban (dave) is not a ban.
		{db.UserListFilter{BannedOnly: true}, "bob,carol"},
		{db.UserListFilter{BannedOnly: true, Query: "car"}, "carol"},
	} {
		if got := strings.Join(names(tc.f), ","); got != tc.want {
			t.Errorf("ListAllUsers(%+v) = %q, want %q", tc.f, got, tc.want)
		}
	}

	rows, err := database.ListAllUsers(ctx, db.UserListFilter{RoleID: 3}, 50, 0)
	if err != nil || len(rows) != 1 {
		t.Fatalf("ListAllUsers(role 3) = %v, %v", rows, err)
	}
	var want int
	mustDo(t, "QueryRowContext", database.QueryRowContext(ctx, `SELECT position FROM roles WHERE id = 3`).Scan(&want))
	if rows[0].RolePosition != want {
		t.Errorf("RolePosition = %d, want %d (the role's position)", rows[0].RolePosition, want)
	}
}

// WP 6.3g: the role filter means "holds" -- a member who holds the role as a
// secondary role is listed, not only one whose top role it is -- and each row
// carries every held role, top role first.
func TestListUsers_RoleFilterMatchesAnyHeldRole(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	ids := make([]int64, 0, 3)
	for _, n := range []string{"alice", "bob", "carol"} {
		id, err := database.CreateUser(ctx, n, "hash", 4)
		if err != nil {
			t.Fatalf("CreateUser(%s): %v", n, err)
		}
		ids = append(ids, id)
	}
	// alice also holds Moderator (3); bob also holds Admin (2) and Moderator.
	for _, g := range [][2]int64{{ids[0], 3}, {ids[1], 2}, {ids[1], 3}} {
		if err := database.AddUserRole(ctx, g[0], g[1]); err != nil {
			t.Fatalf("AddUserRole(%v): %v", g, err)
		}
	}
	names := func(roleID int64) string {
		t.Helper()
		rows, err := database.ListAllUsers(ctx, db.UserListFilter{RoleID: roleID}, 50, 0)
		if err != nil {
			t.Fatalf("ListAllUsers(role %d): %v", roleID, err)
		}
		out := make([]string, len(rows))
		for i, r := range rows {
			out[i] = r.Username
		}
		return strings.Join(out, ",")
	}
	for _, tc := range []struct {
		role int64
		want string
	}{
		{0, "alice,bob,carol"},
		{4, "alice,bob,carol"},
		{3, "alice,bob"},
		{2, "bob"},
		{1, ""},
	} {
		if got := names(tc.role); got != tc.want {
			t.Errorf("role filter %d = %q, want %q", tc.role, got, tc.want)
		}
	}

	rows, err := database.ListAllUsers(ctx, db.UserListFilter{}, 50, 0)
	mustDo(t, "ListAllUsers", err)
	want := map[string][]int64{"alice": {3, 4}, "bob": {2, 3, 4}, "carol": {4}}
	for _, r := range rows {
		if fmt.Sprint(r.RoleIDs) != fmt.Sprint(want[r.Username]) {
			t.Errorf("%s RoleIDs = %v, want %v (top role first)", r.Username, r.RoleIDs, want[r.Username])
		}
	}
	if empty, err := database.ListAllUsers(ctx, db.UserListFilter{Query: "zzz"}, 50, 0); err != nil || len(empty) != 0 {
		t.Fatalf("empty page = %v, %v", empty, err)
	}
}

// ─── UpdateUserRole ────────────────────────────────────────────────────────────

func TestUpdateUserRole(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "roleuser", "hash", 4)

	mustDo(t, "UpdateUserRole() error", database.UpdateUserRole(context.Background(), uid, 2))

	user := mustGetUserByID(t, database, uid)
	if user.RoleID != 2 {
		t.Errorf("RoleID = %d, want 2", user.RoleID)
	}
}

func TestUpdateUserRole_NonexistentUser(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	// UPDATE with no matching rows is not an error
	err := database.UpdateUserRole(context.Background(), 99999, 2)
	if err != nil {
		t.Errorf("UpdateUserRole() for nonexistent user returned unexpected error: %v", err)
	}
}

// ─── ForceLogoutUser ───────────────────────────────────────────────────────────

func TestForceLogoutUser_DeletesSessions(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "logoutuser", "hash", 4)

	_, _ = database.CreateSession(context.Background(), uid, "token1hash", "device1", "127.0.0.1")
	_, _ = database.CreateSession(context.Background(), uid, "token2hash", "device2", "127.0.0.1")

	sessions, err := database.GetUserSessions(context.Background(), uid)
	mustDo(t, "GetUserSessions error", err)
	if len(sessions) != 2 {
		t.Fatalf("expected 2 sessions before logout, got %d", len(sessions))
	}

	mustDo(t, "ForceLogoutUser() error", database.ForceLogoutUser(context.Background(), uid))

	sessions, err = database.GetUserSessions(context.Background(), uid)
	mustDo(t, "GetUserSessions after logout error", err)
	if len(sessions) != 0 {
		t.Errorf("expected 0 sessions after ForceLogoutUser, got %d", len(sessions))
	}
}

func TestForceLogoutUser_NoSessions(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "nosessions", "hash", 4)

	if err := database.ForceLogoutUser(context.Background(), uid); err != nil {
		t.Errorf("ForceLogoutUser() on user with no sessions returned error: %v", err)
	}
}

// ─── GetUserSessions ──────────────────────────────────────────────────────────

func TestGetUserSessions_Empty(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "sessionuser", "hash", 4)

	sessions, err := database.GetUserSessions(context.Background(), uid)
	mustDo(t, "GetUserSessions() error", err)
	if len(sessions) != 0 {
		t.Errorf("GetUserSessions() = %d, want 0", len(sessions))
	}
}

func TestGetUserSessions_IsolatedByUser(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid1, _ := database.CreateUser(context.Background(), "user1sess", "hash", 4)
	uid2, _ := database.CreateUser(context.Background(), "user2sess", "hash", 4)

	_, _ = database.CreateSession(context.Background(), uid1, "u1t1", "web", "1.2.3.4")
	_, _ = database.CreateSession(context.Background(), uid1, "u1t2", "mobile", "1.2.3.5")
	_, _ = database.CreateSession(context.Background(), uid2, "u2t1", "web", "1.2.3.6")

	sessions, err := database.GetUserSessions(context.Background(), uid1)
	mustDo(t, "GetUserSessions() error", err)
	if len(sessions) != 2 {
		t.Errorf("GetUserSessions(uid1) = %d sessions, want 2", len(sessions))
	}
	for _, s := range sessions {
		if s.UserID != uid1 {
			t.Errorf("session UserID = %d, want %d", s.UserID, uid1)
		}
	}
}

// ─── AdminCreateChannel ────────────────────────────────────────────────────────

func TestAdminCreateChannel(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	id, err := database.AdminCreateChannel(context.Background(), "announce", "text", "General", "Announcements", 1)
	mustDo(t, "AdminCreateChannel() error", err)
	if id <= 0 {
		t.Errorf("AdminCreateChannel() id = %d, want > 0", id)
	}

	ch := mustGetChannel(t, database, id)
	if ch == nil {
		t.Fatal("GetChannel() returned nil after AdminCreateChannel")
	}
	if ch.Name != "announce" {
		t.Errorf("Name = %q, want 'announce'", ch.Name)
	}
	if ch.Type != "text" {
		t.Errorf("Type = %q, want 'text'", ch.Type)
	}
	if ch.Category != "General" {
		t.Errorf("Category = %q, want 'General'", ch.Category)
	}
	if ch.Topic != "Announcements" {
		t.Errorf("Topic = %q, want 'Announcements'", ch.Topic)
	}
	if ch.Position != 1 {
		t.Errorf("Position = %d, want 1", ch.Position)
	}
}

func TestAdminCreateChannel_EmptyOptionals(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	id, err := database.AdminCreateChannel(context.Background(), "simple", "voice", "", "", 0)
	mustDo(t, "AdminCreateChannel() error", err)

	ch := mustGetChannel(t, database, id)
	if ch.Category != "" {
		t.Errorf("Category = %q, want ''", ch.Category)
	}
	if ch.Topic != "" {
		t.Errorf("Topic = %q, want ''", ch.Topic)
	}
}

// ─── AdminUpdateChannel ────────────────────────────────────────────────────────

func TestAdminUpdateChannel(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	id, err := database.AdminCreateChannel(context.Background(), "old-name", "text", "", "", 0)
	mustDo(t, "AdminCreateChannel() error", err)

	if err := database.AdminUpdateChannel(context.Background(), id, db.ChannelUpdate{
		Name:          "new-name",
		Topic:         "new topic",
		CategoryName:  new("Moved"),
		SlowMode:      5,
		Position:      2,
		Archived:      true,
		NSFW:          true,
		VoiceMaxUsers: 7,
		VoiceMaxVideo: 3,
	}); err != nil {
		t.Fatalf("AdminUpdateChannel() error: %v", err)
	}

	ch := mustGetChannel(t, database, id)
	if ch.Name != "new-name" {
		t.Errorf("Name = %q, want 'new-name'", ch.Name)
	}
	if ch.Topic != "new topic" {
		t.Errorf("Topic = %q, want 'new topic'", ch.Topic)
	}
	if ch.SlowMode != 5 {
		t.Errorf("SlowMode = %d, want 5", ch.SlowMode)
	}
	if ch.Position != 2 {
		t.Errorf("Position = %d, want 2", ch.Position)
	}
	if !ch.Archived {
		t.Error("Archived = false, want true")
	}
	if !ch.NSFW {
		t.Error("NSFW = false, want true")
	}
	if ch.VoiceMaxUsers != 7 {
		t.Errorf("VoiceMaxUsers = %d, want 7", ch.VoiceMaxUsers)
	}
	if ch.VoiceMaxVideo != 3 {
		t.Errorf("VoiceMaxVideo = %d, want 3", ch.VoiceMaxVideo)
	}
}

// TestAdminUpdateChannel_ClearsNSFW proves the flag is a real round-trip in
// both directions: an update writes every field unconditionally, so a caller
// that starts from the channel's current values and flips one is the only
// thing standing between a partial PATCH and a wiped row.
func TestAdminUpdateChannel_ClearsNSFW(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	id, _ := database.AdminCreateChannel(context.Background(), "nsfw-ch", "text", "", "", 0)
	mustDo(t, "AdminUpdateChannel() error", database.AdminUpdateChannel(context.Background(), id, db.ChannelUpdate{Name: "nsfw-ch", NSFW: true}))
	ch, _ := database.GetChannel(context.Background(), id)
	if !ch.NSFW {
		t.Fatal("NSFW = false after marking, want true")
	}

	mustDo(t, "AdminUpdateChannel() error", database.AdminUpdateChannel(context.Background(), id, db.ChannelUpdate{Name: "nsfw-ch", NSFW: false}))
	ch, _ = database.GetChannel(context.Background(), id)
	if ch.NSFW {
		t.Error("NSFW = true after unmarking, want false")
	}
}

// A freshly created channel is not NSFW and carries no voice limits — the
// migration's defaults, which every client relies on for an unflagged channel.
func TestAdminCreateChannel_DefaultsNotNSFW(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	id, _ := database.AdminCreateChannel(context.Background(), "plain", "text", "", "", 0)
	ch := mustGetChannel(t, database, id)
	if ch.NSFW {
		t.Error("NSFW = true on a new channel, want false")
	}
	if ch.VoiceMaxUsers != 0 {
		t.Errorf("VoiceMaxUsers = %d on a new channel, want 0", ch.VoiceMaxUsers)
	}
}

func TestAdminUpdateChannel_Unarchive(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	id, _ := database.AdminCreateChannel(context.Background(), "arch-ch", "text", "", "", 0)
	_ = database.AdminUpdateChannel(context.Background(), id, db.ChannelUpdate{Name: "arch-ch", Archived: true})

	ch, _ := database.GetChannel(context.Background(), id)
	if !ch.Archived {
		t.Fatal("channel should be archived")
	}

	// Unarchive
	_ = database.AdminUpdateChannel(context.Background(), id, db.ChannelUpdate{Name: "arch-ch", Archived: false})
	ch, _ = database.GetChannel(context.Background(), id)
	if ch.Archived {
		t.Error("Archived = true after unarchiving, want false")
	}
}

// ─── AdminDeleteChannel ────────────────────────────────────────────────────────

func TestAdminDeleteChannel(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	id, err := database.AdminCreateChannel(context.Background(), "to-delete", "text", "", "", 0)
	mustDo(t, "AdminCreateChannel() error", err)

	mustDo(t, "AdminDeleteChannel() error", database.AdminDeleteChannel(context.Background(), id))

	ch := mustGetChannel(t, database, id)
	if ch != nil {
		t.Error("channel should not exist after AdminDeleteChannel")
	}
}

func TestAdminDeleteChannel_NonExistent(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	// Deleting nonexistent channel should not error
	if err := database.AdminDeleteChannel(context.Background(), 99999); err != nil {
		t.Errorf("AdminDeleteChannel(nonexistent) error: %v", err)
	}
}

// ─── LogAudit / GetAuditLog ────────────────────────────────────────────────────

func TestLogAudit_AndRetrieve(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid := mustCreateUser(t, database, "auditor", "hash", 1)

	mustDo(t, "LogAudit() error", database.LogAudit(context.Background(), uid, "USER_BANNED", "user", 42, "banned for spam"))

	entries, err := database.GetAuditLog(context.Background(), 10, 0)
	mustDo(t, "GetAuditLog() error", err)
	if len(entries) != 1 {
		t.Fatalf("GetAuditLog() = %d entries, want 1", len(entries))
	}

	e := entries[0]
	if e.ActorID != uid {
		t.Errorf("ActorID = %d, want %d", e.ActorID, uid)
	}
	if e.Action != "USER_BANNED" {
		t.Errorf("Action = %q, want 'USER_BANNED'", e.Action)
	}
	if e.TargetType != "user" {
		t.Errorf("TargetType = %q, want 'user'", e.TargetType)
	}
	if e.TargetID != 42 {
		t.Errorf("TargetID = %d, want 42", e.TargetID)
	}
	if e.Detail != "banned for spam" {
		t.Errorf("Detail = %q, want 'banned for spam'", e.Detail)
	}
	if e.ActorName != "auditor" {
		t.Errorf("ActorName = %q, want 'auditor'", e.ActorName)
	}
	if e.CreatedAt == "" {
		t.Error("CreatedAt should not be empty")
	}
}

func TestGetAuditLog_Empty(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	entries, err := database.GetAuditLog(context.Background(), 10, 0)
	mustDo(t, "GetAuditLog() error", err)
	if len(entries) != 0 {
		t.Errorf("GetAuditLog() = %d entries, want 0", len(entries))
	}
}

func TestGetAuditLog_Pagination(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid, _ := database.CreateUser(context.Background(), "auditpager", "hash", 1)
	for i := range 5 {
		_ = database.LogAudit(context.Background(), uid, "ACTION", "target", int64(i), "detail")
	}

	page1, err := database.GetAuditLog(context.Background(), 3, 0)
	mustDo(t, "GetAuditLog page1 error", err)
	if len(page1) != 3 {
		t.Errorf("page1 len = %d, want 3", len(page1))
	}

	page2, err := database.GetAuditLog(context.Background(), 3, 3)
	mustDo(t, "GetAuditLog page2 error", err)
	if len(page2) != 2 {
		t.Errorf("page2 len = %d, want 2", len(page2))
	}
}

func TestGetAuditLog_NewestFirst(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	uid, _ := database.CreateUser(context.Background(), "auditorder", "hash", 1)
	_ = database.LogAudit(context.Background(), uid, "FIRST", "", 0, "")
	_ = database.LogAudit(context.Background(), uid, "SECOND", "", 0, "")

	entries, err := database.GetAuditLog(context.Background(), 10, 0)
	mustDo(t, "GetAuditLog() error", err)
	if len(entries) < 2 {
		t.Fatalf("expected at least 2 entries, got %d", len(entries))
	}
	if entries[0].ID <= entries[1].ID {
		t.Error("GetAuditLog should return newest entries first (highest ID first)")
	}
}

// ─── GetSetting / SetSetting / GetAllSettings ──────────────────────────────────

func TestGetSetting_Exists(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	val, err := database.GetSetting(context.Background(), "server_name")
	mustDo(t, "GetSetting() error", err)
	if val == "" {
		t.Error("server_name should not be empty")
	}
}

func TestGetSetting_NotFound(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	_, err := database.GetSetting(context.Background(), "nonexistent_key_xyz")
	if err == nil {
		t.Error("GetSetting() for nonexistent key should return error")
	}
}

func TestSetSetting_NewKey(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	mustDo(t, "SetSetting() error", database.SetSetting(context.Background(), "custom_key", "custom_val"))

	val, err := database.GetSetting(context.Background(), "custom_key")
	mustDo(t, "GetSetting() after SetSetting error", err)
	if val != "custom_val" {
		t.Errorf("val = %q, want 'custom_val'", val)
	}
}

func TestSetSetting_UpdateExisting(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	mustDo(t, "SetSetting() update error", database.SetSetting(context.Background(), "server_name", "My Custom Server"))

	val, err := database.GetSetting(context.Background(), "server_name")
	mustDo(t, "GetSetting() error", err)
	if val != "My Custom Server" {
		t.Errorf("val = %q, want 'My Custom Server'", val)
	}
}

func TestGetAllSettings_ReturnsMap(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	settings, err := database.GetAllSettings(context.Background())
	mustDo(t, "GetAllSettings() error", err)
	if len(settings) == 0 {
		t.Error("GetAllSettings() should return default settings")
	}
	if _, ok := settings["server_name"]; !ok {
		t.Error("GetAllSettings() missing 'server_name'")
	}
}

func TestGetAllSettings_AfterClearing(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	_, _ = database.ExecContext(context.Background(), "DELETE FROM settings")

	settings, err := database.GetAllSettings(context.Background())
	mustDo(t, "GetAllSettings() after clearing error", err)
	if len(settings) != 0 {
		t.Errorf("GetAllSettings() after clearing = %d entries, want 0", len(settings))
	}
}

// ─── BackupToSafe ────────────────────────────────────────────────────────────

func TestBackupToSafe_AdminQueries(t *testing.T) {
	t.Parallel()
	database, tmpDir := newBackupFileDB(t)

	backupDir := filepath.Join(tmpDir, "backups")
	_ = os.MkdirAll(backupDir, 0o755)
	backupPath := filepath.Join(backupDir, "backup.db")
	mustDo(t, "BackupToSafe() error", database.BackupToSafe(context.Background(), backupPath, backupDir))

	info, err := os.Stat(backupPath)
	mustDo(t, "backup file does not exist", err)
	if info.Size() == 0 {
		t.Error("backup file is empty")
	}
}

func TestBackupToSafe_CreatesDirectoryFile(t *testing.T) {
	t.Parallel()
	database, tmpDir := newBackupFileDB(t)

	backupDir := filepath.Join(tmpDir, "backups")
	_ = os.MkdirAll(backupDir, 0o755)
	backupPath := filepath.Join(backupDir, "chatserver_20260314_120000.db")

	mustDo(t, "BackupToSafe() error", database.BackupToSafe(context.Background(), backupPath, backupDir))

	if _, err := os.Stat(backupPath); os.IsNotExist(err) {
		t.Error("backup file was not created")
	}
}

// ─── UserCount ──────────────────────────────────────────────────────────────

func TestUserCount_Empty(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	count, err := database.UserCount(context.Background())
	mustDo(t, "UserCount() error", err)
	if count != 0 {
		t.Errorf("UserCount() = %d, want 0", count)
	}
}

func TestUserCount_WithUsers(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)

	for i := range 3 {
		_, err := database.CreateUser(context.Background(),
			fmt.Sprintf("countuser%d", i),
			"hash",
			4,
		)
		if err != nil {
			t.Fatalf("CreateUser[%d] error: %v", i, err)
		}
	}

	count, err := database.UserCount(context.Background())
	mustDo(t, "UserCount() error", err)
	if count != 3 {
		t.Errorf("UserCount() = %d, want 3", count)
	}
}

// ─── BackupTo ───────────────────────────────────────────────────────────────

func TestBackupToSafe_DirectCall(t *testing.T) {
	t.Parallel()
	database, tmpDir := newBackupFileDB(t)

	backupDir := filepath.Join(tmpDir, "backups")
	_ = os.MkdirAll(backupDir, 0o755)
	backupPath := filepath.Join(backupDir, "backup_direct.db")
	mustDo(t, "BackupToSafe() error", database.BackupToSafe(context.Background(), backupPath, backupDir))

	info, err := os.Stat(backupPath)
	mustDo(t, "backup file does not exist", err)
	if info.Size() == 0 {
		t.Error("backup file is empty")
	}
}

func TestBackupToSafe_RejectsTraversal(t *testing.T) {
	t.Parallel()
	database, tmpDir := newBackupFileDB(t)

	safeRoot := filepath.Join(tmpDir, "safe")
	_ = os.MkdirAll(safeRoot, 0o755)
	unsafePath := filepath.Join(tmpDir, "outside", "evil.db")

	if err := database.BackupToSafe(context.Background(), unsafePath, safeRoot); err == nil {
		t.Error("BackupToSafe should reject path outside safe root")
	}
}

// TestBackupToSafe_CleansUpPartialFileOnFailure verifies that a failed
// VACUUM INTO does not leave a truncated .db file behind (OC-0212). A real
// ENOSPC/EIO failure is hard to trigger portably in a unit test, so this
// forces the same outcome — VACUUM INTO fails after it has already created
// the destination file — with a context deadline so tight that the vacuum of
// a non-trivial database is interrupted mid-copy. handleListBackups would
// otherwise offer this leftover file as a restorable backup.
func TestBackupToSafe_CleansUpPartialFileOnFailure(t *testing.T) {
	t.Parallel()
	database, tmpDir := openBackupSourceDB(t)
	mustDo(t, "Migrate", db.Migrate(database))

	// Enough rows that VACUUM INTO takes long enough to still be running
	// when the 1ms deadline below fires, so the destination file exists
	// (created, then abandoned mid-copy) at the moment ExecContext returns.
	if _, err := database.SQLDb().Exec(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 299999)
		INSERT INTO settings(key, value) SELECT 'bulk' || i, i FROM n`); err != nil {
		t.Fatalf("insert bulk rows: %v", err)
	}

	backupDir := filepath.Join(tmpDir, "backups")
	mustDo(t, "MkdirAll", os.MkdirAll(backupDir, 0o755))
	backupPath := filepath.Join(backupDir, "partial.db")

	ctx, cancel := context.WithTimeout(context.Background(), 1*time.Millisecond)
	defer cancel()

	if err := database.BackupToSafe(ctx, backupPath, backupDir); err == nil {
		t.Fatal("BackupToSafe() under a 1ms deadline unexpectedly succeeded")
	}

	if _, statErr := os.Stat(backupPath); statErr == nil {
		t.Error("BackupToSafe left a truncated backup file behind after failing — " +
			"handleListBackups would offer it as restorable")
	} else if !os.IsNotExist(statErr) {
		t.Fatalf("unexpected error statting backup path: %v", statErr)
	}
}

// TestBackupToSafe_DoesNotDeleteExistingFileOnCollision guards the corollary
// of the fix for OC-0212: cleanup on failure must remove only a file this
// call itself created. VACUUM INTO refuses to write over a destination that
// already exists, and a same-second timestamp collision (or an operator
// re-running a backup to a name they chose) must not let failure-cleanup
// destroy the file that was already sitting there.
func TestBackupToSafe_DoesNotDeleteExistingFileOnCollision(t *testing.T) {
	t.Parallel()
	database, tmpDir := openBackupSourceDB(t)

	backupDir := filepath.Join(tmpDir, "backups")
	mustDo(t, "MkdirAll", os.MkdirAll(backupDir, 0o755))
	backupPath := filepath.Join(backupDir, "collide.db")
	want := []byte("pre-existing backup contents")
	mustDo(t, "WriteFile", os.WriteFile(backupPath, want, 0o644))

	if err := database.BackupToSafe(context.Background(), backupPath, backupDir); err == nil {
		t.Fatal("BackupToSafe() should refuse to overwrite an existing destination")
	}

	got, err := os.ReadFile(backupPath)
	mustDo(t, "ReadFile", err)
	if !bytes.Equal(got, want) {
		t.Errorf("pre-existing backup file was modified: got %q, want %q", got, want)
	}
}

// The listing names each target by its current name for the kinds that have
// one, and leaves the name empty for a target that is gone or has none (an
// invite's code never shows).
func TestGetAuditLog_TargetName(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	exec := func(q string, args ...any) int64 {
		t.Helper()
		res, err := database.ExecContext(ctx, q, args...)
		if err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		id, err := res.LastInsertId()
		mustDo(t, "LastInsertId", err)
		return id
	}
	actor := mustCreateUser(t, database, "auditnamer", "hash", 1)
	target := mustCreateUser(t, database, "alice", "hash", 4)
	role := exec(`INSERT INTO roles (name, permissions, position, is_default) VALUES ('Helpers', 0, 5, 0)`)
	channel := exec(`INSERT INTO channels (name, type) VALUES ('general-chat', 'text')`)
	category := exec(`INSERT INTO channel_categories (name) VALUES ('Games')`)
	emoji := exec(`INSERT INTO emoji (shortcode, filename, uploaded_by) VALUES ('wave', 'f', ?)`, actor)
	sticker := exec(`INSERT INTO stickers (name, filename, mime_type, uploaded_by) VALUES ('Party', 'f', 'image/png', ?)`, actor)

	rows := []struct {
		kind string
		id   int64
		want string
	}{
		{"user", target, "alice"},
		{"role", role, "Helpers"},
		{"channel", channel, "general-chat"},
		{"category", category, "Games"},
		{"emoji", emoji, ""},
		{"sticker", sticker, ""},
		{"role", role + 1000, ""},
		{"invite", 1, ""},
		{"server", 0, ""},
	}
	for _, r := range rows {
		mustDo(t, "LogAudit", database.LogAudit(ctx, actor, "probe_"+r.kind, r.kind, r.id, ""))
	}
	entries, err := database.GetAuditLog(ctx, 50, 0)
	mustDo(t, "GetAuditLog", err)
	if len(entries) != len(rows) {
		t.Fatalf("GetAuditLog = %d entries, want %d", len(entries), len(rows))
	}
	for i, r := range rows {
		got := entries[len(entries)-1-i]
		if got.TargetType != r.kind || got.TargetID != r.id || got.TargetName != r.want {
			t.Errorf("row %d = %s #%d %q, want %s #%d %q", i, got.TargetType, got.TargetID, got.TargetName, r.kind, r.id, r.want)
		}
	}
}
