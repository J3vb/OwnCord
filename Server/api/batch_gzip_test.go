package api_test

import (
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
)

// batchGzipEnv is a batch environment with a channel whose history page is well over the 1 KiB a reply
// needs before it is compressed, so every plain reply below is plain by the entry rule, not by its size.
func batchGzipEnv(t *testing.T) (h http.Handler, token, history string) {
	t.Helper()
	h, database, token := batchTestEnv(t)
	chID := mustCreateChannel(t, database, "general", "text")
	u, err := database.GetUserByUsername(context.Background(), "batchuser")
	if err != nil {
		t.Fatal(err)
	}
	for i := range 12 {
		mustCreateMessage(t, database, chID, u.ID, fmt.Sprintf("message %d: %s", i, strings.Repeat("lorem ipsum ", 10)))
	}
	return h, token, fmt.Sprintf("/channels/%d/messages?limit=50", chID)
}

func postBatchAccepting(t *testing.T, h http.Handler, token, acceptEncoding string, paths ...string) *httptest.ResponseRecorder {
	t.Helper()
	entries := make([]batchReq, len(paths))
	for i, p := range paths {
		entries[i] = batchReq{ID: fmt.Sprintf("e%d", i), Path: p}
	}
	req := newAPIRequest(http.MethodPost, "/api/v1/batch", token, strings.NewReader(mustJSON(t, map[string]any{"requests": entries})))
	req.Header.Set("Content-Type", "application/json")
	if acceptEncoding != "" {
		req.Header.Set("Accept-Encoding", acceptEncoding)
	}
	rr := serveRequest(h, req)
	requireStatus(t, rr, http.StatusOK)
	return rr
}

// gunzipBatch replaces a gzip reply's body with its decoded bytes.
func gunzipBatch(t *testing.T, rr *httptest.ResponseRecorder) *httptest.ResponseRecorder {
	t.Helper()
	zr, err := gzip.NewReader(rr.Body)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	plain, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("gunzip: %v", err)
	}
	rr.Body.Reset()
	rr.Body.Write(plain)
	return rr
}

// The batch gzip list is exactly the reviewed set, each entry also compressed on its own and batchable.
// Adding a route means reviewing it against every other route on the list (they share one stream) and then
// adding it here.
func TestBatchGzipRoutes_AreTheReviewedSubset(t *testing.T) {
	t.Parallel()
	want := map[string]bool{
		"/api/v1/emoji/":                                    true,
		"/api/v1/stickers/":                                 true,
		"/api/v1/channels/{id}/messages":                    true,
		"/api/v1/channels/{id}/messages/around/{messageId}": true,
		"/api/v1/channels/{id}/pins":                        true,
		"/api/v1/channels/{id}/threads":                     true,
	}
	got := api.BatchGzipRoutesForTest()
	if len(got) != len(want) {
		t.Errorf("batchGzipRoutes has %d routes, want %d: %v", len(got), len(want), got)
	}
	batchable, _ := api.BatchAllowedForTest()
	isBatchable := map[string]bool{}
	for _, r := range batchable {
		isBatchable[r] = true
	}
	listed := api.CompressedRESTRoutesForTest()
	for _, route := range got {
		if !want[route] {
			t.Errorf("%s is on batchGzipRoutes without review", route)
		}
		if _, ok := listed[http.MethodGet+" "+route]; !ok {
			t.Errorf("%s is on batchGzipRoutes but not compressed on its own", route)
		}
		if !isBatchable[route] {
			t.Errorf("%s is on batchGzipRoutes but cannot be batched", route)
		}
	}
}

