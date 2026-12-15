package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Chat text a webhook ordinarily carries: a code span, a shell line with && and ;.
const (
	webhookJSONBody = "{\"content\":\"Deploy finished: `make test && ./deploy.sh; echo done` ran clean\"}"
	webhookFormBody = "content=build+ok%3B+run+%60ls%60+%26%26+echo+done"
	webhookTextBody = "Deploy finished: `make test && ./deploy.sh; echo done` ran clean"
)

type wafBodyCase struct {
	name, contentType, body string
}

var webhookBodyCases = []wafBodyCase{
	{"json", "application/json", webhookJSONBody},
	{"form", "application/x-www-form-urlencoded", webhookFormBody},
	{"text", "text/plain", webhookTextBody},
}

func wafPost(path string, c wafBodyCase) *http.Request {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(c.body))
	req.Header.Set("Content-Type", c.contentType)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "deploy-bot/1.0")
	req.RemoteAddr = "127.0.0.1:9999"
	return req
}

// A webhook post is chat text, so neither engine inspects its body: in every CRS mode, on both mounts, the
// body reaches the handler whole and no excerpt of it is logged.
func TestWAFMiddleware_WebhookPostBodyIsNotInspected(t *testing.T) {
	for _, mode := range []string{CRSModeDetect, CRSModeBlock} {
		middleware := NewWAFMiddlewareCRS(2, mode)
		for _, path := range []string{
			"/api/webhooks/7/AbC-123_xyz", "/api/v1/webhooks/7/AbC-123_xyz?wait=true",
			"/api/webhooks/7/AbC-123_xyz/slack", "/api/v1/webhooks/7/AbC-123_xyz/github",
		} {
			for _, c := range webhookBodyCases {
				t.Run(mode+path+"/"+c.name, func(t *testing.T) {
					called := false
					handler := middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						called = true
						got, err := io.ReadAll(r.Body)
						if err != nil || string(got) != c.body {
							t.Errorf("body = %q, %v; want it untouched", got, err)
						}
						w.WriteHeader(http.StatusNoContent)
					}))
					rr := httptest.NewRecorder()
					out := captureSlog(t, func() { handler.ServeHTTP(rr, wafPost(path, c)) })
					if !called || rr.Code != http.StatusNoContent {
						t.Fatalf("status = %d (handler called %v), want 204; body = %s; log:\n%s", rr.Code, called, rr.Body.String(), out)
					}
					if strings.Contains(out, "deploy") || strings.Contains(out, "make test") {
						t.Errorf("the log carries the message text:\n%s", out)
					}
				})
			}
		}
	}
}

// The exclusion is the webhook post's body only: the same bodies to another route are still refused (the CRS
// scores the JSON past the block threshold, inline rule 932100 refuses the form body in any mode), and a
// webhook post's URI is still inspected.
func TestWAFMiddleware_WebhookExclusionIsBodyAndRouteOnly(t *testing.T) {
	refuse := func(t *testing.T, mode string, req *http.Request) {
		t.Helper()
		handler := NewWAFMiddlewareCRS(2, mode)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t.Errorf("%s %s reached the handler in %s mode", req.Method, req.URL, mode)
			w.WriteHeader(http.StatusNoContent)
		}))
		rr := httptest.NewRecorder()
		captureSlog(t, func() { handler.ServeHTTP(rr, req) })
		if rr.Code != http.StatusForbidden {
			t.Errorf("%s %s in %s mode = %d, want 403", req.Method, req.URL, mode, rr.Code)
		}
	}
	refuse(t, CRSModeBlock, wafPost("/api/v1/channels/7/messages", webhookBodyCases[0]))
	refuse(t, CRSModeDetect, wafPost("/api/v1/channels/7/messages", webhookBodyCases[1]))
	// A look-alike path is not the webhook route.
	refuse(t, CRSModeDetect, wafPost("/api/v1/webhooks/7/tok/extra", webhookBodyCases[1]))
	refuse(t, CRSModeDetect, wafPost("/api/v1/webhooks/abc/tok", webhookBodyCases[1]))
	refuse(t, CRSModeDetect, wafPost("/api/v1/webhooks/7/tok/slackx", webhookBodyCases[1]))
	refuse(t, CRSModeDetect, wafPost("/api/v1/webhooks/7/tok/messages/x", webhookBodyCases[1]))
	// GET is not the post route.
	get := wafPost("/api/v1/webhooks/7/tok", webhookBodyCases[1])
	get.Method = http.MethodGet
	refuse(t, CRSModeDetect, get)
	// The URI of a webhook post is still inspected.
	refuse(t, CRSModeBlock, wafPost("/api/webhooks/7/tok?q=<script>alert(1)</script>", webhookBodyCases[0]))
	refuse(t, CRSModeDetect, wafPost("/api/webhooks/7/tok?q=../../etc/passwd", webhookBodyCases[0]))
}

// The edit of a posted message is chat text too: its PATCH body reaches the handler in either mode.
func TestWAFMiddleware_WebhookMessageEditBodyIsNotInspected(t *testing.T) {
	for _, mode := range []string{CRSModeDetect, CRSModeBlock} {
		called := false
		handler := NewWAFMiddlewareCRS(2, mode)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called = true
			w.WriteHeader(http.StatusOK)
		}))
		req := wafPost("/api/v1/webhooks/7/tok/messages/42", webhookBodyCases[1])
		req.Method = http.MethodPatch
		rr := httptest.NewRecorder()
		captureSlog(t, func() { handler.ServeHTTP(rr, req) })
		if !called || rr.Code != http.StatusOK {
			t.Errorf("%s: PATCH status = %d (handler called %v), want 200", mode, rr.Code, called)
		}
	}
}
