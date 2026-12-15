package db_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

type webhookFixture struct {
	database *db.DB
	admin    int64
	channel  int64
	webhook  *db.Webhook
}

func seedWebhookFixture(t *testing.T) webhookFixture {
	t.Helper()
	database := testdb.Open(t)
	admin := seedUser(t, database, "admin")
	ch := seedChannel(t, database, "general")
	w, err := database.CreateWebhook(context.Background(), db.NewWebhook{ChannelID: ch, Name: "Deploys", TokenHash: []byte("h1"), CreatedBy: admin})
	mustDo(t, "CreateWebhook", err)
	return webhookFixture{database: database, admin: admin, channel: ch, webhook: w}
}

func TestWebhooks_ListAndGet(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	second, err := f.database.CreateWebhook(ctx, db.NewWebhook{ChannelID: f.channel, Name: "Alerts", TokenHash: []byte("h2"), AllowEveryone: true, CreatedBy: f.admin})
	mustDo(t, "CreateWebhook", err)

	list, err := f.database.ListWebhooks(ctx)
	mustDo(t, "ListWebhooks", err)
	if len(list) != 2 || list[0].ID != f.webhook.ID || list[1].ID != second.ID {
		t.Fatalf("ListWebhooks = %+v, want both webhooks oldest first", list)
	}
	if list[0].ChannelName != "general" || list[0].AllowEveryone || !list[1].AllowEveryone {
		t.Errorf("ListWebhooks fields = %+v / %+v", list[0], list[1])
	}
	got, err := f.database.GetWebhook(ctx, second.ID)
	if err != nil || got == nil || got.Name != "Alerts" || got.CreatedBy == nil || *got.CreatedBy != f.admin {
		t.Fatalf("GetWebhook = %+v, %v", got, err)
	}
	if missing, err := f.database.GetWebhook(ctx, 9999); err != nil || missing != nil {
		t.Errorf("GetWebhook(unknown) = %+v, %v; want nil, nil", missing, err)
	}
}

func TestWebhooks_ClosedDatabaseSurfacesErrors(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	mustDo(t, "Close", f.database.Close())

	checks := map[string]error{
		"ListWebhooks":  second(f.database.ListWebhooks(ctx)),
		"GetWebhook":    second(f.database.GetWebhook(ctx, f.webhook.ID)),
		"CreateWebhook": second(f.database.CreateWebhook(ctx, db.NewWebhook{ChannelID: f.channel, Name: "x", TokenHash: []byte("x"), CreatedBy: f.admin})),
		"UpdateWebhook": second(f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: new(f.channel), Name: new("x"), ActorID: f.admin})),
		"Rotate":        f.database.RotateWebhookToken(ctx, f.webhook.ID, []byte("x")),
		"Delete":        f.database.DeleteWebhook(ctx, f.webhook.ID),
		"Authenticate":  second(f.database.AuthenticateWebhook(ctx, f.webhook.ID, []byte("h1"))),
		"EnsureAccount": second(f.database.EnsureWebhookAccount(ctx)),
		"Post":          second(f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Content: "x"})),
		"AvatarFile":    second(f.database.IsWebhookAvatarFile(ctx, "f")),
	}
	for name, err := range checks {
		if err == nil {
			t.Errorf("%s on a closed database returned no error", name)
		}
	}
	if errors.Is(checks["Authenticate"], db.ErrNotFound) {
		t.Error("a database failure was reported as a wrong token")
	}
}

// second drops a call's value so a table can compare just the errors.
func second[T any](_ T, err error) error { return err }

