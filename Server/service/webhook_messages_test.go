package service

import (
	"context"
	"errors"
	"sync"
	"testing"
)

// recordingMessageNotifier is recordingWebhookNotifier plus the edits and deletes a webhook raised.
type recordingMessageNotifier struct {
	recordingWebhookNotifier
	mu      sync.Mutex
	edits   []*EditMessageResult
	deletes []*DeleteMessageResult
}

func (r *recordingMessageNotifier) WebhookMessageEdited(_ context.Context, res *EditMessageResult) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.edits = append(r.edits, res)
}

func (r *recordingMessageNotifier) WebhookMessageDeleted(_ context.Context, res *DeleteMessageResult) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.deletes = append(r.deletes, res)
}

func TestWebhookMessage_GetEditDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	n := &recordingMessageNotifier{}
	f.svc.SetNotifier(n)
	posted, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "deploy started"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}

	got, err := f.svc.GetMessage(ctx, f.id, f.tok, posted.MessageID)
	if err != nil || got.Content != "deploy started" || got.WebhookID != f.id || got.EditedAt != nil {
		t.Fatalf("GetMessage = %+v, %v", got, err)
	}

	edited, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{Content: "deploy done <@1>"})
	if err != nil || edited.Content != "deploy done <@1>" || edited.EditedAt == nil {
		t.Fatalf("EditMessage = %+v, %v", edited, err)
	}
	if len(n.edits) != 1 || n.edits[0].MessageID != posted.MessageID || n.edits[0].Content != edited.Content ||
		len(n.edits[0].Mentions) != 1 || n.edits[0].Mentions[0] != 1 {
		t.Fatalf("edit notifications = %+v", n.edits)
	}

	if err := f.svc.DeleteMessage(ctx, f.id, f.tok, posted.MessageID); err != nil {
		t.Fatalf("DeleteMessage: %v", err)
	}
	if len(n.deletes) != 1 || n.deletes[0].MessageID != posted.MessageID || n.deletes[0].ChannelID != 10 {
		t.Fatalf("delete notifications = %+v", n.deletes)
	}
	if _, err := f.svc.GetMessage(ctx, f.id, f.tok, posted.MessageID); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetMessage after delete = %v, want ErrNotFound", err)
	}
	if _, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{Content: "late"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("EditMessage after delete = %v, want ErrNotFound", err)
	}
	if err := f.svc.DeleteMessage(ctx, f.id, f.tok, posted.MessageID); !errors.Is(err, ErrNotFound) {
		t.Errorf("second DeleteMessage = %v, want ErrNotFound", err)
	}
}

// A message is reachable only through the webhook that posted it, with its current token: a member's message,
// another webhook's message and a wrong or rotated token all look like a missing message.
func TestWebhookMessage_OnlyItsOwnWebhook(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	other, otherTok, err := f.svc.Create(ctx, 1, WebhookInput{ChannelID: 10, Name: "Other"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	posted, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "mine"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	member, err := f.db.CreateMessage(ctx, 10, 1, "a member's message", nil)
	if err != nil {
		t.Fatalf("CreateMessage: %v", err)
	}
	cases := map[string]struct {
		id    int64
		tok   string
		msgID int64
	}{
		"another webhook":   {other.ID, otherTok, posted.MessageID},
		"a member message":  {f.id, f.tok, member},
		"wrong token":       {f.id, "nope", posted.MessageID},
		"unknown message":   {f.id, f.tok, posted.MessageID + 999},
		"unknown webhook":   {f.id + 999, f.tok, posted.MessageID},
		"another's own tok": {f.id, otherTok, posted.MessageID},
	}
	for name, c := range cases {
		if _, err := f.svc.GetMessage(ctx, c.id, c.tok, c.msgID); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: GetMessage = %v, want ErrNotFound", name, err)
		}
		if _, err := f.svc.EditMessage(ctx, c.id, c.tok, c.msgID, WebhookPostInput{Content: "x"}); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: EditMessage = %v, want ErrNotFound", name, err)
		}
		if err := f.svc.DeleteMessage(ctx, c.id, c.tok, c.msgID); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: DeleteMessage = %v, want ErrNotFound", name, err)
		}
	}
	if m, err := f.db.GetMessage(ctx, member); err != nil || m.Deleted || m.Content != "a member's message" {
		t.Errorf("member message changed: %+v, %v", m, err)
	}

	fresh, err := f.svc.Rotate(ctx, 1, f.id)
	if err != nil {
		t.Fatalf("Rotate: %v", err)
	}
	if _, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{Content: "x"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("old token edits: %v", err)
	}
	if _, err := f.svc.GetMessage(ctx, f.id, fresh, posted.MessageID); err != nil {
		t.Errorf("new token cannot read its webhook's message: %v", err)
	}
}

