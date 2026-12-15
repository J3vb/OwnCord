package redact

import "testing"

func TestWebhookToken(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"/api/webhooks/12/secret":                  "/api/webhooks/12/***",
		"/api/v1/webhooks/12/secret":               "/api/v1/webhooks/12/***",
		"https://h/api/v1/webhooks/12/secret?wait": "https://h/api/v1/webhooks/12/***?wait",
		"/api/v1/channels/3":                       "/api/v1/channels/3",
		"/api/webhooks/12/secret/github":           "/api/webhooks/12/***/github",
		"/api/v1/webhooks/12/secret/messages/5":    "/api/v1/webhooks/12/***/messages/5",
		"/api/%77ebhooks/7/secret":                 "/api/%77ebhooks/7/***",
		"/%61pi/webhooks/7/secret":                 "/%61pi/webhooks/7/***",
		"/api/%76%31/webhooks/7/secret":            "/api/%76%31/webhooks/7/***",
		"/api/v%31/webhooks/7/secret":              "/api/v%31/webhooks/7/***",
		"/api%2Fwebhooks%2f7%2Fsecret":             "/api%2Fwebhooks%2f7%2F***",
		"/api/%77ebhooks/7/secret/extra?x=1":       "/api/%77ebhooks/7/***?x=1",
		"matched REQUEST_URI /api/%77ebhooks/7/s":  "matched REQUEST_URI /api/%77ebhooks/7/***",
		"/api/webhooks/%37/se%63ret":               "/api/webhooks/%37/***",
		"/api/%zzwebhooks/7/secret":                "/api/%zzwebhooks/7/secret",
		"/api/%77ebhooks/7":                        "/api/%77ebhooks/7",
		"/API/webhooks/7/secret":                   "/API/webhooks/7/secret",
		"/api/%63hannels/7/secret":                 "/api/%63hannels/7/secret",
		"/api/webhooks/7%2Fsecret/x":               "/api/webhooks/7%2F***",
		"/api%2Fwebhooks%2f7%2Fsecret%2Fextra":     "/api%2Fwebhooks%2f7%2F***",
		"/api/%77ebhooks/7%2Fsecret%2Fx":           "/api/%77ebhooks/7%2F***",
	}
	for in, want := range cases {
		if got := WebhookToken(in); got != want {
			t.Errorf("WebhookToken(%q) = %q, want %q", in, got, want)
		}
	}
}