func TestCreateWebhook_Refusals(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	voice := seedVoiceChannel(t, f.database, "voice")
	archived := seedChannel(t, f.database, "old")
	mustDo(t, "archive", execOne(ctx, f.database, `UPDATE channels SET archived = 1 WHERE id = ?`, archived))
	pending := seedChannel(t, f.database, "importing")
	mustDo(t, "pending", execOne(ctx, f.database, `UPDATE channels SET import_pending = 1 WHERE id = ?`, pending))
	thread := seedThreadRow(t, f.database, f.channel, "t")
	other := seedUser(t, f.database, "other")
	foreign := seedUnlinked(t, f.database, other, "image/png")
	notImage := seedUnlinked(t, f.database, f.admin, "text/plain")
	linkedMsg := seedAttached(t, f.database, f.channel, f.admin, "m", "image/png")
	var linkedID string
	if err := f.database.QueryRowContext(ctx, `SELECT id FROM attachments WHERE message_id = ?`, linkedMsg).Scan(&linkedID); err != nil {
		t.Fatal(err)
	}
	missing := "no-such-attachment"

	for _, tc := range []struct {
		name   string
		ch     int64
		avatar *string
		want   error
	}{
		{"unknown channel", 9999, nil, db.ErrWebhookChannel},
		{"voice channel", voice, nil, db.ErrWebhookChannel},
		{"archived channel", archived, nil, db.ErrWebhookChannel},
		{"import pending channel", pending, nil, db.ErrWebhookChannel},
		{"thread", thread, nil, db.ErrWebhookChannel},
		{"unknown avatar", f.channel, &missing, db.ErrWebhookAvatar},
		{"avatar of another uploader", f.channel, &foreign, db.ErrWebhookAvatar},
		{"avatar that is not an image", f.channel, &notImage, db.ErrWebhookAvatar},
		{"avatar already on a message", f.channel, &linkedID, db.ErrWebhookAvatar},
	} {
		_, err := f.database.CreateWebhook(ctx, db.NewWebhook{ChannelID: tc.ch, Name: "n", AvatarID: tc.avatar, TokenHash: []byte("x"), CreatedBy: f.admin})
		if !errors.Is(err, tc.want) {
			t.Errorf("%s: CreateWebhook = %v, want %v", tc.name, err, tc.want)
		}
	}
	list, err := f.database.ListWebhooks(ctx)
	mustDo(t, "ListWebhooks", err)
	if len(list) != 1 {
		t.Errorf("%d webhooks after refusals, want only the seeded one", len(list))
	}
}

func execOne(ctx context.Context, database *db.DB, q string, args ...any) error {
	_, err := database.ExecContext(ctx, q, args...)
	return err
}

func TestCreateWebhook_LimitAndAccountNameTaken(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	for i := 1; i < db.MaxWebhooks; i++ {
		_, err := f.database.CreateWebhook(ctx, db.NewWebhook{ChannelID: f.channel, Name: fmt.Sprintf("w%d", i), TokenHash: []byte("x"), CreatedBy: f.admin})
		mustDo(t, "CreateWebhook", err)
	}
	_, err := f.database.CreateWebhook(ctx, db.NewWebhook{ChannelID: f.channel, Name: "one too many", TokenHash: []byte("x"), CreatedBy: f.admin})
	if !errors.Is(err, db.ErrWebhookLimit) {
		t.Fatalf("CreateWebhook past the cap = %v, want ErrWebhookLimit", err)
	}

	// An ordinary account holding the reserved name blocks the hidden account, and the insert rolls back.
	clash := testdb.Open(t)
	ch := seedChannel(t, clash, "general")
	admin := seedUser(t, clash, "admin")
	seedUser(t, clash, db.WebhookAccountName)
	if _, err := clash.EnsureWebhookAccount(ctx); !errors.Is(err, db.ErrWebhookNameTaken) {
		t.Fatalf("EnsureWebhookAccount = %v, want ErrWebhookNameTaken", err)
	}
	if _, err := clash.CreateWebhook(ctx, db.NewWebhook{ChannelID: ch, Name: "n", TokenHash: []byte("x"), CreatedBy: admin}); !errors.Is(err, db.ErrWebhookNameTaken) {
		t.Fatalf("CreateWebhook = %v, want ErrWebhookNameTaken", err)
	}
	if list, err := clash.ListWebhooks(ctx); err != nil || len(list) != 0 {
		t.Errorf("ListWebhooks = %v, %v; want the insert rolled back", list, err)
	}
}

