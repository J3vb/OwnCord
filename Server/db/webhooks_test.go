package db_test

import (
	"context"
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

func TestWebhookAccount_IsOneRowAndHiddenFromListings(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := openMigratedMemory(t)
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
	database := openMigratedMemory(t)
	author := seedUser(t, database, "alice")
	ch := seedChannel(t, database, "general")

	w, err := database.CreateWebhook(ctx, db.NewWebhook{ChannelID: ch, Name: "Deploys", TokenHash: []byte("h1"), CreatedBy: author})
	mustDo(t, "CreateWebhook", err)
	post, err := database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: w.ID, TokenHash: []byte("h1"), Content: "built"})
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
	_, err = database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: w.ID, TokenHash: []byte("h1"), Content: "late"})
	if !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("post after delete = %v, want ErrNotFound", err)
	}
}
