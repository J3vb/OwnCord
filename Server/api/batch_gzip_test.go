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

// Every batchable route is tried next to a compressed history page: the reply is gzipped exactly when
// that route is on the reviewed REST compression list on its own, so a batch row added without that
// review keeps its batches plain.
func TestBatch_GzipOnlyWhenEveryEntryIsOnTheCompressionList(t *testing.T) {
	t.Parallel()
	h, token, history := batchGzipEnv(t)
	listed := api.CompressedRESTRoutesForTest()
	routes, samples := api.BatchAllowedForTest()
	plainSeen, gzipSeen := 0, 0
	for i, route := range routes {
		_, want := listed[http.MethodGet+" "+route]
		path := strings.TrimPrefix(samples[i], "/api/v1")
		rr := postBatchAccepting(t, h, token, "gzip", history, path)
		got := rr.Header().Get("Content-Encoding") == "gzip"
		if got != want {
			t.Errorf("batch with %s: gzipped %v, want %v (route on the compression list: %v)", route, got, want, want)
			continue
		}
		if got {
			gzipSeen++
			if !strings.Contains(rr.Header().Get("Vary"), "Accept-Encoding") {
				t.Errorf("batch with %s: Vary %q lacks Accept-Encoding", route, rr.Header().Get("Vary"))
			}
			rr = gunzipBatch(t, rr)
		} else {
			plainSeen++
		}
		if n := len(batchEntries(t, rr)); n != 2 {
			t.Errorf("batch with %s: %d entries, want 2", route, n)
		}
	}
	if plainSeen == 0 || gzipSeen == 0 {
		t.Fatalf("plain %d, gzipped %d: both directions must be exercised", plainSeen, gzipSeen)
	}
}

// One entry off the list anywhere in the batch, a refused path included, keeps the whole reply plain.
func TestBatch_OneEntryOffTheCompressionListKeepsReplyPlain(t *testing.T) {
	t.Parallel()
	h, token, history := batchGzipEnv(t)
	for _, odd := range []string{"/users/me/recovery-kit", "/users/me/sessions", "/users/me/api-tokens", "/auth/me", "/files/abc", "/emoji/1/image"} {
		for _, paths := range [][]string{{odd, history, "/emoji", "/dms"}, {history, "/emoji", "/dms", odd}} {
			rr := postBatchAccepting(t, h, token, "gzip, deflate, br", paths...)
			if ce := rr.Header().Get("Content-Encoding"); ce != "" {
				t.Errorf("batch %v: Content-Encoding %q, want none", paths, ce)
				continue
			}
			if n := len(batchEntries(t, rr)); n != len(paths) {
				t.Errorf("batch %v: %d entries, want %d", paths, n, len(paths))
			}
		}
	}
}

// A compressed batch decodes to the same entries a client that does not accept gzip gets.
func TestBatch_GzipReplyMatchesThePlainOne(t *testing.T) {
	t.Parallel()
	h, token, history := batchGzipEnv(t)
	paths := []string{history, "/emoji", "/stickers", "/dms", "/dm-requests", "/gif/favorites"}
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
