package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// FuzzReadWebhookBody hunts for a body, JSON or plain text, that makes the webhook body reader panic or
// answer with anything but a read input or a 4xx.
func FuzzReadWebhookBody(f *testing.F) {
	for _, seed := range []string{
		"", "{}", `{"content":"hi"}`, `{"text":"slack"}`, `{"content":"x","username":"bot","embeds":[{"title":"t","fields":[{"name":"a","value":"b"}]}]}`,
		`{"embeds":[null]}`, `{"embeds":"no"}`, `{"content":1}`, "[", "plain text", "\x00\xff",
	} {
		f.Add(seed, "application/json")
		f.Add(seed, "text/plain; charset=utf-8")
	}
	f.Fuzz(func(t *testing.T, body, contentType string) {
		req := httptest.NewRequest(http.MethodPost, "/api/webhooks/1/t", strings.NewReader(body))
		req.Header.Set("Content-Type", contentType)
		rec := httptest.NewRecorder()
		if _, ok := readWebhookBody(rec, req); !ok && (rec.Code < 400 || rec.Code > 499) {
			t.Fatalf("refused with status %d", rec.Code)
		}
	})
}
