package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

// batchFakeRoot is a router whose allowed paths are served by handlers the test chooses, under the same
// request-id, logger, deadline and compression wrappers the production router puts around real routes.
func batchFakeRoot(routes map[string]http.HandlerFunc) http.Handler {
	r := chi.NewRouter()
	r.Use(boundRequestID)
	r.Use(requestLogger(nil, nil))
	r.Use(requestDeadlineMiddleware())
	for p, h := range routes {
		r.With(compressJSON).Get(p, h)
	}
	return r
}

func runBatch(t *testing.T, root http.Handler, ctx context.Context, body string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/batch", strings.NewReader(body)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	req.RemoteAddr = "203.0.113.9:4444"
	rr := httptest.NewRecorder()
	handleBatch(root).ServeHTTP(rr, req)
	return rr
}

type internalEntry struct {
	ID         string          `json:"id"`
	Status     int             `json:"status"`
	RetryAfter *int            `json:"retry_after"`
	Body       json.RawMessage `json:"body"`
}

func internalEntries(t *testing.T, rr *httptest.ResponseRecorder) []internalEntry {
	t.Helper()
	if rr.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
	}
	var out struct {
		Responses []internalEntry `json:"responses"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %q: %v", rr.Body.String(), err)
	}
	return out.Responses
}

func writeJSONString(w http.ResponseWriter, status int, s string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, s)
}

func TestBatchInternal_SubResponseShapes(t *testing.T) {
	t.Parallel()
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, _ *http.Request) { writeJSONString(w, 200, `{"ok":true}`+"\n") },
		"/api/v1/blocks":  func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) },
		"/api/v1/dms": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Retry-After", "30")
			writeJSONString(w, 429, `{"error":"RATE_LIMITED","message":"slow"}`)
		},
		"/api/v1/emoji": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, "<html>captcha</html>")
		},
		"/api/v1/stickers": func(w http.ResponseWriter, _ *http.Request) { writeJSONString(w, 200, `{not json`) },
	})
	rr := runBatch(t, root, context.Background(),
		`{"requests":[{"id":"a","path":"/auth/me"},{"id":"b","path":"/blocks"},{"id":"c","path":"/dms"},{"id":"d","path":"/emoji"},{"id":"e","path":"/stickers"}]}`, nil)
	got := internalEntries(t, rr)
	if len(got) != 5 {
		t.Fatalf("%d entries", len(got))
	}
	if got[0].Status != 200 || string(got[0].Body) != `{"ok":true}` {
		t.Errorf("a: %d %s", got[0].Status, got[0].Body)
	}
	if got[1].Status != 204 || string(got[1].Body) != "null" {
		t.Errorf("b: %d %s, want 204 null", got[1].Status, got[1].Body)
	}
	if got[2].Status != 429 || got[2].RetryAfter == nil || *got[2].RetryAfter != 30 {
		t.Errorf("c: %d retry %v", got[2].Status, got[2].RetryAfter)
	}
	for _, i := range []int{3, 4} {
		if got[i].Status != 502 || !strings.Contains(string(got[i].Body), "BAD_GATEWAY") {
			t.Errorf("%s: %d %s, want 502 BAD_GATEWAY", got[i].ID, got[i].Status, got[i].Body)
		}
	}
	if got[0].RetryAfter != nil {
		t.Error("retry_after set without a Retry-After header")
	}
}

func TestBatchInternal_SizeCaps(t *testing.T) {
	t.Parallel()
	big := func(n int) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(200)
			// Written in chunks: the recorder must stop buffering at the cap.
			chunk := strings.Repeat("a", 64<<10)
			_, _ = io.WriteString(w, `{"x":"`)
			for written := 0; written < n; written += len(chunk) {
				_, _ = io.WriteString(w, chunk)
			}
			_, _ = io.WriteString(w, `"}`)
		}
	}
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": big(2 << 20),
		"/api/v1/blocks":  big(900 << 10),
		"/api/v1/dms":     func(w http.ResponseWriter, _ *http.Request) { writeJSONString(w, 200, `{"s":"small"}`) },
		"/api/v1/emoji":   big(900 << 10),
	})
	body := `{"requests":[{"id":"huge","path":"/auth/me"},{"id":"b1","path":"/blocks"},{"id":"b2","path":"/blocks"},{"id":"b3","path":"/blocks"},{"id":"b4","path":"/blocks"},{"id":"small","path":"/dms"},{"id":"b5","path":"/blocks"}]}`
	got := internalEntries(t, runBatch(t, root, context.Background(), body, nil))
	if got[0].Status != 413 || !strings.Contains(string(got[0].Body), "PAYLOAD_TOO_LARGE") || !strings.Contains(string(got[0].Body), "fetch this one on its own") {
		t.Errorf("huge: %d %s, want 413", got[0].Status, got[0].Body)
	}
	total, over := 0, 0
	for _, e := range got[1:] {
		switch {
		case e.ID == "small":
			if e.Status != 200 && over == 0 {
				t.Errorf("small answered %d before the total cap", e.Status)
			}
		case e.Status == 200:
			total += len(e.Body)
		case e.Status == 413:
			over++
		default:
			t.Errorf("%s: status %d", e.ID, e.Status)
		}
	}
	if over == 0 {
		t.Error("no entry was cut by the 4 MiB total cap")
	}
	if total > batchTotalBodyCap {
		t.Errorf("total body %d exceeds the cap", total)
	}
}

