package db_test

import (
	"context"
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// postWebhookMessage posts content through the fixture's webhook and returns the message id.
func postWebhookMessage(t *testing.T, f webhookFixture, content string) int64 {
	t.Helper()
	post, err := f.database.CreateWebhookMessage(context.Background(), db.WebhookPostParams{
		WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Content: content,
	})
	mustDo(t, "CreateWebhookMessage", err)
	return post.Message.ID
}

func TestWebhookMessages_GetEditDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	id := postWebhookMessage(t, f, "first")

	got, err := f.database.GetWebhookMessage(ctx, f.webhook.ID, []byte("h1"), id)
	if err != nil || got.Content != "first" || got.Name != "Deploys" || got.ChannelID != f.channel || got.EditedAt != nil {
		t.Fatalf("GetWebhookMessage = %+v, %v", got, err)
	}

	edited, err := f.database.EditWebhookMessage(ctx, db.WebhookEditParams{
		WebhookID: f.webhook.ID, TokenHash: []byte("h1"), MessageID: id, Content: "second",
		MentionedUserIDs: []int64{f.admin}, MentionsEveryone: true,
	})
	if err != nil || edited.Content != "second" || edited.EditedAt == nil || edited.MentionsEveryone {
		t.Fatalf("EditWebhookMessage = %+v, %v; want new text, an edit time and no @everyone (not allowed)", edited, err)
	}
	var mentions int
	mustDo(t, "count mentions", f.database.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM message_mentions WHERE message_id = ?`, id).Scan(&mentions))
	if mentions != 1 {
		t.Errorf("mention rows = %d, want 1", mentions)
	}

	mustDo(t, "DeleteWebhookMessage", f.database.DeleteWebhookMessage(ctx, f.webhook.ID, []byte("h1"), id))
	if err := f.database.DeleteWebhookMessage(ctx, f.webhook.ID, []byte("h1"), id); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("second delete = %v, want ErrNotFound", err)
	}
	if _, err := f.database.GetWebhookMessage(ctx, f.webhook.ID, []byte("h1"), id); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("get after delete = %v, want ErrNotFound", err)
	}
	if _, err := f.database.EditWebhookMessage(ctx, db.WebhookEditParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), MessageID: id, Content: "x"}); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("edit after delete = %v, want ErrNotFound", err)
	}
}

func TestWebhookMessages_RefusalsAreNotFound(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	id := postWebhookMessage(t, f, "mine")
	other, err := f.database.CreateWebhook(ctx, db.NewWebhook{ChannelID: f.channel, Name: "Other", TokenHash: []byte("h2"), CreatedBy: f.admin})
	mustDo(t, "CreateWebhook", err)
	member, err := f.database.CreateMessage(ctx, f.channel, f.admin, "a member's", nil)
	mustDo(t, "CreateMessage", err)

	for name, c := range map[string]struct {
		hook  int64
		hash  string
		msgID int64
	}{
		"wrong token":      {f.webhook.ID, "nope", id},
		"unknown webhook":  {9999, "h1", id},
		"another webhook":  {other.ID, "h2", id},
		"a member message": {f.webhook.ID, "h1", member},
	} {
		if _, err := f.database.GetWebhookMessage(ctx, c.hook, []byte(c.hash), c.msgID); !errors.Is(err, db.ErrNotFound) {
			t.Errorf("%s: get = %v", name, err)
		}
		if _, err := f.database.EditWebhookMessage(ctx, db.WebhookEditParams{WebhookID: c.hook, TokenHash: []byte(c.hash), MessageID: c.msgID, Content: "x"}); !errors.Is(err, db.ErrNotFound) {
			t.Errorf("%s: edit = %v", name, err)
		}
		if err := f.database.DeleteWebhookMessage(ctx, c.hook, []byte(c.hash), c.msgID); !errors.Is(err, db.ErrNotFound) {
			t.Errorf("%s: delete = %v", name, err)
		}
	}

	// A webhook moved to another channel, or a channel archived, leaves the old messages as they are.
	second := seedChannel(t, f.database, "second")
	_, err = f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: &second})
	mustDo(t, "UpdateWebhook", err)
	if _, err := f.database.GetWebhookMessage(ctx, f.webhook.ID, []byte("h1"), id); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("moved: get = %v", err)
	}
	inSecond := func() int64 {
		post, err := f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: second, Content: "new"})
		mustDo(t, "CreateWebhookMessage", err)
		return post.Message.ID
	}()
	_, err = f.database.ExecContext(ctx, `UPDATE channels SET archived = 1 WHERE id = ?`, second)
	mustDo(t, "archive", err)
	if err := f.database.DeleteWebhookMessage(ctx, f.webhook.ID, []byte("h1"), inSecond); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("archived: delete = %v", err)
	}
}

func TestWebhookMessages_ClosedDatabaseSurfacesErrors(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	id := postWebhookMessage(t, f, "x")
	mustDo(t, "Close", f.database.Close())
	checks := map[string]error{
		"Get":    second(f.database.GetWebhookMessage(ctx, f.webhook.ID, []byte("h1"), id)),
		"Edit":   second(f.database.EditWebhookMessage(ctx, db.WebhookEditParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), MessageID: id, Content: "y"})),
		"Delete": f.database.DeleteWebhookMessage(ctx, f.webhook.ID, []byte("h1"), id),
	}
	for name, err := range checks {
		if err == nil || errors.Is(err, db.ErrNotFound) {
			t.Errorf("%s on a closed database = %v, want a store error", name, err)
		}
	}
}
