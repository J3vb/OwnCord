package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/api"

	"github.com/go-chi/chi/v5"
)

// WP 4.1c: the deadline on non-streaming REST routes (api/request_deadline.go).

func deadlineMW(d time.Duration) func(http.Handler) http.Handler {
	return api.RequestDeadlineUnless(func() time.Duration { return d }, api.RequestDeadlineExemptForTest)
}

// A handler that waits on a stalled writer fails with a 500 once its request
// context expires; the client must see a retryable 503 and none of the
// handler's body.
func TestRequestDeadline_WriterStallReturns503(t *testing.T) {
	t.Parallel()
	h := deadlineMW(50 * time.Millisecond)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done() // the held writer: nothing returns before the deadline
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Set("Content-Length", "17")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte("database is busy"))
	}))
	rec := httptest.NewRecorder()
	start := time.Now()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/channels/", nil))

	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("handler ran %v; the deadline did not bound it", elapsed)
	}
	requireStatus(t, rec, http.StatusServiceUnavailable)
	if got := rec.Header().Get("Retry-After"); got != "2" {
		t.Fatalf("Retry-After = %q, want 2", got)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", ct)
	}
	if cl := rec.Header().Get("Content-Length"); cl != "" {
		t.Fatalf("handler's Content-Length %q leaked into the rewritten response", cl)
	}
	var body struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Error != "SERVICE_UNAVAILABLE" || body.Message == "" {
		t.Fatalf("body = %q (%v), want {\"error\":\"SERVICE_UNAVAILABLE\"}", rec.Body.String(), err)
	}
	if strings.Contains(rec.Body.String(), "database is busy") {
		t.Fatalf("handler body leaked: %q", rec.Body.String())
	}
}

// A success, a 4xx, or a 5xx written BEFORE the deadline is the handler's own
// answer and is delivered as written.
func TestRequestDeadline_SuccessAfterDeadlineNotRewritten(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		code  int
		after bool // write after the deadline expired
	}{
		{"200 after deadline", http.StatusOK, true},
		{"201 after deadline", http.StatusCreated, true},
		{"404 after deadline", http.StatusNotFound, true},
		{"500 before deadline", http.StatusInternalServerError, false},
		{"502 after deadline", http.StatusBadGateway, true},
		{"507 after deadline", http.StatusInsufficientStorage, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := deadlineMW(40 * time.Millisecond)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.after {
					<-r.Context().Done()
				}
				w.Header().Set("X-Handler", "yes")
				w.WriteHeader(tc.code)
				_, _ = w.Write([]byte("handler body"))
			}))
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/channels/", nil))
			if rec.Code != tc.code {
				t.Fatalf("status = %d, want %d passed through", rec.Code, tc.code)
			}
			if rec.Body.String() != "handler body" || rec.Header().Get("X-Handler") != "yes" || rec.Header().Get("Retry-After") != "" {
				t.Fatalf("response altered: body=%q header=%v", rec.Body.String(), rec.Header())
			}
		})
	}

	// An implicit 200 (Write without WriteHeader) after the deadline also passes.
	h := deadlineMW(40 * time.Millisecond)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
		_, _ = w.Write([]byte("ok"))
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/info", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "ok" {
		t.Fatalf("implicit 200 = %d %q, want 200 ok", rec.Code, rec.Body.String())
	}
}

// A 5xx after a client hang-up (context cancelled, not expired) is not the
// deadline's failure and is not rewritten.
func TestRequestDeadline_ClientCancelNotRewritten(t *testing.T) {
	t.Parallel()
	h := deadlineMW(time.Minute)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
		w.WriteHeader(http.StatusInternalServerError)
	}))
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodGet, "/api/v1/info", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	go func() { time.Sleep(20 * time.Millisecond); cancel() }()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want the handler's 500", rec.Code)
	}
}

// The wrapper must stay transparent to http.ResponseController: flushing and
// the write-deadline controls reach the real connection.
func TestRequestDeadline_ResponseControllerReachesConnection(t *testing.T) {
	t.Parallel()
	errs := make(chan error, 3)
	srv := httptest.NewServer(deadlineMW(time.Minute)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		rc := http.NewResponseController(w)
		errs <- rc.SetWriteDeadline(time.Time{})
		_, _ = w.Write([]byte("a"))
		errs <- rc.Flush()
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
			errs <- nil
		} else {
			errs <- http.ErrNotSupported
		}
	})))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/api/v1/info")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	_ = resp.Body.Close()
	for i := range 3 {
		if e := <-errs; e != nil {
			t.Fatalf("controller call %d through the wrapper: %v", i, e)
		}
	}
}

