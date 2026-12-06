package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

const webhookLogTestToken = "tok-0123456789abcdefSECRET"

// A webhook post's access log line, and every other line that names the request path, must not carry the
// token that is the route's credential.
func TestRequestLogger_WebhookTokenNotLogged(t *testing.T) {
	for _, prefix := range []string{"/api/webhooks", "/api/v1/webhooks"} {
		for _, status := range []int{http.StatusNoContent, http.StatusNotFound, http.StatusTooManyRequests} {
			var logs bytes.Buffer
			captureDebugLogs(t, &logs)
			r := chi.NewRouter()
			r.Use(requestLogger(nil, nil))
			r.Post(prefix+"/{id}/{token}", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) })

			req := httptest.NewRequest(http.MethodPost, prefix+"/42/"+webhookLogTestToken+"?wait=true", nil)
			r.ServeHTTP(httptest.NewRecorder(), req)

			out := logs.String()
			if !strings.Contains(out, "http request") {
				t.Fatalf("%s %d: no access log line: %q", prefix, status, out)
			}
			if strings.Contains(out, webhookLogTestToken) {
				t.Fatalf("%s %d: access log carries the webhook token: %q", prefix, status, out)
			}
			if !strings.Contains(out, prefix+"/42/***") {
				t.Fatalf("%s %d: access log lacks the redacted path: %q", prefix, status, out)
			}
		}
	}
}

func TestRedactWebhookToken(t *testing.T) {
	cases := map[string]string{
		"/api/webhooks/7/abc":                   "/api/webhooks/7/***",
		"/api/v1/webhooks/7/abc":                "/api/v1/webhooks/7/***",
		"/api/v1/webhooks/7/abc/extra":          "/api/v1/webhooks/7/***/extra",
		"matched REQUEST_URI /api/webhooks/7/x": "matched REQUEST_URI /api/webhooks/7/***",
		"/api/v1/channels/7/abc":                "/api/v1/channels/7/abc",
		"/api/webhooks/7":                       "/api/webhooks/7",
	}
	for in, want := range cases {
		if got := redactWebhookToken(in); got != want {
			t.Errorf("redactWebhookToken(%q) = %q, want %q", in, got, want)
		}
	}
	if got := logURIPath("/api/webhooks/7/" + webhookLogTestToken + "?x=1"); strings.Contains(got, webhookLogTestToken) {
		t.Errorf("logURIPath keeps the token: %q", got)
	}
	for _, in := range []string{
		"/api/%77ebhooks/7/" + webhookLogTestToken + "?x=1",
		"/%61pi/v1/webhooks/7/" + webhookLogTestToken,
		"/api/webhooks%2F7%2F" + webhookLogTestToken,
	} {
		if got := logURIPath(in); strings.Contains(got, webhookLogTestToken) || !strings.Contains(got, "***") {
			t.Errorf("logURIPath(%q) = %q", in, got)
		}
		if got := logPath(in); strings.Contains(got, webhookLogTestToken) {
			t.Errorf("logPath(%q) keeps the token: %q", in, got)
		}
		if got := scrubLogQuery("uri " + in); strings.Contains(got, webhookLogTestToken) {
			t.Errorf("scrubLogQuery(%q) keeps the token: %q", in, got)
		}
	}
	if got := scrubLogQuery("uri /api/v1/webhooks/7/" + webhookLogTestToken); strings.Contains(got, webhookLogTestToken) {
		t.Errorf("scrubLogQuery keeps the token: %q", got)
	}
}
