package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// lastMessage is the newest message in the webhook channel.
func (h *webhookHarness) lastMessage(t *testing.T) (id int64, content string, deleted bool) {
	t.Helper()
	var del int64
	err := h.database.QueryRowContext(context.Background(),
		`SELECT id, content, deleted FROM messages WHERE channel_id = 500 ORDER BY id DESC LIMIT 1`).Scan(&id, &content, &del)
	if err != nil {
		t.Fatalf("read last message: %v", err)
	}
	return id, content, del != 0
}

func (h *webhookHarness) messageCount(t *testing.T) int {
	t.Helper()
	var n int
	if err := h.database.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM messages WHERE channel_id = 500`).Scan(&n); err != nil {
		t.Fatalf("count: %v", err)
	}
	return n
}

func (h *webhookHarness) do(method, path, contentType, body string, header map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for k, v := range header {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.router.ServeHTTP(rec, req)
	return rec
}

func TestWebhookPost_MultipartPayloadJSONSkipsFiles(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("payload_json", `{"content":"backup done","username":"Unraid"}`)
	fw, _ := mw.CreateFormFile("files[0]", "report.txt")
	_, _ = fw.Write(bytes.Repeat([]byte("x"), 200<<10))
	_ = mw.Close()
	rec := h.do(http.MethodPost, h.path("/api/webhooks")+"?wait=true", mw.FormDataContentType(), buf.String(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	if _, content, _ := h.lastMessage(t); content != "backup done\n-# Not attached: report.txt" {
		t.Errorf("content = %q", content)
	}
	if !strings.Contains(rec.Body.String(), `"username":"Unraid"`) {
		t.Errorf("reply %s lacks the per-message name", rec.Body.String())
	}
}

func TestWebhookPost_MultipartContentFieldAndLimits(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("content", "plain field")
	_ = mw.Close()
	if rec := h.do(http.MethodPost, h.path("/api/webhooks"), mw.FormDataContentType(), buf.String(), nil); rec.Code != http.StatusNoContent {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	if _, content, _ := h.lastMessage(t); content != "plain field" {
		t.Errorf("content = %q", content)
	}

	buf.Reset()
	mw = multipart.NewWriter(&buf)
	_ = mw.WriteField("content", strings.Repeat("y", 65<<10))
	_ = mw.Close()
	if rec := h.do(http.MethodPost, h.path("/api/webhooks"), mw.FormDataContentType(), buf.String(), nil); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("oversized text field: status %d", rec.Code)
	}
	if rec := h.do(http.MethodPost, h.path("/api/webhooks"), "multipart/form-data", "junk", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("no boundary: status %d", rec.Code)
	}
}

func TestWebhookPost_FormEncoded(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	rec := h.do(http.MethodPost, h.path("/api/webhooks"), "application/x-www-form-urlencoded", "content=disk+full&username=nas", nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	if _, content, _ := h.lastMessage(t); content != "disk full" {
		t.Errorf("content = %q", content)
	}
}

func TestWebhookPost_SlackRoute(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	rec := h.do(http.MethodPost, h.path("/api/v1/webhooks")+"/slack", "application/json",
		`{"text":"Build <https://ci.example/9|#9> failed","attachments":[{"title":"Logs","text":"exit 1"}]}`, nil)
	if rec.Code != http.StatusOK || rec.Body.String() != "ok" {
		t.Fatalf("status %d body %q", rec.Code, rec.Body.String())
	}
	if _, content, _ := h.lastMessage(t); content != "Build [#9](https://ci.example/9) failed\n\n**Logs**\nexit 1" {
		t.Errorf("content = %q", content)
	}
}

func TestWebhookPost_GitHubRoute(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	gh := func(event, body, path string) *httptest.ResponseRecorder {
		return h.do(http.MethodPost, path, "application/json", body, map[string]string{"X-GitHub-Event": event})
	}
	push := `{"ref":"refs/heads/main","repository":{"full_name":"acme/app"},"commits":[{"id":"abcdef12345","message":"Ship it @everyone"}]}`
	if rec := gh("push", push, h.path("/api/webhooks")+"/github"); rec.Code != http.StatusNoContent {
		t.Fatalf("push: status %d body %s", rec.Code, rec.Body.String())
	}
	_, content, _ := h.lastMessage(t)
	if !strings.Contains(content, "[acme/app:main] 1 new commit") {
		t.Errorf("push content = %q", content)
	}
	var everyone int64
	_ = h.database.QueryRowContext(context.Background(), `SELECT mentions_everyone FROM messages ORDER BY id DESC LIMIT 1`).Scan(&everyone)
	if everyone != 0 {
		t.Error("a GitHub commit message pinged everyone")
	}

	before := h.messageCount(t)
	if rec := gh("check_run", `{}`, h.path("/api/webhooks")+"/github"); rec.Code != http.StatusNoContent || h.messageCount(t) != before {
		t.Errorf("unshown event: status %d, %d messages (want %d)", rec.Code, h.messageCount(t), before)
	}
	if rec := gh("check_run", `{}`, fmt.Sprintf("/api/webhooks/%d/wrong/github", h.id)); rec.Code != http.StatusNotFound {
		t.Errorf("unshown event with a wrong token: status %d, want 404", rec.Code)
	}
	if rec := gh("push", push, fmt.Sprintf("/api/webhooks/%d/wrong/github", h.id)); rec.Code != http.StatusNotFound {
		t.Errorf("wrong token: status %d, want 404", rec.Code)
	}
	if rec := gh("", push, h.path("/api/webhooks")+"/github"); rec.Code != http.StatusBadRequest {
		t.Errorf("no event header: status %d, want 400", rec.Code)
	}
	form := h.do(http.MethodPost, h.path("/api/webhooks")+"/github", "application/x-www-form-urlencoded",
		"payload=%7B%22zen%22%3A%22Be+kind.%22%7D", map[string]string{"X-GitHub-Event": "ping"})
	if _, content, _ := h.lastMessage(t); form.Code != http.StatusNoContent || !strings.Contains(content, "Be kind.") {
		t.Errorf("form-encoded ping: status %d content %q", form.Code, content)
	}
}

func TestWebhookGet_ShowsTheWebhook(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	rec := h.do(http.MethodGet, h.path("/api/v1/webhooks"), "", "", nil)
	var got struct {
		ID        int64  `json:"id"`
		Type      int    `json:"type"`
		Name      string `json:"name"`
		ChannelID int64  `json:"channel_id"`
		Token     string `json:"token"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	if got.ID != h.id || got.Type != 1 || got.Name != "Monitor" || got.ChannelID != 500 || got.Token != h.token {
		t.Errorf("webhook = %+v", got)
	}
	if rec := h.do(http.MethodGet, fmt.Sprintf("/api/webhooks/%d/wrong", h.id), "", "", nil); rec.Code != http.StatusNotFound {
		t.Errorf("wrong token: status %d", rec.Code)
	}
}

