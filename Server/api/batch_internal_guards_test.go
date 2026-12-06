package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5/middleware"
)

func serveBatchWith(h http.Handler, ctx context.Context, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/batch", strings.NewReader(body)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = "203.0.113.9:4444"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

// When the outer deadline passes while an entry runs, the entry fails as a deadline, not as a cancellation:
// the same 503 with Retry-After a direct call gets.
func TestBatchInternal_OuterDeadlineMidEntryIsTheDeadline503(t *testing.T) {
	t.Parallel()
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
			writeJSONString(w, http.StatusInternalServerError, `{"error":"INTERNAL_ERROR"}`)
		},
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	got := internalEntries(t, runBatch(t, root, ctx, `{"requests":[{"id":"a","path":"/auth/me"}]}`, nil))
	if got[0].Status != http.StatusServiceUnavailable || got[0].RetryAfter == nil || *got[0].RetryAfter != 2 ||
		!strings.Contains(string(got[0].Body), "SERVICE_UNAVAILABLE") {
		t.Fatalf("entry %d retry %v body %s, want the deadline's 503 with Retry-After 2", got[0].Status, got[0].RetryAfter, got[0].Body)
	}
}

func TestBatchInternal_SubRequestsAskForJSON(t *testing.T) {
	t.Parallel()
	var accept string
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, r *http.Request) {
			accept = r.Header.Get("Accept")
			writeJSONString(w, 200, `{}`)
		},
	})
	runBatch(t, root, context.Background(), `{"requests":[{"id":"a","path":"/auth/me"}]}`, map[string]string{"Accept": "text/html"})
	if accept != "application/json" {
		t.Errorf("sub-request Accept = %q, want application/json", accept)
	}
}

// A route this config does not mount answers chi's plain text 404 (or 405); the entry keeps that status
// with the server's standard error body instead of becoming a 502.
func TestBatchInternal_UnmountedRoutePassesItsStatusThrough(t *testing.T) {
	t.Parallel()
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/stickers": func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) },
		"/api/v1/emoji": func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		},
		"/api/v1/blocks": func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "boom", http.StatusInternalServerError)
		},
	})
	got := internalEntries(t, runBatch(t, root, context.Background(),
		`{"requests":[{"id":"a","path":"/stickers"},{"id":"b","path":"/emoji"},{"id":"c","path":"/blocks"}]}`, nil))
	if got[0].Status != 404 || !strings.Contains(string(got[0].Body), `"NOT_FOUND"`) {
		t.Errorf("a: %d %s, want 404 NOT_FOUND", got[0].Status, got[0].Body)
	}
	if got[1].Status != 405 || !strings.Contains(string(got[1].Body), `"error"`) {
		t.Errorf("b: %d %s, want 405 with an error body", got[1].Status, got[1].Body)
	}
	if got[2].Status != 502 {
		t.Errorf("c: %d, want 502 for a non-JSON 500", got[2].Status)
	}
}

// A long outer request id is trimmed so "<id>.b<n>" fits the request-id bound and reaches the sub-request.
func TestBatchInternal_LongOuterRequestIDStillTagsTheSubRequest(t *testing.T) {
	t.Parallel()
	var ids []string
	var mu sync.Mutex
	inner := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			ids = append(ids, middleware.GetReqID(r.Context()))
			mu.Unlock()
			writeJSONString(w, 200, `{}`)
		},
	})
	// The production order: the id bound first, then the generator that adopts a surviving header.
	root := boundRequestID(middleware.RequestID(inner))
	outer := strings.Repeat("a", maxRequestIDLen)
	ctx := context.WithValue(context.Background(), middleware.RequestIDKey, outer)
	runBatch(t, root, ctx, `{"requests":[{"id":"a","path":"/auth/me"},{"id":"b","path":"/auth/me"}]}`, nil)
	if len(ids) != 2 {
		t.Fatalf("%d sub-requests ran", len(ids))
	}
	for i, want := range []string{".b1", ".b2"} {
		id := ids[i]
		if len(id) != maxRequestIDLen || !strings.HasSuffix(id, want) || !strings.HasPrefix(id, "aaaa") {
			t.Errorf("sub id %q (len %d), want %d bytes of the outer id ending %s", id, len(id), maxRequestIDLen, want)
		}
	}
	if got := batchSubRequestID("short", 11); got != "short.b12" {
		t.Errorf("short id = %q", got)
	}
	if got := batchSubRequestID("", 0); got != "" {
		t.Errorf("empty outer id gave %q", got)
	}
}

