package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/linkpreview"
	"github.com/J3vb/OwnCord/Server/permissions"
)

type webhookFixture struct {
	svc *WebhookService
	db  *db.DB
	id  int64
	tok string
}

func newWebhookFixture(t *testing.T, allowEveryone bool) *webhookFixture {
	t.Helper()
	database := newTestDB(t)
	seedMemberRole(t, database, permissions.SendMessages|permissions.ReadMessages)
	seedUser(t, database, &db.User{ID: 1, Username: "alice", Status: "online"})
	seedUserRole(t, database, 1, permissions.MemberRoleID)
	seedChannel(t, database, &db.Channel{ID: 10, Name: "general", Type: "text"})
	permSvc := NewPermissionService(database, permissions.NewChecker(database))
	msgs := NewMessageService(database, permSvc, nil)
	msgs.RunBackgroundInlineForTest()
	svc := NewWebhookService(database, msgs)
	view, tok, err := svc.Create(context.Background(), 1, WebhookInput{ChannelID: 10, Name: "Deploys", AllowEveryone: allowEveryone})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	return &webhookFixture{svc: svc, db: database, id: view.ID, tok: tok}
}

func TestWebhookPost_OK(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	res, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "hello"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if res.Name != "Deploys" || res.ChannelID != 10 || res.Content != "hello" || res.MessageID == 0 {
		t.Fatalf("unexpected result %+v", res)
	}
}

func TestWebhookPost_BadTokenAndUnknownAreNotFound(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	if _, err := f.svc.Post(context.Background(), f.id, "nope", WebhookPostInput{Content: "x"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("bad token: %v", err)
	}
	if _, err := f.svc.Post(context.Background(), f.id+99, f.tok, WebhookPostInput{Content: "x"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown webhook: %v", err)
	}
}

func TestWebhookPost_EmptyIsBadRequest(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	if _, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "  "}); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("empty: %v", err)
	}
}

func TestWebhookRotate_KillsOldToken(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	fresh, err := f.svc.Rotate(context.Background(), 1, f.id)
	if err != nil {
		t.Fatalf("Rotate: %v", err)
	}
	if _, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "old"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old token still posts: %v", err)
	}
	if _, err := f.svc.Post(context.Background(), f.id, fresh, WebhookPostInput{Content: "new"}); err != nil {
		t.Fatalf("new token: %v", err)
	}
}

func TestWebhookDeleteAndRotate_RaceWithPosts(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	ctx := context.Background()
	var wg sync.WaitGroup
	var mu sync.Mutex
	deleted := false
	var postedAfterDelete bool
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 8 {
				mu.Lock()
				wasDeleted := deleted
				mu.Unlock()
				_, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "burst"})
				if err == nil && wasDeleted {
					mu.Lock()
					postedAfterDelete = true
					mu.Unlock()
				}
			}
		}()
	}
	if err := f.svc.Delete(ctx, 1, f.id); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	mu.Lock()
	deleted = true
	mu.Unlock()
	wg.Wait()
	if postedAfterDelete {
		t.Fatal("a post succeeded after Delete returned")
	}
	if _, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "late"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("post after delete: %v", err)
	}
}

func TestWebhookChannelDelete_Cascades(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	if _, err := f.db.ExecContext(context.Background(), `DELETE FROM channels WHERE id = 10`); err != nil {
		t.Fatalf("delete channel: %v", err)
	}
	list, err := f.svc.List(context.Background())
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 0 {
		t.Fatalf("webhooks survived channel delete: %d", len(list))
	}
}

func TestWebhookPost_EmbedsBecomeText(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	e := WebhookEmbed{
		Title: "Build", URL: "https://ci.example/1", Description: "passed",
		Fields: []WebhookEmbedField{{Name: "branch", Value: "dev"}},
	}
	e.Footer = &struct {
		Text string `json:"text"`
	}{Text: "ci"}
	res, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "intro", Embeds: []WebhookEmbed{e}})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	for _, want := range []string{"intro", "**[Build](https://ci.example/1)**", "passed", "**branch**: dev", "-# ci"} {
		if !strings.Contains(res.Content, want) {
			t.Errorf("content %q lacks %q", res.Content, want)
		}
	}
	bad := WebhookEmbed{Title: "x", URL: "javascript:alert(1)"}
	res, err = f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Embeds: []WebhookEmbed{bad}})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if strings.Contains(res.Content, "javascript:") {
		t.Errorf("non-http url linked: %q", res.Content)
	}
}

func TestWebhookPost_UsernameOverrideSanitised(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	long := strings.Repeat("n", 80)
	res, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "x", Username: "Bo\x00b‮" + long})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if n := len([]rune(res.Name)); n == 0 || n > MaxWebhookNameLen {
		t.Fatalf("name %q has %d runes", res.Name, n)
	}
	if strings.ContainsAny(res.Name, "\x00‮") {
		t.Fatalf("name keeps control characters: %q", res.Name)
	}
	res, err = f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "x", Username: "\x01\x02"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if res.Name != "Deploys" {
		t.Fatalf("empty override should fall back, got %q", res.Name)
	}
}

