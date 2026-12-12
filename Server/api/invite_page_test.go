package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func invitePageRouter() chi.Router {
	r := chi.NewRouter()
	MountInvitePage(r)
	return r
}

func TestInvitePageServesWellFormedCodes(t *testing.T) {
	r := invitePageRouter()
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/invite/0a1b2c3d4e5f6789", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	h := rec.Header()
	if got := h.Get("Content-Type"); !strings.HasPrefix(got, "text/html") {
		t.Errorf("Content-Type = %q", got)
	}
	if csp := h.Get("Content-Security-Policy"); !strings.Contains(csp, "script-src 'self'") || strings.Contains(csp, "unsafe-inline") {
		t.Errorf("CSP = %q", csp)
	}
	if h.Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("Referrer-Policy = %q, want no-referrer: the code is in the URL", h.Get("Referrer-Policy"))
	}
	body := rec.Body.String()
	if !strings.Contains(body, `src="/invite-assets/invite.js"`) || strings.Contains(body, "<script>") {
		t.Error("page must load its script from /invite-assets/ and carry no inline script")
	}
}

func TestInvitePageRefusesMalformedCodes(t *testing.T) {
	r := invitePageRouter()
	for _, path := range []string{"/invite/ab", "/invite/" + strings.Repeat("a", 65), "/invite/a%20bcd", "/invite/abc.def", "/invite/"} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404", path, rec.Code)
		}
	}
}

func TestInvitePageAssets(t *testing.T) {
	r := invitePageRouter()
	for path, ctype := range map[string]string{
		"/invite-assets/invite.js":  "text/javascript",
		"/invite-assets/invite.css": "text/css",
	} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), ctype) {
			t.Errorf("%s: status %d, Content-Type %q", path, rec.Code, rec.Header().Get("Content-Type"))
		}
		if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: missing nosniff", path)
		}
	}
}