// A user holds at most two batches at once; the third is refused until one returns, and other users are
// unaffected.
func TestBatchInternal_PerUserInFlightCap(t *testing.T) {
	t.Parallel()
	started := make(chan struct{}, 4)
	release := make(chan struct{})
	root := batchFakeRoot(map[string]http.HandlerFunc{
		"/api/v1/auth/me": func(w http.ResponseWriter, _ *http.Request) {
			started <- struct{}{}
			<-release
			writeJSONString(w, 200, `{}`)
		},
	})
	h := handleBatch(root)
	userCtx := func(id int64) context.Context {
		return context.WithValue(context.Background(), UserKey, &db.User{ID: id})
	}
	const body = `{"requests":[{"id":"a","path":"/auth/me"}]}`
	var wg sync.WaitGroup
	results := make([]*httptest.ResponseRecorder, 3)
	for i, uid := range []int64{7, 7, 8} {
		wg.Go(func() {
			results[i] = serveBatchWith(h, userCtx(uid), body)
		})
	}
	for range 3 {
		<-started
	}
	rr := serveBatchWith(h, userCtx(7), body)
	if rr.Code != http.StatusTooManyRequests || rr.Header().Get("Retry-After") != "1" || !strings.Contains(rr.Body.String(), "RATE_LIMITED") {
		t.Errorf("third concurrent batch: %d retry %q body %s, want 429 RATE_LIMITED Retry-After 1",
			rr.Code, rr.Header().Get("Retry-After"), rr.Body.String())
	}
	close(release)
	wg.Wait()
	for i, r := range results {
		if r.Code != http.StatusOK {
			t.Errorf("batch %d: %d %s", i, r.Code, r.Body.String())
		}
	}
	if rr := serveBatchWith(h, userCtx(7), body); rr.Code != http.StatusOK {
		t.Errorf("batch after the others returned: %d, want 200", rr.Code)
	}
}

func TestBatchInflight_EntryRemovedOnRelease(t *testing.T) {
	t.Parallel()
	b := newBatchInflight()
	first, second, third := b.acquire(1), b.acquire(1), b.acquire(1)
	if !first || !second || third {
		t.Fatal("cap of 2 not enforced")
	}
	b.release(1)
	b.release(1)
	if len(b.n) != 0 {
		t.Errorf("map holds %v after every batch returned", b.n)
	}
}

// A refused path leaves one Info line with the path part only.
func TestBatchInternal_RefusedPathIsLoggedWithoutQuery(t *testing.T) {
	// Not parallel: it swaps the default logger.
	root := batchFakeRoot(nil)
	var rr *httptest.ResponseRecorder
	logs := captureSlog(t, func() {
		rr = runBatch(t, root, context.Background(), `{"requests":[{"id":"a","path":"/files/abc?token=hunter2"}]}`, nil)
	})
	if got := internalEntries(t, rr); got[0].Status != 400 {
		t.Fatalf("entry %d", got[0].Status)
	}
	if !strings.Contains(logs, "level=INFO") || !strings.Contains(logs, "/files/abc") || strings.Contains(logs, "hunter2") {
		t.Errorf("log %q, want an Info line with /files/abc and no query", logs)
	}
}

// A refused webhook post path is logged with its token segment masked.
func TestBatchInternal_RefusedWebhookPathIsLoggedRedacted(t *testing.T) {
	// Not parallel: it swaps the default logger.
	root := batchFakeRoot(nil)
	logs := captureSlog(t, func() {
		runBatch(t, root, context.Background(), `{"requests":[{"id":"a","path":"/webhooks/12/s3cr3t-token"}]}`, nil)
	})
	if !strings.Contains(logs, "/api/v1/webhooks/12/***") || strings.Contains(logs, "s3cr3t-token") {
		t.Errorf("log %q, want the webhook path with the token masked", logs)
	}
}

// A webhook that kept moving while its post was written is a retryable 503, not the 404 that makes a sender
// drop the webhook.
func TestWriteWebhookError_BusyIsRetryable(t *testing.T) {
	t.Parallel()
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/webhooks/1/x", nil)
	writeWebhookError(rr, req, fmt.Errorf("%w: moving", service.ErrWebhookBusy))
	if rr.Code != http.StatusServiceUnavailable || rr.Header().Get("Retry-After") != "1" {
		t.Fatalf("status %d, Retry-After %q; want 503 and 1", rr.Code, rr.Header().Get("Retry-After"))
	}
}