type discordMessage struct {
	ID              int64   `json:"id"`
	ChannelID       int64   `json:"channel_id"`
	WebhookID       int64   `json:"webhook_id"`
	Content         string  `json:"content"`
	EditedTimestamp *string `json:"edited_timestamp"`
	Author          struct {
		ID       int64  `json:"id"`
		Username string `json:"username"`
		Bot      bool   `json:"bot"`
	} `json:"author"`
	Embeds      []any `json:"embeds"`
	Attachments []any `json:"attachments"`
}

func decodeDiscordMessage(t *testing.T, rec *httptest.ResponseRecorder) discordMessage {
	t.Helper()
	var m discordMessage
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("decode %s: %v", rec.Body.String(), err)
	}
	return m
}

func TestWebhookMessageRoutes_GetEditDelete(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	posted := decodeDiscordMessage(t, h.do(http.MethodPost, h.path("/api/webhooks")+"?wait=true", "application/json", `{"content":"deploy started"}`, nil))
	if posted.Author.ID != h.id || !posted.Author.Bot || posted.Author.Username != "Monitor" || posted.Embeds == nil || posted.Attachments == nil {
		t.Fatalf("wait reply = %+v; want Discord's message fields", posted)
	}
	msgPath := fmt.Sprintf("%s/messages/%d", h.path("/api/v1/webhooks"), posted.ID)

	got := decodeDiscordMessage(t, h.do(http.MethodGet, msgPath, "", "", nil))
	if got.ID != posted.ID || got.Content != "deploy started" || got.EditedTimestamp != nil {
		t.Errorf("GET = %+v", got)
	}

	edited := decodeDiscordMessage(t, h.do(http.MethodPatch, msgPath, "application/json",
		`{"content":"deploy done","embeds":[{"title":"Build 42"}]}`, nil))
	if edited.Content != "deploy done\n\n**Build 42**" || edited.EditedTimestamp == nil {
		t.Errorf("PATCH = %+v", edited)
	}
	if _, content, _ := h.lastMessage(t); content != edited.Content {
		t.Errorf("stored content = %q", content)
	}
	if rec := h.do(http.MethodPatch, msgPath, "application/json", `{"content":"  "}`, nil); rec.Code != http.StatusBadRequest {
		t.Errorf("empty edit: status %d", rec.Code)
	}

	if rec := h.do(http.MethodDelete, msgPath, "", "", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE: status %d body %s", rec.Code, rec.Body.String())
	}
	if _, _, deleted := h.lastMessage(t); !deleted {
		t.Error("the message was not deleted")
	}
	for _, method := range []string{http.MethodGet, http.MethodPatch, http.MethodDelete} {
		if rec := h.do(method, msgPath, "application/json", `{"content":"x"}`, nil); rec.Code != http.StatusNotFound {
			t.Errorf("%s after delete: status %d, want 404", method, rec.Code)
		}
	}
}

