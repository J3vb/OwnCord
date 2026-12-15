package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/service"
)

// FuzzReadWebhookBody hunts for a body, in any shape a webhook route reads (JSON, plain text, a form or a
// multipart form, as Discord's, Slack's or GitHub's format), that makes the readers panic or answer with
// anything but a read input or a 4xx.
func FuzzReadWebhookBody(f *testing.F) {
	multipart := "--b\r\nContent-Disposition: form-data; name=\"payload_json\"\r\n\r\n{\"content\":\"hi\"}\r\n" +
		"--b\r\nContent-Disposition: form-data; name=\"files[0]\"; filename=\"a.txt\"\r\n\r\nxyz\r\n--b--\r\n"
	for _, seed := range []string{
		"", "{}", `{"content":"hi"}`, `{"text":"slack"}`, `{"content":"x","username":"bot","embeds":[{"title":"t","fields":[{"name":"a","value":"b"}]}]}`,
		`{"embeds":[null]}`, `{"embeds":"no"}`, `{"content":1}`, "[", "plain text", "\x00\xff",
		`{"allowed_mentions":{"parse":[],"users":["1",2]}}`, `{"text":"<https://x.example|x> <!here>","attachments":[{"title":"t","fields":[{"title":"a"}]}]}`,
		`{"action":"opened","issue":{"number":1,"title":"t"},"repository":{"full_name":"a/b"}}`,
		`{"ref":"refs/heads/main","commits":[{"id":"abcdef123","message":"m"}]}`,
		"content=hi&username=bot", "payload=%7B%22zen%22%3A%22z%22%7D", multipart,
	} {
		for _, ct := range []string{"application/json", "text/plain; charset=utf-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=b"} {
			f.Add(seed, ct)
		}
	}
	f.Fuzz(func(t *testing.T, body, contentType string) {
		req := httptest.NewRequest(http.MethodPost, "/api/webhooks/1/t", strings.NewReader(body))
		req.Header.Set("Content-Type", contentType)
		rec := httptest.NewRecorder()
		b, err := readWebhookBody(rec, req, webhookMaxBodySize)
		if err != nil {
			writeWebhookBodyError(rec, err)
			if rec.Code < 400 || rec.Code > 499 {
				t.Fatalf("refused with status %d", rec.Code)
			}
			return
		}
		_, _ = b.discordInput()
		_, _ = b.slackInput()
		for _, event := range []string{"push", "issues", "pull_request", "issue_comment", "release", "ping"} {
			_, _, _ = service.GitHubWebhookInput(event, b.json)
		}
	})
}
