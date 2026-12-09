package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// recordingWebhookNotifier remembers each live delivery a post raised.
type recordingWebhookNotifier struct {
	mu   sync.Mutex
	seen []*WebhookPostResult
}

func (r *recordingWebhookNotifier) WebhookMessage(_ context.Context, res *WebhookPostResult) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.seen = append(r.seen, res)
}

func (r *recordingWebhookNotifier) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.seen)
}

func TestWebhookAdmin_CreateListAndNameValidation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	seedChannel(t, f.db, &db.Channel{ID: 11, Name: "voice", Type: "voice"})

	list, err := f.svc.List(ctx)
	if err != nil || len(list) != 1 || list[0].Name != "Deploys" || list[0].ChannelName != "general" || list[0].AvatarURL != nil {
		t.Fatalf("List = %+v, %v", list, err)
	}
	for _, name := range []string{"", "   ", strings.Repeat("x", MaxWebhookNameLen+1), strings.Repeat("x", MaxWebhookNameLen*16+1)} {
		if _, _, err := f.svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: name}); !errors.Is(err, ErrBadRequest) {
			t.Errorf("Create(name len %d) = %v, want ErrBadRequest", len(name), err)
		}
	}
	if _, _, err := f.svc.Create(ctx, 1, WebhookInput{ChannelID: 11, Name: "v"}); !errors.Is(err, ErrBadRequest) {
		t.Errorf("Create in a voice channel = %v, want ErrBadRequest", err)
	}
	if _, _, err := f.svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: "pic", AvatarID: "missing"}); !errors.Is(err, ErrBadRequest) {
		t.Errorf("Create with an unknown picture = %v, want ErrBadRequest", err)
	}
	spaced, _, err := f.svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: "  Build   Bot "})
	if err != nil || spaced.Name != "Build Bot" {
		t.Errorf("Create spaced name = %+v, %v; want collapsed spaces", spaced, err)
	}
}

func TestWebhookAdmin_CreateRefusesPastTheCap(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	for i := 1; i < db.MaxWebhooks; i++ {
		if _, _, err := f.svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: "w"}); err != nil {
			t.Fatalf("Create %d: %v", i, err)
		}
	}
	if _, _, err := f.svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: "w"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("Create past the cap = %v, want ErrConflict", err)
	}
}

// An ordinary account holding the name the hidden webhook account needs makes Create a conflict that says so,
// not a generic internal error.
func TestWebhookAdmin_CreateRefusesWhenAnAccountHoldsTheWebhookName(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := newTestDB(t)
	seedUser(t, database, &db.User{ID: 1, Username: "alice", Status: "online"})
	seedUser(t, database, &db.User{ID: 2, Username: db.WebhookAccountName, Status: "offline"})
	seedChannel(t, database, &db.Channel{ID: 10, Name: "general", Type: "text"})
	svc := NewWebhookService(database, nil)

	_, _, err := svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: "Deploys"})
	if !errors.Is(err, ErrConflict) || errors.Is(err, ErrInternal) {
		t.Fatalf("Create = %v, want ErrConflict", err)
	}
	if msg := err.Error(); !strings.Contains(msg, "an account already uses the name") || !strings.Contains(msg, db.WebhookAccountName) {
		t.Errorf("Create error = %q, want it to name the account clash", msg)
	}
	if list, err := svc.List(ctx); err != nil || len(list) != 0 {
		t.Errorf("List = %+v, %v; want nothing created", list, err)
	}
}

func TestWebhookAdmin_UpdateKeepsUnsetFieldsAndRefuses(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	seedChannel(t, f.db, &db.Channel{ID: 12, Name: "alerts", Type: "text"})
	seedChannel(t, f.db, &db.Channel{ID: 13, Name: "voice", Type: "voice"})

	v, err := f.svc.Update(ctx, 1, f.id, WebhookUpdate{AllowEveryone: new(true)})
	if err != nil || v.Name != "Deploys" || v.ChannelID != 10 || !v.AllowEveryone {
		t.Fatalf("Update allow_everyone = %+v, %v; want the rest kept", v, err)
	}
	v, err = f.svc.Update(ctx, 1, f.id, WebhookUpdate{Name: new("  Renamed  "), ChannelID: new(int64(12)), AvatarID: new("")})
	if err != nil || v.Name != "Renamed" || v.ChannelID != 12 || v.ChannelName != "alerts" || v.AvatarURL != nil || !v.AllowEveryone {
		t.Fatalf("Update name+channel = %+v, %v", v, err)
	}
	if _, err := f.svc.Update(ctx, 1, f.id, WebhookUpdate{Name: new("  ")}); !errors.Is(err, ErrBadRequest) {
		t.Errorf("blank name = %v, want ErrBadRequest", err)
	}
	if _, err := f.svc.Update(ctx, 1, f.id, WebhookUpdate{ChannelID: new(int64(13))}); !errors.Is(err, ErrBadRequest) {
		t.Errorf("voice channel = %v, want ErrBadRequest", err)
	}
	if _, err := f.svc.Update(ctx, 1, f.id, WebhookUpdate{AvatarID: new("missing")}); !errors.Is(err, ErrBadRequest) {
		t.Errorf("unknown picture = %v, want ErrBadRequest", err)
	}
	if _, err := f.svc.Update(ctx, 1, f.id+99, WebhookUpdate{Name: new("x")}); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown webhook = %v, want ErrNotFound", err)
	}
	list, err := f.svc.List(ctx)
	if err != nil || len(list) != 1 || list[0].Name != "Renamed" || list[0].ChannelID != 12 {
		t.Errorf("refused updates changed the webhook: %+v, %v", list, err)
	}
}