func TestWebhookMessageRoutes_RefuseStrangers(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	posted := decodeDiscordMessage(t, h.do(http.MethodPost, h.path("/api/webhooks")+"?wait=true", "application/json", `{"content":"x"}`, nil))
	for name, path := range map[string]string{
		"wrong token":     fmt.Sprintf("/api/webhooks/%d/wrong/messages/%d", h.id, posted.ID),
		"unknown message": fmt.Sprintf("%s/messages/%d", h.path("/api/webhooks"), posted.ID+99),
		"bad message id":  h.path("/api/webhooks") + "/messages/abc",
		"bad webhook id":  fmt.Sprintf("/api/webhooks/abc/%s/messages/%d", h.token, posted.ID),
	} {
		for _, method := range []string{http.MethodGet, http.MethodPatch, http.MethodDelete} {
			if rec := h.do(method, path, "application/json", `{"content":"y"}`, nil); rec.Code != http.StatusNotFound {
				t.Errorf("%s %s: status %d, want 404", name, method, rec.Code)
			}
		}
	}
	if _, content, deleted := h.lastMessage(t); content != "x" || deleted {
		t.Errorf("message changed: %q deleted=%v", content, deleted)
	}
}

func TestWebhookPost_RateLimitCarriesRetryAfter(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	var rec *httptest.ResponseRecorder
	for range 31 {
		rec = h.post(h.path("/api/webhooks"), "text/plain", "tick")
	}
	var got struct {
		RetryAfter float64 `json:"retry_after"`
		Global     *bool   `json:"global"`
	}
	if rec.Code != http.StatusTooManyRequests || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.RetryAfter <= 0 || got.Global == nil || *got.Global {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Error("no Retry-After header")
	}
}

// deleteOnRead deletes the webhook the first time the handler reads the body, as an admin would while a slow
// multipart post is still arriving.
type deleteOnRead struct {
	body *strings.Reader
	once func()
}

func (d *deleteOnRead) Read(p []byte) (int, error) {
	if d.once != nil {
		d.once()
		d.once = nil
	}
	return d.body.Read(p)
}

func TestWebhookPost_DeletedWhileTheBodyIsReadPostsNothing(t *testing.T) {
	t.Parallel()
	h := newWebhookHarness(t)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("payload_json", `{"content":"late"}`)
	_ = mw.Close()
	before := h.messageCount(t)
	req := httptest.NewRequest(http.MethodPost, h.path("/api/webhooks"), &deleteOnRead{
		body: strings.NewReader(buf.String()),
		once: func() {
			if err := h.svc.Webhooks.Delete(context.Background(), 1, h.id); err != nil {
				t.Errorf("Delete: %v", err)
			}
		},
	})
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	h.router.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound || h.messageCount(t) != before {
		t.Errorf("status %d, %d messages (want 404 and %d)", rec.Code, h.messageCount(t), before)
	}
}