func TestBatchInternal_OuterCancelAnswersTheRestWith503(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	var ran atomic.Int32
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, _ *http.Request) {
			ran.Add(1)
			cancel()
			writeJSONString(w, 200, `{}`)
		},
		"/api/v1/blocks": func(w http.ResponseWriter, _ *http.Request) { ran.Add(1); writeJSONString(w, 200, `{}`) },
	})
	got := internalEntries(t, runBatch(t, root, ctx, `{"requests":[{"id":"a","path":"/auth/me"},{"id":"b","path":"/blocks"},{"id":"c","path":"/blocks"}]}`, nil))
	if ran.Load() != 1 {
		t.Errorf("%d handlers ran, want only the first", ran.Load())
	}
	if got[0].Status != 200 {
		t.Errorf("a: %d", got[0].Status)
	}
	for _, e := range got[1:] {
		if e.Status != 503 || !strings.Contains(string(e.Body), "SERVICE_UNAVAILABLE") {
			t.Errorf("%s: %d %s, want 503 SERVICE_UNAVAILABLE", e.ID, e.Status, e.Body)
		}
	}
}

// The sub-request carries the outer deadline and cancellation, but none of the outer context's values,
// and only the allowed headers.
func TestBatchInternal_SubRequestContextAndHeaders(t *testing.T) {
	t.Parallel()
	type seen struct {
		hdr       http.Header
		remote    string
		userVal   any
		batchSub  bool
		hasDL     bool
		method    string
		rawURI    string
		routeSame bool
	}
	var got seen
	var outerRoute *chi.Context
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, r *http.Request) {
			got = seen{hdr: r.Header.Clone(), remote: r.RemoteAddr, userVal: r.Context().Value(UserKey),
				batchSub: isBatchSub(r.Context()), method: r.Method, rawURI: r.RequestURI}
			_, got.hasDL = r.Context().Deadline()
			got.routeSame = chi.RouteContext(r.Context()) == outerRoute
			writeJSONString(w, 200, `{}`)
		},
	})
	outerCtx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	outerRoute = chi.NewRouteContext()
	outerCtx = context.WithValue(outerCtx, chi.RouteCtxKey, outerRoute)
	outerCtx = context.WithValue(outerCtx, UserKey, "outer-user")
	hdr := map[string]string{
		"Authorization": "Bearer abc", "User-Agent": "ua/1", "Accept-Language": "fr", "X-Forwarded-For": "198.51.100.7",
		"X-Real-Ip": "198.51.100.7", "Cookie": "s=1", "Origin": "https://evil.example", "Accept-Encoding": "gzip", "X-Other": "v",
	}
	rr := runBatch(t, root, outerCtx, `{"requests":[{"id":"a","path":"/auth/me?x=1"}]}`, hdr)
	if e := internalEntries(t, rr); e[0].Status != 200 {
		t.Fatalf("entry %d %s", e[0].Status, e[0].Body)
	}
	for _, k := range []string{"Authorization", "User-Agent", "Accept-Language", "X-Forwarded-For", "X-Real-Ip"} {
		if got.hdr.Get(k) != hdr[k] {
			t.Errorf("header %s = %q, want %q", k, got.hdr.Get(k), hdr[k])
		}
	}
	for _, k := range []string{"Cookie", "Origin", "Accept-Encoding", "Content-Type", "X-Other"} {
		if v := got.hdr.Get(k); v != "" {
			t.Errorf("header %s = %q leaked into the sub-request", k, v)
		}
	}
	if got.remote != "203.0.113.9:4444" {
		t.Errorf("RemoteAddr %q", got.remote)
	}
	if got.userVal != nil || got.routeSame {
		t.Errorf("outer context leaked: user %v, same route context %v", got.userVal, got.routeSame)
	}
	if !got.batchSub || !got.hasDL || got.method != http.MethodGet || got.rawURI != "/api/v1/auth/me?x=1" {
		t.Errorf("sub-request %+v", got)
	}
}

// A nested batch is refused even when the allow-list were to let it through.
func TestBatchInternal_NestedBatchRefused(t *testing.T) {
	t.Parallel()
	ctx := context.WithValue(context.Background(), batchSubKey{}, struct{}{})
	rr := runBatch(t, batchFakeRoot(nil), ctx, `{"requests":[{"id":"a","path":"/auth/me"}]}`, nil)
	if rr.Code != http.StatusBadRequest {
		t.Errorf("nested batch status %d, want 400", rr.Code)
	}
	if batchPathAllowed("/api/v1/batch") {
		t.Error("/batch is on the allow-list")
	}
}

// Routes behind the deadline, compression, transfer-deadline and logging wrappers work through the
// recorder: it supports Flush and answers http.ResponseController without panicking.
func TestBatchInternal_RouterWrappersWorkThroughTheRecorder(t *testing.T) {
	// Not parallel: it shortens the package-level request deadline.
	pad := strings.Repeat("x", 4096)
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, r *http.Request) {
			d := newTransferDeadline(w, r, 100)
			defer d.release()
			d.touch()
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(time.Second))
			writeJSONString(w, 200, `{"pad":"`+pad+`"}`)
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		},
		"/api/v1/blocks": func(w http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
			writeJSONString(w, 500, `{"error":"INTERNAL"}`)
		},
	})
	prev := restRequestDeadline
	restRequestDeadline = 50 * time.Millisecond
	defer func() { restRequestDeadline = prev }()
	got := internalEntries(t, runBatch(t, root, context.Background(),
		`{"requests":[{"id":"a","path":"/auth/me"},{"id":"b","path":"/blocks"}]}`, map[string]string{"Accept-Encoding": "gzip"}))
	if got[0].Status != 200 || !strings.Contains(string(got[0].Body), pad) {
		t.Errorf("a: %d (compression must not apply without Accept-Encoding)", got[0].Status)
	}
	if got[1].Status != 503 || got[1].RetryAfter == nil || *got[1].RetryAfter != 2 {
		t.Errorf("b: %d retry %v, want the deadline's 503 with Retry-After 2", got[1].Status, got[1].RetryAfter)
	}
}