// TestRequestDeadline_EveryRouteClassified walks the built router with every
// optional family mounted: every route has a row in route_facts_*.go, the
// exempt table the middleware reads (derived from those rows) skips exactly
// the rows that declare DeadlineExempt, and every exempt row carries a
// reason. A new route fails here until it has a row.
func TestRequestDeadline_EveryRouteClassified(t *testing.T) {
	t.Parallel()
	routes, ok := maxRouter(t).(chi.Routes)
	if !ok {
		t.Fatal("router is not a chi.Routes")
	}
	facts := routeFactsByKey()
	seen := map[string]bool{}
	walk := func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		key := postureKey(method, pattern)
		if seen[key] {
			return nil
		}
		seen[key] = true
		f, declared := facts[key]
		if !declared {
			t.Errorf("%s has no row: declare it in api/route_facts_*.go (deadline bound, or exempt with a reason)", key)
			return nil
		}
		isExempt := f.Deadline == api.DeadlineExempt
		if isExempt && strings.TrimSpace(f.DeadlineReason) == "" {
			t.Errorf("%s is exempt without a reason", key)
		}
		m := method
		if strings.HasPrefix(key, "* ") {
			m = http.MethodGet
		}
		if got := api.RequestDeadlineExemptForTest(m, concretePath(pattern)); got != isExempt {
			t.Errorf("%s: the exempt table says %v, its row says %v", key, got, isExempt)
		}
		return nil
	}
	if err := chi.Walk(routes, walk); err != nil {
		t.Fatalf("chi.Walk: %v", err)
	}
	if len(seen) < 100 {
		t.Fatalf("walked only %d routes; expected the full production router", len(seen))
	}
}

// The exempt routes must carry no deadline (a WebSocket killed at 15 s, an
// upload cut mid-body); a bound route must carry one.
func TestRequestDeadline_ExemptRoutesHaveNoDeadline(t *testing.T) {
	t.Parallel()
	var gotDeadline bool
	h := deadlineMW(time.Minute)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, gotDeadline = r.Context().Deadline()
	}))
	cases := []struct {
		method, path string
		want         bool // deadline expected
	}{
		{http.MethodGet, "/api/v1/ws", false},
		{http.MethodPost, "/api/v1/uploads", false},
		{http.MethodPost, "/api/v1/users/me/avatar", false},
		{http.MethodPost, "/api/v1/dms/12/icon", false},
		{http.MethodGet, "/api/v1/files/7", false},
		{http.MethodGet, "/api/v1/files/7/thumb", false},
		{http.MethodGet, "/livekit/rtc", false},
		{http.MethodGet, "/admin/api/logs/stream", false},
		{http.MethodDelete, "/api/v1/auth/account", false},
		{http.MethodPost, "/api/v1/emoji/", false},
		{http.MethodPost, "/api/v1/stickers/", false},
		{http.MethodPost, "/api/v1/admin/plugins/p1/enable", false},
		{http.MethodPost, "/api/v1/admin/plugins/p1/disable", false},
		{http.MethodDelete, "/api/v1/uploads/9", true},
		{http.MethodGet, "/api/v1/channels/", true},
		{http.MethodPost, "/api/v1/auth/login", true},
		{http.MethodGet, "/api/v1/server-info", true},
		{http.MethodGet, "/api/v1/health", true},
		{http.MethodGet, "/admin/api/users", true},
		{http.MethodDelete, "/admin/api/channels/3", true},
		{http.MethodGet, "/", true},
		{http.MethodGet, "/assets/index-abc.js", true},
	}
	for _, tc := range cases {
		gotDeadline = false
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(tc.method, tc.path, bytes.NewReader(nil)))
		if gotDeadline != tc.want {
			t.Errorf("%s %s: deadline present = %v, want %v", tc.method, tc.path, gotDeadline, tc.want)
		}
	}
}
