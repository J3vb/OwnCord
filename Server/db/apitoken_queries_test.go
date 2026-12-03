package db_test

import (
	"context"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// seedTokenUser creates a user with the given role and returns its ID.
func seedTokenUser(t *testing.T, database *db.DB, name string, roleID int) int64 {
	t.Helper()
	id, err := database.CreateUser(context.Background(), name, "hash", roleID)
	if err != nil {
		t.Fatalf("CreateUser(%q): %v", name, err)
	}
	return id
}

func TestAPIToken_CreateGetRevoke(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)
	uid := seedTokenUser(t, database, "owner", 1)

	id, err := database.CreateAPIToken(ctx, uid, "hash_active", "ci-bot", nil)
	mustDo(t, "CreateAPIToken", err)

	// Active token resolves.
	tok, err := database.GetActiveAPIToken(ctx, "hash_active")
	mustDo(t, "GetActiveAPIToken", err)
	if tok == nil {
		t.Fatal("expected active token, got nil")
	}
	if tok.UserID != uid || tok.Label != "ci-bot" {
		t.Fatalf("unexpected token %+v", tok)
	}

	// After revocation it no longer resolves.
	n, err := database.RevokeAPIToken(ctx, id)
	mustDo(t, "RevokeAPIToken", err)
	if n != 1 {
		t.Fatalf("RevokeAPIToken affected %d rows, want 1", n)
	}
	tok, err = database.GetActiveAPIToken(ctx, "hash_active")
	mustDo(t, "GetActiveAPIToken after revoke", err)
	if tok != nil {
		t.Fatal("revoked token must not resolve")
	}

	// Revoking again affects no rows.
	if n, _ := database.RevokeAPIToken(ctx, id); n != 0 {
		t.Fatalf("second revoke affected %d rows, want 0", n)
	}
}

func TestAPIToken_Expiry(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)
	uid := seedTokenUser(t, database, "owner", 1)

	pastT := time.Now().Add(-time.Hour)
	futureT := time.Now().Add(time.Hour)

	if _, err := database.CreateAPIToken(ctx, uid, "hash_past", "expired", &pastT); err != nil {
		t.Fatalf("CreateAPIToken past: %v", err)
	}
	if _, err := database.CreateAPIToken(ctx, uid, "hash_future", "valid", &futureT); err != nil {
		t.Fatalf("CreateAPIToken future: %v", err)
	}
	if _, err := database.CreateAPIToken(ctx, uid, "hash_never", "never", nil); err != nil {
		t.Fatalf("CreateAPIToken never: %v", err)
	}

	cases := []struct {
		hash    string
		wantHit bool
	}{
		{"hash_past", false},   // already expired
		{"hash_future", true},  // not yet expired
		{"hash_never", true},   // NULL expiry = never expires
		{"hash_absent", false}, // unknown
	}
	for _, c := range cases {
		tok, err := database.GetActiveAPIToken(ctx, c.hash)
		if err != nil {
			t.Fatalf("GetActiveAPIToken(%q): %v", c.hash, err)
		}
		if got := tok != nil; got != c.wantHit {
			t.Fatalf("GetActiveAPIToken(%q) hit=%v, want %v", c.hash, got, c.wantHit)
		}
	}
}

func TestAPIToken_TouchAndList(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)
	uid := seedTokenUser(t, database, "owner", 1)
	if _, err := database.CreateAPIToken(ctx, uid, "hash_touch", "bot", nil); err != nil {
		t.Fatalf("CreateAPIToken: %v", err)
	}

	mustDo(t, "TouchAPIToken", database.TouchAPIToken(ctx, "hash_touch"))

	list, err := database.ListAPITokens(ctx)
	mustDo(t, "ListAPITokens", err)
	if len(list) != 1 {
		t.Fatalf("ListAPITokens returned %d, want 1", len(list))
	}
	item := list[0]
	if item.Username != "owner" || item.Label != "bot" {
		t.Fatalf("unexpected list item %+v", item)
	}
	if item.LastUsed == nil {
		t.Fatal("Touch should have set last_used_at")
	}
}

func TestAPIToken_RevokeByLabel(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)
	uid := seedTokenUser(t, database, "owner", 1)
	if _, err := database.CreateAPIToken(ctx, uid, "hash_lbl", "mcp", nil); err != nil {
		t.Fatalf("CreateAPIToken: %v", err)
	}

	n, err := database.RevokeAPITokenByLabel(ctx, "mcp")
	mustDo(t, "RevokeAPITokenByLabel", err)
	if n != 1 {
		t.Fatalf("RevokeAPITokenByLabel affected %d rows, want 1", n)
	}
	tok, _ := database.GetActiveAPIToken(ctx, "hash_lbl")
	if tok != nil {
		t.Fatal("label-revoked token must not resolve")
	}
}

func TestGetOwnerUser(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)

	// No users yet → nil, nil.
	u, err := database.GetOwnerUser(ctx)
	mustDo(t, "GetOwnerUser (empty)", err)
	if u != nil {
		t.Fatalf("GetOwnerUser on empty DB = %+v, want nil", u)
	}

	// Owner (role 1, position 100) outranks a member (role 4) regardless of id order.
	seedTokenUser(t, database, "member", 4)
	ownerID := seedTokenUser(t, database, "owner", 1)

	u, err = database.GetOwnerUser(ctx)
	mustDo(t, "GetOwnerUser", err)
	if u == nil || u.ID != ownerID {
		t.Fatalf("GetOwnerUser = %+v, want owner id %d", u, ownerID)
	}
}