func TestUpdateWebhook_WritesAndRefuses(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	other := seedChannel(t, f.database, "other")
	voice := seedVoiceChannel(t, f.database, "voice")
	pic := seedUnlinked(t, f.database, f.admin, "image/webp")
	stranger := seedUser(t, f.database, "stranger")
	theirs := seedUnlinked(t, f.database, stranger, "image/png")

	w, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: new(other), Name: new("Renamed"), AvatarID: &pic, AllowEveryone: new(true), ActorID: f.admin})
	mustDo(t, "UpdateWebhook", err)
	if w.ChannelID != other || w.ChannelName != "other" || w.Name != "Renamed" || !w.AllowEveryone || w.AvatarID == nil || *w.AvatarID != pic {
		t.Fatalf("UpdateWebhook = %+v", w)
	}
	// Keeping the current picture needs no ownership check, even for a different actor.
	if _, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: new(other), Name: new("Renamed"), AvatarID: &pic, ActorID: stranger}); err != nil {
		t.Errorf("keeping the current avatar: %v", err)
	}

	if _, err := f.database.UpdateWebhook(ctx, 9999, db.WebhookPatch{ChannelID: new(other), Name: new("x"), ActorID: f.admin}); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("update of an unknown webhook = %v, want ErrNotFound", err)
	}
	if _, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: new(voice), Name: new("x"), ActorID: f.admin}); !errors.Is(err, db.ErrWebhookChannel) {
		t.Errorf("move to a voice channel = %v, want ErrWebhookChannel", err)
	}
	if _, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: new(other), Name: new("x"), AvatarID: &theirs, ActorID: f.admin}); !errors.Is(err, db.ErrWebhookAvatar) {
		t.Errorf("someone else's upload as picture = %v, want ErrWebhookAvatar", err)
	}
	after, err := f.database.GetWebhook(ctx, f.webhook.ID)
	mustDo(t, "GetWebhook", err)
	if after.ChannelID != other || after.Name != "Renamed" {
		t.Errorf("refused updates changed the webhook: %+v", after)
	}
}

func TestWebhookTokens_RotateDeleteAuthenticate(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)

	if _, err := f.database.AuthenticateWebhook(ctx, f.webhook.ID, []byte("wrong")); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("wrong token = %v, want ErrNotFound", err)
	}
	if _, err := f.database.AuthenticateWebhook(ctx, 9999, []byte("h1")); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("unknown webhook = %v, want ErrNotFound", err)
	}
	target, err := f.database.AuthenticateWebhook(ctx, f.webhook.ID, []byte("h1"))
	if err != nil || target.ChannelID != f.channel || target.Name != "Deploys" {
		t.Fatalf("AuthenticateWebhook = %+v, %v", target, err)
	}

	mustDo(t, "Rotate", f.database.RotateWebhookToken(ctx, f.webhook.ID, []byte("h2")))
	if _, err := f.database.AuthenticateWebhook(ctx, f.webhook.ID, []byte("h1")); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("old token after rotate = %v, want ErrNotFound", err)
	}
	if _, err := f.database.AuthenticateWebhook(ctx, f.webhook.ID, []byte("h2")); err != nil {
		t.Errorf("new token after rotate: %v", err)
	}
	if err := f.database.RotateWebhookToken(ctx, 9999, []byte("x")); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("rotate of an unknown webhook = %v, want ErrNotFound", err)
	}
	mustDo(t, "Delete", f.database.DeleteWebhook(ctx, f.webhook.ID))
	if err := f.database.DeleteWebhook(ctx, f.webhook.ID); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("second delete = %v, want ErrNotFound", err)
	}
}

