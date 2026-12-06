package redact

import "testing"

func TestWebhookToken(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"/api/webhooks/12/secret":                  "/api/webhooks/12/***",
		"/api/v1/webhooks/12/secret":               "/api/v1/webhooks/12/***",
		"https://h/api/v1/webhooks/12/secret?wait": "https://h/api/v1/webhooks/12/***?wait",
		"/api/v1/channels/3":                       "/api/v1/channels/3",
	}
	for in, want := range cases {
		if got := WebhookToken(in); got != want {
			t.Errorf("WebhookToken(%q) = %q, want %q", in, got, want)
		}
	}
}