// A batch is gzipped only when every entry is on the list and all of them are one channel's content or all
// server-wide lists. Requester-private lists, other channels (a DM's history among them) and refused paths
// keep the whole reply plain.
func TestBatch_GzipDecision(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		paths []string
		want  bool
	}{
		{[]string{"/channels/5/messages?limit=50", "/channels/5/pins", "/channels/5/threads"}, true},
		{[]string{"/channels/5/messages/around/9", "/channels/5/pins"}, true},
		{[]string{"/emoji", "/stickers/"}, true},
		{[]string{"/channels/5/messages"}, true},
		{[]string{"/channels/5/messages", "/channels/6/messages"}, false},
		{[]string{"/channels/5/messages", "/channels/5/pins", "/channels/50/threads"}, false},
		{[]string{"/channels/5/messages", "/emoji"}, false},
		{[]string{"/channels/5/messages", "/dms"}, false},
		{[]string{"/channels/5/messages", "/dm-requests"}, false},
		{[]string{"/channels/5/messages", "/gif/favorites"}, false},
		{[]string{"/dms", "/dm-requests"}, false},
		{[]string{"/gif/favorites"}, false},
		{[]string{"/emoji", "/users/me/recovery-kit"}, false},
		{[]string{"/channels/5/messages", "/auth/me"}, false},
		{[]string{"/channels/5/messages", "/files/abc"}, false},
	} {
		if got := api.BatchCompressibleForTest(tc.paths...); got != tc.want {
			t.Errorf("%v: gzip %v, want %v", tc.paths, got, tc.want)
		}
	}
}

// Every batchable route not on the batch gzip list keeps a batch plain next to a channel-open batch that
// would otherwise be compressed, whichever position it takes.
func TestBatch_EveryUnlistedRouteKeepsReplyPlain(t *testing.T) {
	t.Parallel()
	h, token, history := batchGzipEnv(t)
	onList := map[string]bool{}
	for _, r := range api.BatchGzipRoutesForTest() {
		onList[r] = true
	}
	routes, samples := api.BatchAllowedForTest()
	checked := 0
	for i, route := range routes {
		if onList[route] {
			continue
		}
		checked++
		odd := strings.TrimPrefix(samples[i], "/api/v1")
		for _, paths := range [][]string{{odd, history}, {history, odd}} {
			rr := postBatchAccepting(t, h, token, "gzip", paths...)
			if ce := rr.Header().Get("Content-Encoding"); ce != "" {
				t.Errorf("batch %v: Content-Encoding %q, want none", paths, ce)
				continue
			}
			if n := len(batchEntries(t, rr)); n != len(paths) {
				t.Errorf("batch %v: %d entries, want %d", paths, n, len(paths))
			}
		}
	}
	if checked < 10 {
		t.Fatalf("checked %d unlisted routes", checked)
	}
}

// A channel's history next to a DM list, a refused path, or another channel stays plain end to end.
func TestBatch_MixedScopesStayPlain(t *testing.T) {
	t.Parallel()
	h, token, history := batchGzipEnv(t)
	for _, odd := range []string{"/dms", "/dm-requests", "/gif/favorites", "/users/me/recovery-kit", "/files/abc", "/emoji", "/channels/999/pins"} {
		rr := postBatchAccepting(t, h, token, "gzip, deflate, br", history, odd)
		if ce := rr.Header().Get("Content-Encoding"); ce != "" {
			t.Errorf("history + %s: Content-Encoding %q, want none", odd, ce)
		}
	}
}

// A channel-open batch (history, pins, threads of one channel) is gzipped and decodes to the same entries a
// client that does not accept gzip gets.
func TestBatch_GzipReplyMatchesThePlainOne(t *testing.T) {
	t.Parallel()
	h, token, history := batchGzipEnv(t)
	pathPart, _, _ := strings.Cut(history, "?")
	channel := strings.TrimSuffix(pathPart, "/messages")
	paths := []string{history, channel + "/pins", channel + "/threads"}
	plain := postBatchAccepting(t, h, token, "", paths...)
	if ce := plain.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("no Accept-Encoding: Content-Encoding %q, want none", ce)
	}
	zipped := postBatchAccepting(t, h, token, "gzip", paths...)
	if ce := zipped.Header().Get("Content-Encoding"); ce != "gzip" {
		t.Fatalf("Content-Encoding %q, want gzip", ce)
	}
	if cc := zipped.Header().Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control %q, want no-store", cc)
	}
	if zipped.Body.Len() >= plain.Body.Len() {
		t.Errorf("gzipped %d bytes, plain %d", zipped.Body.Len(), plain.Body.Len())
	}
	if got, want := compactJSON(t, gunzipBatch(t, zipped).Body.Bytes()), compactJSON(t, plain.Body.Bytes()); got != want {
		t.Errorf("decoded reply differs from the plain one:\n%s\n%s", got, want)
	}
	if _, ok := api.CompressedRESTRoutesForTest()["POST /api/v1/batch"]; ok {
		t.Error("the batch route itself is on the compression list")
	}
}