func TestCreateWebhookMessage_NameOverrideEveryoneAndUnusableChannel(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	other := seedChannel(t, f.database, "other")

	post, err := f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{
		WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Name: "Override", Content: "@everyone hi", MentionsEveryone: true,
	})
	mustDo(t, "CreateWebhookMessage", err)
	if post.AuthorName != "Override" || post.MentionsEveryone || post.Message.MentionsEveryone {
		t.Errorf("post = %+v; want the name override and @everyone dropped while the webhook disallows it", post)
	}
	plain, err := f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Content: "x"})
	mustDo(t, "CreateWebhookMessage", err)
	if plain.AuthorName != "Deploys" {
		t.Errorf("author = %q, want the webhook's own name", plain.AuthorName)
	}
	var lastUsed *string
	if err := f.database.QueryRowContext(ctx, `SELECT last_used_at FROM webhooks WHERE id = ?`, f.webhook.ID).Scan(&lastUsed); err != nil || lastUsed == nil {
		t.Errorf("last_used_at = %v, %v; want it stamped", lastUsed, err)
	}

	_, err = f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: new(f.channel), Name: new("Deploys"), AllowEveryone: new(true), ActorID: f.admin})
	mustDo(t, "UpdateWebhook", err)
	loud, err := f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Content: "@everyone", MentionsEveryone: true})
	mustDo(t, "CreateWebhookMessage", err)
	if !loud.MentionsEveryone || !loud.Message.MentionsEveryone {
		t.Errorf("@everyone dropped although the webhook allows it: %+v", loud)
	}

	// A channel that became unusable after authentication refuses the post.
	mustDo(t, "move", execOne(ctx, f.database, `UPDATE webhooks SET channel_id = ? WHERE id = ?`, other, f.webhook.ID))
	mustDo(t, "archive", execOne(ctx, f.database, `UPDATE channels SET archived = 1 WHERE id = ?`, other))
	_, err = f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: other, Content: "x"})
	if !errors.Is(err, db.ErrWebhookChannel) {
		t.Errorf("post into an archived channel = %v, want ErrWebhookChannel", err)
	}
}

func TestIsWebhookAvatarFile(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	pic := seedUnlinked(t, f.database, f.admin, "image/png")
	loose := seedUnlinked(t, f.database, f.admin, "image/png")
	if ok, err := f.database.IsWebhookAvatarFile(ctx, pic); err != nil || ok {
		t.Fatalf("before use = %v, %v; want false", ok, err)
	}
	_, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ChannelID: new(f.channel), Name: new("Deploys"), AvatarID: &pic, ActorID: f.admin})
	mustDo(t, "UpdateWebhook", err)
	if ok, err := f.database.IsWebhookAvatarFile(ctx, pic); err != nil || !ok {
		t.Errorf("webhook picture = %v, %v; want true", ok, err)
	}
	if ok, err := f.database.IsWebhookAvatarFile(ctx, loose); err != nil || ok {
		t.Errorf("unrelated upload = %v, %v; want false", ok, err)
	}
}

// Withdrawing an unsent upload keeps it while a webhook shows it or a message the webhook posted
// carries it as its picture.
func TestDiscardUnlinked_KeepsWebhookPictures(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	pic := seedUnlinked(t, f.database, f.admin, "image/png")
	_, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{AvatarID: &pic, ActorID: f.admin})
	mustDo(t, "UpdateWebhook", err)
	if _, found, err := f.database.DiscardUnlinkedAttachment(ctx, pic, f.admin); err != nil || found {
		t.Fatalf("discard of a webhook's picture = found %v, %v; want kept", found, err)
	}

	post, err := f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Content: "deployed"})
	mustDo(t, "CreateWebhookMessage", err)
	_, err = f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ClearAvatar: true, ActorID: f.admin})
	mustDo(t, "UpdateWebhook clear", err)
	if _, found, err := f.database.DiscardUnlinkedAttachment(ctx, pic, f.admin); err != nil || found {
		t.Fatalf("discard of a past post's picture = found %v, %v; want kept", found, err)
	}

	mustDo(t, "clear post picture", execOne(ctx, f.database, `UPDATE message_webhook_authors SET avatar_id = NULL WHERE message_id = ?`, post.Message.ID))
	if _, found, err := f.database.DiscardUnlinkedAttachment(ctx, pic, f.admin); err != nil || !found {
		t.Errorf("discard of a picture nothing shows = found %v, %v; want discarded", found, err)
	}
}

