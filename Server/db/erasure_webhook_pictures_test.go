package db_test

import (
	"context"
	"slices"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// Erasing the account that uploaded a webhook's picture keeps the picture on the webhook and on
// the messages it posted: like emoji, it is a server asset and passes to the heir.
func TestEraseAccount_WebhookPicturePassesToTheHeir(t *testing.T) {
	t.Parallel()
	f := seedWebhookFixture(t)
	ctx := context.Background()
	heir := seedUser(t, f.database, "heir")
	pic := seedUnlinked(t, f.database, f.admin, "image/png")
	if _, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{AvatarID: &pic, ActorID: f.admin}); err != nil {
		t.Fatalf("UpdateWebhook: %v", err)
	}
	post, err := f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{
		WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Content: "deployed",
	})
	mustDo(t, "CreateWebhookMessage", err)
	var stored string
	if err := f.database.QueryRowContext(ctx, `SELECT stored_as FROM attachments WHERE id = ?`, pic).Scan(&stored); err != nil {
		t.Fatal(err)
	}

	job, err := f.database.EraseAccount(ctx, f.admin, "")
	mustDo(t, "EraseAccount", err)

	var uploader int64
	if err := f.database.QueryRowContext(ctx, `SELECT uploader_id FROM attachments WHERE id = ?`, pic).Scan(&uploader); err != nil {
		t.Fatalf("webhook picture gone: %v", err)
	}
	if uploader != heir {
		t.Errorf("picture uploader = %d, want the heir %d", uploader, heir)
	}
	if slices.Contains(job.Files, stored) {
		t.Errorf("job files %v would delete the webhook picture %q", job.Files, stored)
	}
	w, err := f.database.GetWebhook(ctx, f.webhook.ID)
	mustDo(t, "GetWebhook", err)
	if w.AvatarID == nil || *w.AvatarID != pic {
		t.Errorf("webhook avatar = %v, want %q", w.AvatarID, pic)
	}
	var onMessage string
	if err := f.database.QueryRowContext(ctx,
		`SELECT avatar_id FROM message_webhook_authors WHERE message_id = ?`, post.Message.ID).Scan(&onMessage); err != nil || onMessage != pic {
		t.Errorf("posted message's picture = %q (%v), want %q", onMessage, err, pic)
	}
}