func TestWebhookAdmin_RotateAndDeleteUnknown(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	if _, err := f.svc.Rotate(ctx, 1, f.id+99); !errors.Is(err, ErrNotFound) {
		t.Errorf("Rotate unknown = %v, want ErrNotFound", err)
	}
	if err := f.svc.Delete(ctx, 1, f.id+99); !errors.Is(err, ErrNotFound) {
		t.Errorf("Delete unknown = %v, want ErrNotFound", err)
	}
	if err := f.svc.Delete(ctx, 1, f.id); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if err := f.svc.Delete(ctx, 1, f.id); !errors.Is(err, ErrNotFound) {
		t.Errorf("second Delete = %v, want ErrNotFound", err)
	}
}

func TestWebhookAdmin_StoreFailuresAreInternal(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	if err := f.db.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	checks := map[string]error{
		"List":   second2(f.svc.List(ctx)),
		"Create": second3(f.svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: "x"})),
		"Update": second2(f.svc.Update(ctx, 1, f.id, WebhookUpdate{Name: new("x")})),
		"Rotate": second2(f.svc.Rotate(ctx, 1, f.id)),
		"Delete": f.svc.Delete(ctx, 1, f.id),
		"Post":   second2(f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "x"})),
	}
	for name, err := range checks {
		if !errors.Is(err, ErrInternal) {
			t.Errorf("%s on a closed store = %v, want ErrInternal", name, err)
		}
	}
}

func second2[T any](_ T, err error) error         { return err }
func second3[A, B any](_ A, _ B, err error) error { return err }

func TestWebhookPost_NotifierReceivesCommittedMessage(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	n := &recordingWebhookNotifier{}
	f.svc.SetNotifier(n)

	res, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "shipped", Username: "  Release   Bot "})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if n.count() != 1 || n.seen[0].MessageID != res.MessageID || res.Name != "Release Bot" || res.AccountID == 0 {
		t.Fatalf("notified %d times; result %+v", n.count(), res)
	}
	// The second post reuses the cached hidden account.
	again, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "again"})
	if err != nil || again.AccountID != res.AccountID {
		t.Errorf("second post = %+v, %v; want the same account %d", again, err, res.AccountID)
	}
}

func TestWebhookPost_UsernameOverrideFallsBackToWebhookName(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	for name, username := range map[string]string{
		"markup only":    "<b></b>",
		"too much input": strings.Repeat("x", MaxWebhookNameLen*16+1),
	} {
		res, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "hi", Username: username})
		if err != nil || res.Name != "Deploys" {
			t.Errorf("%s: Post = %+v, %v; want the webhook's own name", name, res, err)
		}
	}
	long := strings.Repeat("y", MaxWebhookNameLen+10)
	res, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "hi", Username: long})
	if err != nil || res.Name != strings.Repeat("y", MaxWebhookNameLen) {
		t.Errorf("long username: %+v, %v; want it cut to %d", res, err, MaxWebhookNameLen)
	}
}

func TestWebhookEmbeds_Rendering(t *testing.T) {
	t.Parallel()
	fields := make([]WebhookEmbedField, 0, maxWebhookEmbedFields+3)
	for range maxWebhookEmbedFields + 3 {
		fields = append(fields, WebhookEmbedField{Name: "k", Value: "v"})
	}
	e := WebhookEmbed{
		Title: "T", URL: "javascript:alert(1)", Description: " d ",
		Fields: append([]WebhookEmbedField{{}}, fields...), Timestamp: "2026-01-01",
	}
	e.Author = &struct {
		Name string `json:"name"`
	}{Name: " Ann "}
	e.Footer = &struct {
		Text string `json:"text"`
	}{Text: "foot"}
	got := embedMarkdown(&e)
	if strings.Contains(got, "javascript") || !strings.Contains(got, "**T**") || !strings.HasPrefix(got, "*Ann*\n") {
		t.Errorf("embed = %q; want a plain title, no unsafe link", got)
	}
	if n := strings.Count(got, "**k**: v"); n != maxWebhookEmbedFields-1 {
		t.Errorf("%d fields rendered, want %d (empty one skipped, cap applied)", n, maxWebhookEmbedFields-1)
	}
	if !strings.HasSuffix(got, "-# foot · 2026-01-01") {
		t.Errorf("embed footer = %q", got)
	}
	if md := embedMarkdown(&WebhookEmbed{Title: "L", URL: "https://example.com/x"}); md != "**[L](https://example.com/x)**" {
		t.Errorf("linked title = %q", md)
	}
	if md := embedMarkdown(&WebhookEmbed{}); md != "" {
		t.Errorf("empty embed = %q, want nothing", md)
	}

	embeds := make([]WebhookEmbed, maxWebhookEmbeds+2)
	for i := range embeds {
		embeds[i] = WebhookEmbed{Title: "e"}
	}
	text := webhookText("  intro ", embeds)
	if n := strings.Count(text, "**e**"); n != maxWebhookEmbeds || !strings.HasPrefix(text, "intro\n\n") {
		t.Errorf("webhookText rendered %d embeds in %q", n, text)
	}
}

func TestWebhookLimiter_SweepDropsIdleBuckets(t *testing.T) {
	t.Parallel()
	l := newWebhookLimiter()
	l.allow(1)
	l.allow(2)
	l.mu.Lock()
	l.buckets[1].last = l.buckets[1].last.Add(-2 * webhookIdleAfter)
	l.lastSweep = l.lastSweep.Add(-2 * webhookIdleAfter)
	l.mu.Unlock()
	l.allow(3)
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, ok := l.buckets[1]; ok {
		t.Error("an idle bucket survived the sweep")
	}
	if _, ok := l.buckets[2]; !ok {
		t.Error("a recent bucket was swept")
	}
}