func TestWebhookMessage_EditRefusesEmptyAndKeepsEveryoneRule(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, true)
	posted, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "plain"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if _, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{Content: "  "}); !errors.Is(err, ErrBadRequest) {
		t.Errorf("empty edit = %v, want ErrBadRequest", err)
	}
	loud, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{Content: "@everyone up"})
	if err != nil || !loud.MentionsEveryone {
		t.Fatalf("edit to @everyone on an allowing webhook = %+v, %v", loud, err)
	}
	quiet, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{
		Content: "@everyone up", AllowedMentions: &WebhookAllowedMentions{Parse: []string{}},
	})
	if err != nil || quiet.MentionsEveryone {
		t.Fatalf("edit with parse [] = %+v, %v; want no @everyone", quiet, err)
	}
}

// Edits and deletes spend the same per-webhook budget as posts.
func TestWebhookMessage_EditsShareThePostLimit(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	posted, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "x"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	var limited error
	for i := range 40 {
		if _, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{Content: "edit " + string(rune('a'+i%26))}); err != nil {
			limited = err
			break
		}
	}
	if rl, ok := errors.AsType[*RateLimitedError](limited); !ok || rl.RetryAfter <= 0 {
		t.Fatalf("40 edits a minute = %v; want a RateLimitedError", limited)
	}
	if _, err := f.svc.Info(ctx, f.id, f.tok); err != nil {
		t.Errorf("Info is not limited by posts: %v", err)
	}
}

func TestWebhookInfo(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	info, err := f.svc.Info(ctx, f.id, f.tok)
	if err != nil || info.Name != "Deploys" || info.ChannelID != 10 || info.ID != f.id {
		t.Fatalf("Info = %+v, %v", info, err)
	}
	if _, err := f.svc.Info(ctx, f.id, "nope"); !errors.Is(err, ErrNotFound) {
		t.Errorf("Info with a wrong token = %v", err)
	}
}

// A closed store answers ErrInternal, not a refusal.
func TestWebhookMessage_StoreFailureIsInternal(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newWebhookFixture(t, false)
	posted, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "x"})
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if err := f.db.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := f.svc.GetMessage(ctx, f.id, f.tok, posted.MessageID); !errors.Is(err, ErrInternal) {
		t.Errorf("GetMessage = %v, want ErrInternal", err)
	}
	if err := f.svc.DeleteMessage(ctx, f.id, f.tok, posted.MessageID); !errors.Is(err, ErrInternal) {
		t.Errorf("DeleteMessage = %v, want ErrInternal", err)
	}
	if _, err := f.svc.Info(ctx, f.id, f.tok); !errors.Is(err, ErrInternal) {
		t.Errorf("Info = %v, want ErrInternal", err)
	}
}

// Only messages in the webhook's current channel, while that channel takes webhook posts, can be read, edited
// or deleted: a moved webhook leaves its old messages behind, and an archived channel's history stays put.
func TestWebhookMessage_OnlyInTheCurrentWritableChannel(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for name, change := range map[string]func(f *webhookFixture){
		"channel archived": func(f *webhookFixture) {
			if _, err := f.db.ExecContext(ctx, `UPDATE channels SET archived = 1 WHERE id = 10`); err != nil {
				t.Fatalf("archive: %v", err)
			}
		},
		"webhook moved": func(f *webhookFixture) {
			if _, err := f.db.ExecContext(ctx, `INSERT INTO channels (id, name, type, position) VALUES (11, 'other', 'text', 1)`); err != nil {
				t.Fatalf("seed channel: %v", err)
			}
			to := int64(11)
			if _, err := f.svc.Update(ctx, 1, f.id, WebhookUpdate{ChannelID: &to}); err != nil {
				t.Fatalf("move: %v", err)
			}
		},
	} {
		f := newWebhookFixture(t, false)
		posted, err := f.svc.Post(ctx, f.id, f.tok, WebhookPostInput{Content: "kept"})
		if err != nil {
			t.Fatalf("%s: Post: %v", name, err)
		}
		change(f)
		if _, err := f.svc.GetMessage(ctx, f.id, f.tok, posted.MessageID); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: GetMessage = %v, want ErrNotFound", name, err)
		}
		if _, err := f.svc.EditMessage(ctx, f.id, f.tok, posted.MessageID, WebhookPostInput{Content: "changed"}); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: EditMessage = %v, want ErrNotFound", name, err)
		}
		if err := f.svc.DeleteMessage(ctx, f.id, f.tok, posted.MessageID); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: DeleteMessage = %v, want ErrNotFound", name, err)
		}
		if m, err := f.db.GetMessage(ctx, posted.MessageID); err != nil || m.Deleted || m.Content != "kept" || m.EditedAt != nil {
			t.Errorf("%s: message changed: %+v, %v", name, m, err)
		}
	}
}
