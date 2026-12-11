package service

import "testing"

// FuzzGitHubWebhookInput hunts for a GitHub event body that makes the converter panic.
func FuzzGitHubWebhookInput(f *testing.F) {
	for _, seed := range []string{
		`{}`, `[`, `{"zen":"z"}`, `{"ref":"refs/heads/main","commits":[{"id":"abc","message":"m\nbody"}]}`,
		`{"action":"opened","pull_request":{"number":1,"title":"t","body":"ééé"}}`,
		`{"action":"created","issue":{"number":1,"pull_request":null},"comment":{"body":"b"}}`,
		`{"action":"submitted","pull_request":{"number":1},"review":{"state":"approved"}}`,
		`{"ref_type":"tag","ref":"v1"}`, `{"forkee":{"full_name":"a/b"}}`,
	} {
		for _, event := range []string{"ping", "push", "pull_request", "issues", "issue_comment", "pull_request_review", "create", "fork", "watch", "release"} {
			f.Add(event, seed)
		}
	}
	f.Fuzz(func(t *testing.T, event, body string) {
		in, ok, err := GitHubWebhookInput(event, []byte(body))
		if err == nil && ok {
			_ = webhookText(in.Content, in.Embeds)
		}
	})
}
