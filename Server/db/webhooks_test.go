package db_test

import (
	"context"
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func TestWebhookAccount_IsOneRowAndHiddenFromListings(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	alice := seedUser(t, database, "alice")

	id, err := database.EnsureWebhookAccount(ctx)
	mustDo(t, "EnsureWebhookAccount", err)
	again, err := database.EnsureWebhookAccount(ctx)
	if err != nil || again != id {
		t.Fatalf("second EnsureWebhookAccount = %d, %v; want %d", again, err, id)
	}
	if _, err := database.ExecContext(ctx,
		`INSERT INTO users (username, password, role_id, registration_status) VALUES ('other', '!', 4, 'webhook')`); err == nil {
		t.Error("a second webhook account was accepted")
	}
	u, err := database.GetUserByID(ctx, id)
	if err != nil || u == nil || !u.IsSystemAccount() {
		t.Fatalf("GetUserByID = %+v, %v; want a hidden account", u, err)
	}

	members, err := database.ListMembers(ctx)
	mustDo(t, "ListMembers", err)
	for _, m := range members {
		if m.ID == id {
			t.Error("ListMembers returned the webhook account")
		}
	}
	all, err := database.ListAllUsers(ctx, db.UserListFilter{}, 100, 0)
	mustDo(t, "ListAllUsers", err)
	for _, x := range all {
		if x.ID == id {
			t.Error("ListAllUsers returned the webhook account")
		}
	}
	if n, err := database.UserCount(ctx); err != nil || n != 1 {
		t.Errorf("UserCount = %d, %v; want 1", n, err)
	}
	if n, err := database.CountUsersWithoutTOTP(ctx); err != nil || n != 1 {
		t.Errorf("CountUsersWithoutTOTP = %d, %v; want 1", n, err)
	}
	byName, err := database.GetUserIDsByUsernames(ctx, []string{"alice", db.WebhookAccountName})
	mustDo(t, "GetUserIDsByUsernames", err)
	if _, ok := byName[db.WebhookAccountName]; ok || byName["alice"] != alice {
		t.Errorf("GetUserIDsByUsernames = %v, want only alice", byName)
	}
	targets, err := database.ListMentionTargetsByUserIDs(ctx, []int64{alice, id})
	mustDo(t, "ListMentionTargetsByUserIDs", err)
	if len(targets) != 1 || targets[0].UserID != alice {
		t.Errorf("ListMentionTargetsByUserIDs = %+v, want only alice", targets)
	}
}

func TestWebhookMessage_CarriesAuthorAndSurvivesWebhookDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	author := seedUser(t, database, "alice")
	ch := seedChannel(t, database, "general")

	w, err := database.CreateWebhook(ctx, db.NewWebhook{ChannelID: ch, Name: "Deploys", TokenHash: []byte("h1"), CreatedBy: author})
	mustDo(t, "CreateWebhook", err)
	post, err := database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: w.ID, TokenHash: []byte("h1"), ChannelID: ch, Content: "built"})
	mustDo(t, "CreateWebhookMessage", err)

	msgs, err := database.GetMessagesForAPI(ctx, ch, 0, 50, author)
	mustDo(t, "GetMessagesForAPI", err)
	if len(msgs) != 1 || msgs[0].WebhookAuthor == nil || msgs[0].WebhookAuthor.Name != "Deploys" ||
		msgs[0].WebhookAuthor.WebhookID == nil || *msgs[0].WebhookAuthor.WebhookID != w.ID {
		t.Fatalf("messages = %+v, want one webhook-authored message", msgs)
	}

	mustDo(t, "DeleteWebhook", database.DeleteWebhook(ctx, w.ID))
	msgs, err = database.GetMessagesForAPI(ctx, ch, 0, 50, author)
	mustDo(t, "GetMessagesForAPI", err)
	if len(msgs) != 1 || msgs[0].ID != post.Message.ID || msgs[0].WebhookAuthor == nil ||
		msgs[0].WebhookAuthor.WebhookID != nil || msgs[0].WebhookAuthor.Name != "Deploys" {
		t.Fatalf("after delete = %+v, want the message kept with its name and no webhook id", msgs)
	}
	_, err = database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: w.ID, TokenHash: []byte("h1"), ChannelID: ch, Content: "late"})
	if !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("post after delete = %v, want ErrNotFound", err)
	}
}

func webhookMessageCount(ctx context.Context, t *testing.T, database *db.DB) int {
	t.Helper()
	var n int
	if err := database.QueryRowContext(ctx, `SELECT COUNT(*) FROM message_webhook_authors`).Scan(&n); err != nil {
		t.Fatalf("count webhook messages: %v", err)
	}
	return n
}

// A post whose caller authenticated before the webhook changed must write nothing: the transaction checks the
// token hash and the channel again. A deleted or rotated webhook is ErrNotFound; one that only moved is
// ErrWebhookMoved, so the caller can tell it from a webhook that is gone.
func TestCreateWebhookMessage_StaleAuthenticationPostsNothing(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, tc := range []struct {
		name   string
		want   error
		change func(t *testing.T, database *db.DB, id, otherCh int64, actor int64)
	}{
		{"rotated", db.ErrNotFound, func(t *testing.T, database *db.DB, id, _, _ int64) {
			mustDo(t, "RotateWebhookToken", database.RotateWebhookToken(ctx, id, []byte("h2")))
		}},
		{"deleted", db.ErrNotFound, func(t *testing.T, database *db.DB, id, _, _ int64) {
			mustDo(t, "DeleteWebhook", database.DeleteWebhook(ctx, id))
		}},
		{"moved", db.ErrWebhookMoved, func(t *testing.T, database *db.DB, id, otherCh, actor int64) {
			_, err := database.UpdateWebhook(ctx, id, db.WebhookPatch{ChannelID: &otherCh, Name: new("Deploys"), ActorID: actor})
			mustDo(t, "UpdateWebhook", err)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			database := testdb.Open(t)
			author, err := database.CreateUser(ctx, "alice", "hash", 4)
			mustDo(t, "CreateUser", err)
			ch, err := database.CreateChannel(ctx, "general", "text", "", "", 0)
			mustDo(t, "CreateChannel", err)
			other, err := database.CreateChannel(ctx, "other", "text", "", "", 0)
			mustDo(t, "CreateChannel", err)
			w, err := database.CreateWebhook(ctx, db.NewWebhook{ChannelID: ch, Name: "Deploys", TokenHash: []byte("h1"), CreatedBy: author})
			mustDo(t, "CreateWebhook", err)
			target, err := database.AuthenticateWebhook(ctx, w.ID, []byte("h1"))
			mustDo(t, "AuthenticateWebhook", err)

			tc.change(t, database, w.ID, other, author)

			_, err = database.CreateWebhookMessage(ctx, db.WebhookPostParams{
				WebhookID: w.ID, TokenHash: []byte("h1"), ChannelID: target.ChannelID, Content: "stale",
			})
			if !errors.Is(err, tc.want) {
				t.Fatalf("post with stale authentication = %v, want %v", err, tc.want)
			}
			if n := webhookMessageCount(ctx, t, database); n != 0 {
				t.Fatalf("%d webhook messages written, want none", n)
			}
			var msgs int
			if err := database.QueryRowContext(ctx, `SELECT COUNT(*) FROM messages WHERE content = 'stale'`).Scan(&msgs); err != nil || msgs != 0 {
				t.Fatalf("message rows = %d, %v; want none", msgs, err)
			}
		})
	}
}
