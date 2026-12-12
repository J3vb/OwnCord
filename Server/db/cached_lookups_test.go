package db_test

import (
	"context"
	"path/filepath"
	"slices"
	"sync"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func openMigratedFile(t *testing.T) *db.DB {
	t.Helper()
	database, err := db.Open(filepath.Join(t.TempDir(), "lookups.db"))
	mustDo(t, "Open", err)
	t.Cleanup(func() { _ = database.Close() })
	mustDo(t, "Migrate", db.Migrate(database))
	return database
}

// authChain runs the three lookups every authenticated request makes and returns the
// held role ids, or nil when the session is gone.
func authChain(ctx context.Context, t *testing.T, database *db.DB, hash string) []int64 {
	t.Helper()
	sess, err := database.GetSessionByTokenHash(ctx, hash)
	if err != nil {
		t.Errorf("GetSessionByTokenHash: %v", err)
		return nil
	}
	if sess == nil {
		return nil
	}
	user, err := database.GetUserByID(ctx, sess.UserID)
	if err != nil || user == nil {
		t.Errorf("GetUserByID(%d) = %v, %v", sess.UserID, user, err)
		return nil
	}
	held, err := database.GetMemberRoles(ctx, user.ID)
	if err != nil || held == nil {
		t.Errorf("GetMemberRoles(%d) = %v, %v", user.ID, held, err)
		return nil
	}
	ids := slices.Clone(held.IDs)
	slices.Sort(ids)
	return ids
}

// The sign-in lookups run through prepared statements on the reader pool, and a
// write between two of them (a revoked session, a granted or removed role) is seen
// by the next one.
func TestAuthLookups_CachedStatementsSeeWrites(t *testing.T) {
	t.Parallel()
	database := openMigratedFile(t)
	ctx := context.Background()
	userID := seedUser(t, database, "cached")
	_, err := database.CreateSession(ctx, userID, "hash-a", "dev", "127.0.0.1")
	mustDo(t, "CreateSession", err)

	before := authChain(ctx, t, database, "hash-a")
	if len(before) == 0 {
		t.Fatal("auth chain found no roles for a fresh member")
	}
	cached := db.ReadStmtCountForTest(database)
	if cached < 3 {
		t.Fatalf("statement cache holds %d entries after the auth chain, want at least 3", cached)
	}

	extra, err := database.CreateRole(ctx, "extra", nil, 0, 50, false, false)
	mustDo(t, "CreateRole", err)
	mustDo(t, "AddUserRole", database.AddUserRole(ctx, userID, extra.ID))
	if got := authChain(ctx, t, database, "hash-a"); !slices.Contains(got, extra.ID) {
		t.Errorf("roles after a grant = %v, want %d among them", got, extra.ID)
	}
	mustDo(t, "RemoveUserRole", database.RemoveUserRole(ctx, userID, extra.ID))
	if got := authChain(ctx, t, database, "hash-a"); !slices.Equal(got, before) {
		t.Errorf("roles after the removal = %v, want %v", got, before)
	}

	mustDo(t, "DeleteSession", database.DeleteSession(ctx, "hash-a"))
	if got := authChain(ctx, t, database, "hash-a"); got != nil {
		t.Errorf("a deleted session still resolves, roles %v", got)
	}
	if after := db.ReadStmtCountForTest(database); after != cached {
		t.Errorf("repeated lookups grew the statement cache from %d to %d", cached, after)
	}
}

// Many requests racing on a cold cache prepare each lookup once and all resolve
// correctly; run with -race.
func TestAuthLookups_ConcurrentColdCache(t *testing.T) {
	t.Parallel()
	database := openMigratedFile(t)
	ctx := context.Background()
	const users = 8
	hashes := make([]string, users)
	for i := range users {
		id := seedUser(t, database, "racer"+string(rune('a'+i)))
		hashes[i] = "hash-" + string(rune('a'+i))
		_, err := database.CreateSession(ctx, id, hashes[i], "dev", "127.0.0.1")
		mustDo(t, "CreateSession", err)
	}

	var wg sync.WaitGroup
	for g := range 16 {
		wg.Go(func() {
			for i := range 20 {
				if roles := authChain(ctx, t, database, hashes[(g+i)%users]); len(roles) == 0 {
					t.Errorf("worker %d: session %s resolved to no roles", g, hashes[(g+i)%users])
					return
				}
			}
		})
	}
	wg.Wait()

	n := db.ReadStmtCountForTest(database)
	authChain(ctx, t, database, hashes[0])
	if again := db.ReadStmtCountForTest(database); again != n || n < 3 {
		t.Errorf("statement cache held %d entries after the race and %d after one more chain, want the same, at least 3", n, again)
	}
}

// Reply snippets and link preview cards for any number of messages share a few cached
// statements.
func TestHistoryBatchReads_StatementCacheStaysSmall(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	userID := seedUser(t, database, "batch")
	chID := mustCreateChannel(t, database, "batch", "text", "", "", 0)
	ids := make([]int64, 40)
	for i := range ids {
		ids[i] = mustCreateMessage(t, database, chID, userID, "row", nil)
	}

	before := db.ReadStmtCountForTest(database)
	refs, err := database.GetReferencedMessages(ctx, chID, ids[:1])
	mustDo(t, "GetReferencedMessages", err)
	if len(refs) != 1 || refs[ids[0]] == nil {
		t.Fatalf("GetReferencedMessages(1 id) = %v", refs)
	}
	_, err = database.ListLinkPreviewsForMessages(ctx, ids[:1])
	mustDo(t, "ListLinkPreviewsForMessages", err)
	start := db.ReadStmtCountForTest(database)
	if start-before < 2 {
		t.Fatalf("one-id snippet and preview reads added %d cached statements, want at least 2", start-before)
	}
	for n := 2; n <= len(ids); n++ {
		refs, err := database.GetReferencedMessages(ctx, chID, ids[:n])
		mustDo(t, "GetReferencedMessages", err)
		if len(refs) != n {
			t.Fatalf("GetReferencedMessages(%d ids) returned %d snippets", n, len(refs))
		}
		_, err = database.ListLinkPreviewsForMessages(ctx, ids[:n])
		mustDo(t, "ListLinkPreviewsForMessages", err)
	}
	// 2..40 ids add at most the 16, 32 and 64 buckets of each padded query.
	if grown := db.ReadStmtCountForTest(database) - start; grown > 6 {
		t.Errorf("39 more batch sizes added %d cached statements, want at most 6", grown)
	}
	other := mustCreateChannel(t, database, "other", "text", "", "", 1)
	if refs, err := database.GetReferencedMessages(ctx, other, ids[:3]); err != nil || len(refs) != 0 {
		t.Errorf("snippets read from another channel = %v, %v; want none", refs, err)
	}
}

// A session row written before device and IP were always set still resolves, with
// both read as empty.
func TestGetSessionByTokenHash_NullDeviceAndIP(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	userID := seedUser(t, database, "legacy")
	_, err := database.ExecContext(ctx,
		`INSERT INTO sessions (user_id, token, device, ip_address, expires_at) VALUES (?, 'hash-null', NULL, NULL, datetime('now', '+1 day'))`,
		userID)
	mustDo(t, "insert legacy session", err)

	sess, err := database.GetSessionByTokenHash(ctx, "hash-null")
	mustDo(t, "GetSessionByTokenHash", err)
	if sess == nil {
		t.Fatal("a session with no device or IP did not resolve")
	}
	if sess.UserID != userID || sess.TokenHash != "hash-null" || sess.Device != "" || sess.IP != "" || sess.ExpiresAt == "" {
		t.Errorf("session = %+v, want user %d, token hash-null, empty device and IP, an expiry", *sess, userID)
	}

	_, err = database.CreateSession(ctx, userID, "hash-set", "desktop", "203.0.113.9")
	mustDo(t, "CreateSession", err)
	set, err := database.GetSessionByTokenHash(ctx, "hash-set")
	mustDo(t, "GetSessionByTokenHash", err)
	if set == nil || set.Device != "desktop" || set.IP != "203.0.113.9" {
		t.Errorf("session with device and IP = %+v", set)
	}
}

// A member's role ids and masks share one array; growing one must not write into the other.
func TestGetMemberRoles_IDsAndMasksStayApart(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	userID := seedUser(t, database, "holder")
	extra, err := database.CreateRole(ctx, "extra", nil, 0, 50, false, false)
	mustDo(t, "CreateRole", err)
	mustDo(t, "AddUserRole", database.AddUserRole(ctx, userID, extra.ID))

	held, err := database.GetMemberRoles(ctx, userID)
	mustDo(t, "GetMemberRoles", err)
	if held == nil || len(held.IDs) != 2 || len(held.Masks) != 2 || !slices.Contains(held.IDs, extra.ID) {
		t.Fatalf("GetMemberRoles = %+v, want two roles including %d", held, extra.ID)
	}
	masks := slices.Clone(held.Masks)
	_ = append(held.IDs, -1, -2)
	if !slices.Equal(held.Masks, masks) {
		t.Errorf("appending to IDs changed Masks from %v to %v", masks, held.Masks)
	}
}