func TestWebhookPost_EveryoneOnlyWhenAllowed(t *testing.T) {
	t.Parallel()
	off := newWebhookFixture(t, false)
	res, err := off.svc.Post(context.Background(), off.id, off.tok, WebhookPostInput{Content: "@everyone hi"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if res.MentionsEveryone || res.MentionsHere {
		t.Fatalf("everyone not suppressed: %+v", res)
	}
	on := newWebhookFixture(t, true)
	res, err = on.svc.Post(context.Background(), on.id, on.tok, WebhookPostInput{Content: "@everyone hi"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if !res.MentionsEveryone {
		t.Fatalf("everyone dropped though allowed: %+v", res)
	}
}

func TestWebhookPost_RateLimited(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	var limited *RateLimitedError
	for range webhookBurst + 5 {
		_, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "spam"})
		if err != nil {
			if !errors.As(err, &limited) || !errors.Is(err, ErrRateLimited) {
				t.Fatalf("unexpected error: %v", err)
			}
			break
		}
	}
	if limited == nil || limited.RetryAfter <= 0 {
		t.Fatalf("expected a rate limit with a wait, got %v", limited)
	}
}

// movingStore moves the webhook to another channel right after it authenticates, the window between a post's
// check and its write.
type movingStore struct {
	*db.DB
	moveTo int64
	actor  int64
}

func (m *movingStore) AuthenticateWebhook(ctx context.Context, id int64, hash []byte) (*db.WebhookTarget, error) {
	target, err := m.DB.AuthenticateWebhook(ctx, id, hash)
	if err != nil {
		return nil, err
	}
	if _, err := m.DB.UpdateWebhook(ctx, id, db.WebhookPatch{ChannelID: m.moveTo, Name: target.Name, ActorID: m.actor}); err != nil {
		return nil, err
	}
	return target, nil
}

// A webhook moved in the window between authentication and the write is authenticated again once, and the
// message lands in the channel it now belongs to.
func TestWebhookPost_MovedBetweenAuthAndInsertIsRetried(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	seedChannel(t, f.db, &db.Channel{ID: 11, Name: "other", Type: "text"})
	permSvc := NewPermissionService(f.db, permissions.NewChecker(f.db))
	msgs := NewMessageService(f.db, permSvc, nil)
	msgs.RunBackgroundInlineForTest()
	svc := NewWebhookService(&movingStore{DB: f.db, moveTo: 11, actor: 1}, msgs)

	res, err := svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "hello"})
	if err != nil {
		t.Fatalf("post across a move: %v", err)
	}
	if res.ChannelID != 11 {
		t.Fatalf("posted to channel %d, want 11", res.ChannelID)
	}
}

// flippingStore moves the webhook between two channels on every authentication, so no attempt ever finds it
// where it authenticated.
type flippingStore struct {
	*db.DB
	home  int64
	other int64
	actor int64
}

func (m *flippingStore) AuthenticateWebhook(ctx context.Context, id int64, hash []byte) (*db.WebhookTarget, error) {
	target, err := m.DB.AuthenticateWebhook(ctx, id, hash)
	if err != nil {
		return nil, err
	}
	dest := m.other
	if target.ChannelID == m.other {
		dest = m.home
	}
	if _, err := m.DB.UpdateWebhook(ctx, id, db.WebhookPatch{ChannelID: dest, Name: target.Name, ActorID: m.actor}); err != nil {
		return nil, err
	}
	return target, nil
}

// A webhook that keeps moving posts nothing and answers ErrWebhookBusy, never ErrNotFound: the webhook exists.
func TestWebhookPost_KeepsMovingIsBusyNotMissing(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	seedChannel(t, f.db, &db.Channel{ID: 11, Name: "other", Type: "text"})
	permSvc := NewPermissionService(f.db, permissions.NewChecker(f.db))
	msgs := NewMessageService(f.db, permSvc, nil)
	msgs.RunBackgroundInlineForTest()
	svc := NewWebhookService(&flippingStore{DB: f.db, home: 10, other: 11, actor: 1}, msgs)

	_, err := svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "hello"})
	if !errors.Is(err, ErrWebhookBusy) || errors.Is(err, ErrNotFound) {
		t.Fatalf("post across repeated moves = %v, want ErrWebhookBusy", err)
	}
	var n int
	if err := f.db.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM message_webhook_authors`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("webhook messages = %d, %v; want none", n, err)
	}
}

func TestWebhookPost_QueuesLinkPreviews(t *testing.T) {
	t.Parallel()
	f := newWebhookFixture(t, false)
	q := &recordingUnfurler{}
	f.svc.msgs.SetLinkUnfurler(q)
	res, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "build https://example.com/run/1 done"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if _, err := f.svc.Post(context.Background(), f.id, f.tok, WebhookPostInput{Content: "no links here"}); err != nil {
		t.Fatalf("Post: %v", err)
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.jobs) != 1 {
		t.Fatalf("queued %d jobs, want 1 (the post with a link)", len(q.jobs))
	}
	var job linkpreview.Job = q.jobs[0]
	if job.MessageID != res.MessageID || job.ChannelID != 10 || job.Edited {
		t.Fatalf("job = %+v, want message %d in channel 10, not an edit", job, res.MessageID)
	}
}
