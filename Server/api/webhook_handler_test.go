package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
)

type webhookHarness struct {
	router   http.Handler
	id       int64
	token    string
	database *db.DB
	svc      *service.Services
}

func newWebhookHarness(t *testing.T) *webhookHarness {
	t.Helper()
	database := testdb.Open(t)
	pinGateRoles(t, database)
	owner, _, _ := seedGatePrincipals(t, database)
	_ = owner
	ctx := context.Background()
	if _, err := database.ExecContext(ctx,
		`INSERT INTO channels (id, name, type, position) VALUES (500, 'hooks', 'text', 0)`); err != nil {
		t.Fatalf("seed channel: %v", err)
	}
	svc := service.New(database, auth.NewRateLimiter())
	view, token, err := svc.Webhooks.Create(ctx, 1, service.WebhookInput{ChannelID: 500, Name: "Monitor"})
	if err != nil {
		t.Fatalf("create webhook: %v", err)
	}
	r := chi.NewRouter()
	api.MountWebhookRoutes(r, svc, auth.NewRateLimiter(), nil)
	return &webhookHarness{router: r, id: view.ID, token: token, database: database, svc: svc}
}

func (h *webhookHarness) post(path, contentType, body string) *httptest.ResponseRecorder {
	return doBody(h.router, http.MethodPost, path, "", bytes.NewBufferString(body), contentType)
}

func (h *webhookHarness) path(prefix string) string {
	return fmt.Sprintf("%s/%d/%s", prefix, h.id, h.token)
}

func TestWebhookPost_JSONReturnsNoContent(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	for _, prefix := range []string{"/api/webhooks", "/api/v1/webhooks"} {
		rec := h.post(h.path(prefix), "application/json", `{"content":"hello"}`)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("%s: status %d body %s", prefix, rec.Code, rec.Body.String())
		}
	}
}

func TestWebhookPost_SlackTextAlias(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	rec := h.post(h.path("/api/webhooks")+"?wait=true", "application/json", `{"text":"from slack"}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "from slack") {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
}

func TestWebhookPost_PlainTextAndWait(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	rec := h.post(h.path("/api/webhooks")+"?wait=true", "text/plain; charset=utf-8", "disk is full")
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	var got struct {
		ID        int64  `json:"id"`
		ChannelID int64  `json:"channel_id"`
		Username  string `json:"username"`
		Content   string `json:"content"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	if got.ID == 0 || got.ChannelID != 500 || got.Username != "Monitor" || got.Content != "disk is full" {
		t.Fatalf("reply %+v", got)
	}
}

func TestWebhookPost_NotFoundIsUniform(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	badToken := h.post(fmt.Sprintf("/api/webhooks/%d/wrong", h.id), "application/json", `{"content":"x"}`)
	unknown := h.post(fmt.Sprintf("/api/webhooks/%d/%s", h.id+50, h.token), "application/json", `{"content":"x"}`)
	garbage := h.post("/api/webhooks/abc/"+h.token, "application/json", `{"content":"x"}`)
	for name, rec := range map[string]*httptest.ResponseRecorder{"bad token": badToken, "unknown": unknown, "garbage id": garbage} {
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	if badToken.Body.String() != unknown.Body.String() {
		t.Errorf("bad token and unknown webhook answer differently: %q vs %q", badToken.Body.String(), unknown.Body.String())
	}
}

func TestWebhookPost_BadRequests(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	cases := map[string]struct{ ct, body string }{
		"empty json":    {"application/json", `{}`},
		"blank content": {"application/json", `{"content":"   "}`},
		"not json":      {"application/json", `nope`},
		"empty text":    {"text/plain", ""},
	}
	for name, c := range cases {
		if rec := h.post(h.path("/api/webhooks"), c.ct, c.body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d body %s", name, rec.Code, rec.Body.String())
		}
	}
}

func TestWebhookPost_BodyCap(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	big := strings.Repeat("a", 64<<10+1)
	if rec := h.post(h.path("/api/webhooks"), "text/plain", big); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status %d, want 413", rec.Code)
	}
	if rec := h.post(h.path("/api/webhooks"), "application/json", `{"content":"`+big+`"}`); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("json status %d, want 413", rec.Code)
	}
}

func TestWebhookPost_RateLimitedSendsRetryAfter(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	var rec *httptest.ResponseRecorder
	for range 40 {
		rec = h.post(h.path("/api/webhooks"), "text/plain", "spam")
		if rec.Code == http.StatusTooManyRequests {
			break
		}
	}
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("never rate limited, last status %d", rec.Code)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Error("429 without Retry-After")
	}
}

// The route is limited per client IP before the handler reads the body: past the limit the answer is a 429 with
// Retry-After, whatever the body or the token.
func TestWebhookPost_PerIPRateLimitBeforeBody(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	path := h.path("/api/webhooks")
	var last *httptest.ResponseRecorder
	for range 130 {
		last = h.post(path, "application/json", `not json at all`)
		if last.Code == http.StatusTooManyRequests {
			break
		}
		if last.Code != http.StatusBadRequest {
			t.Fatalf("status %d body %s", last.Code, last.Body.String())
		}
	}
	if last.Code != http.StatusTooManyRequests {
		t.Fatalf("no 429 after 130 posts, last status %d", last.Code)
	}
	if last.Header().Get("Retry-After") == "" {
		t.Error("429 without Retry-After")
	}
	// A guessed token is limited the same way, and the limit is the route's, not the webhook's.
	if rec := h.post(fmt.Sprintf("/api/webhooks/%d/wrong", h.id), "application/json", `{"content":"x"}`); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("bad token past the limit: status %d", rec.Code)
	}
}