// A deleted account is anonymised and permanently banned in place, keeping its
// high-position role row. Without a banned filter that tombstone outranks every
// live admin forever and becomes the default identity for API-token creation,
// minting tokens the auth layer then rejects on every use.
func TestGetOwnerUser_SkipsBannedOwner(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)

	bannedOwnerID := seedTokenUser(t, database, "deleted-owner", 1)
	adminID := seedTokenUser(t, database, "live-admin", 2)

	mustDo(t, "BanUser", database.BanUser(ctx, bannedOwnerID, "account deleted", nil))

	u, err := database.GetOwnerUser(ctx)
	mustDo(t, "GetOwnerUser", err)
	if u == nil {
		t.Fatal("GetOwnerUser = nil, want the live admin")
	}
	if u.ID == bannedOwnerID {
		t.Fatalf("GetOwnerUser returned the banned owner (id %d) — a deleted account must never be the default token identity", u.ID)
	}
	if u.ID != adminID {
		t.Fatalf("GetOwnerUser = id %d, want live admin id %d", u.ID, adminID)
	}
}

// A temporary ban that has already lapsed must not exclude the owner: the query
// mirrors auth.IsEffectivelyBanned, which treats an elapsed ban_expires as not
// banned. Both spellings of ban_expires that the auth layer accepts are covered,
// because ' ' sorts below 'T' and a naive lexical compare reads a same-day
// space-form expiry as lapsed (or, in the other direction, a live ban as lapsed).
func TestGetOwnerUser_LapsedTempBanStaysEligible(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		expires string
		want    bool // true = owner should still be returned
	}{
		{"lapsed ISO-8601 Z form", time.Now().UTC().Add(-time.Hour).Format("2006-01-02T15:04:05Z"), true},
		{"lapsed space-separated form", time.Now().UTC().Add(-time.Hour).Format("2006-01-02 15:04:05"), true},
		{"live ban, ISO-8601 Z form", time.Now().UTC().Add(time.Hour).Format("2006-01-02T15:04:05Z"), false},
		{"live ban, space-separated form", time.Now().UTC().Add(time.Hour).Format("2006-01-02 15:04:05"), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			database := openMigratedMemory(t)
			ownerID := seedTokenUser(t, database, "owner", 1)
			adminID := seedTokenUser(t, database, "live-admin", 2)

			if _, err := database.ExecContext(ctx,
				`UPDATE users SET banned = 1, ban_expires = ? WHERE id = ?`, tc.expires, ownerID); err != nil {
				t.Fatalf("seed temp ban: %v", err)
			}

			u, err := database.GetOwnerUser(ctx)
			mustDo(t, "GetOwnerUser", err)
			if u == nil {
				t.Fatal("GetOwnerUser = nil, want a user")
			}
			if tc.want && u.ID != ownerID {
				t.Fatalf("GetOwnerUser = id %d, want owner id %d (lapsed ban must not exclude)", u.ID, ownerID)
			}
			if !tc.want && u.ID != adminID {
				t.Fatalf("GetOwnerUser = id %d, want admin id %d (live ban must exclude the owner)", u.ID, adminID)
			}
		})
	}
}

// The self-service token paths are scoped to one account: the listings name
// only that account's tokens, revoking your own refuses another account's
// token, and the revoke-all wipe leaves other accounts' tokens working.
func TestAPIToken_PerAccountListAndRevoke(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)
	alice := seedTokenUser(t, database, "alice-tokens", 1)
	bob := seedTokenUser(t, database, "bob-tokens", 4)

	a1, err := database.CreateAPIToken(ctx, alice, "hash_a1", "a-one", nil)
	mustDo(t, "CreateAPIToken a1", err)
	_, err = database.CreateAPIToken(ctx, alice, "hash_a2", "a-two", nil)
	mustDo(t, "CreateAPIToken a2", err)
	b1, err := database.CreateAPIToken(ctx, bob, "hash_b1", "b-one", nil)
	mustDo(t, "CreateAPIToken b1", err)

	mine, err := database.ListAPITokensByUser(ctx, alice)
	mustDo(t, "ListAPITokensByUser", err)
	if len(mine) != 2 {
		t.Fatalf("alice's tokens = %+v, want her two", mine)
	}
	for _, tok := range mine {
		if tok.UserID != alice || tok.Username != "alice-tokens" {
			t.Errorf("listed token %+v is not alice's", tok)
		}
	}

	// Revoking your own token refuses someone else's and takes your live one.
	if n, err := database.RevokeOwnAPIToken(ctx, alice, b1); err != nil || n != 0 {
		t.Fatalf("alice revoking bob's token = %d, %v; want 0 rows", n, err)
	}
	if n, err := database.RevokeOwnAPIToken(ctx, alice, a1); err != nil || n != 1 {
		t.Fatalf("alice revoking her token = %d, %v; want 1 row", n, err)
	}
	active, err := database.ListUserActiveAPITokens(ctx, alice)
	mustDo(t, "ListUserActiveAPITokens", err)
	if len(active) != 1 || active[0].Label != "a-two" || active[0].UserID != alice {
		t.Fatalf("alice's active tokens = %+v, want only a-two", active)
	}

	// Revoke-all takes alice's remaining token and leaves bob's working.
	if n, err := database.RevokeUserAPITokens(ctx, alice); err != nil || n != 1 {
		t.Fatalf("RevokeUserAPITokens(alice) = %d, %v; want 1", n, err)
	}
	if active, _ := database.ListUserActiveAPITokens(ctx, alice); len(active) != 0 {
		t.Errorf("alice still has active tokens: %+v", active)
	}
	if tok, err := database.GetActiveAPIToken(ctx, "hash_b1"); err != nil || tok == nil {
		t.Errorf("bob's token after alice's wipe = %+v, %v; want it still active", tok, err)
	}
}