func TestWebhookAuthor_OnSearchAndReplyReferences(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	post, err := f.database.CreateWebhookMessage(ctx, db.WebhookPostParams{WebhookID: f.webhook.ID, TokenHash: []byte("h1"), ChannelID: f.channel, Content: "deployed zebra"})
	mustDo(t, "CreateWebhookMessage", err)

	results, err := f.database.SearchMessagesFiltered(ctx, db.SearchQuery{Text: "zebra", ChannelIDs: []int64{f.channel}}, db.SearchPage{Limit: 10})
	mustDo(t, "SearchMessagesFiltered", err)
	if len(results) != 1 || results[0].WebhookAuthor == nil || results[0].WebhookAuthor.Name != "Deploys" {
		t.Fatalf("search = %+v, want the webhook byline", results)
	}

	refs, err := f.database.GetReferencedMessages(ctx, f.channel, []int64{post.Message.ID})
	mustDo(t, "GetReferencedMessages", err)
	if r := refs[post.Message.ID]; r == nil || r.WebhookAuthor == nil || r.WebhookAuthor.Name != "Deploys" {
		t.Fatalf("referenced = %+v, want the webhook byline", r)
	}
	mustDo(t, "Close", f.database.Close())
	if _, err := f.database.GetMessagesForAPI(ctx, f.channel, 0, 10, f.admin); err == nil {
		t.Error("GetMessagesForAPI on a closed database returned no error")
	}
}

// Two updates of different fields that both start from the same state both survive: each merges against the
// row read inside its own write transaction, not against a copy read before it.
func TestUpdateWebhook_ConcurrentPatchesOfDifferentFieldsBothSurvive(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	other := seedChannel(t, f.database, "other")

	start := make(chan struct{})
	errs := make(chan error, 2)
	patches := []db.WebhookPatch{
		{Name: new("Renamed"), ActorID: f.admin},
		{ChannelID: new(other), AllowEveryone: new(true), ActorID: f.admin},
	}
	for _, p := range patches {
		go func() {
			<-start
			_, err := f.database.UpdateWebhook(ctx, f.webhook.ID, p)
			errs <- err
		}()
	}
	close(start)
	for range patches {
		mustDo(t, "UpdateWebhook", <-errs)
	}
	got, err := f.database.GetWebhook(ctx, f.webhook.ID)
	mustDo(t, "GetWebhook", err)
	if got.Name != "Renamed" || got.ChannelID != other || !got.AllowEveryone {
		t.Fatalf("after both updates = %+v, want the new name, channel and @everyone flag", got)
	}
}

// An omitted field keeps the stored value; ClearAvatar removes the picture and an empty patch changes nothing.
func TestUpdateWebhook_OmittedFieldsKeepStoredValues(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := seedWebhookFixture(t)
	pic := seedUnlinked(t, f.database, f.admin, "image/png")
	_, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{AvatarID: &pic, AllowEveryone: new(true), ActorID: f.admin})
	mustDo(t, "set picture", err)
	w, err := f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{Name: new("Renamed"), ActorID: f.admin})
	mustDo(t, "rename", err)
	if w.AvatarID == nil || *w.AvatarID != pic || !w.AllowEveryone || w.ChannelID != f.channel {
		t.Fatalf("rename changed other fields: %+v", w)
	}
	w, err = f.database.UpdateWebhook(ctx, f.webhook.ID, db.WebhookPatch{ClearAvatar: true, ActorID: f.admin})
	mustDo(t, "clear picture", err)
	if w.AvatarID != nil || w.Name != "Renamed" {
		t.Fatalf("clearing the picture = %+v", w)
	}
}
