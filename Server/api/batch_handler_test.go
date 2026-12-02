package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/go-chi/chi/v5"
)

type batchReq struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

type batchEntryResp struct {
	ID         string          `json:"id"`
	Status     int             `json:"status"`
	RetryAfter *int            `json:"retry_after"`
	Body       json.RawMessage `json:"body"`
}

func postBatch(t *testing.T, h http.Handler, token string, entries ...batchReq) *httptest.ResponseRecorder {
	t.Helper()
	return doAPIJSON(t, h, http.MethodPost, "/api/v1/batch", token, map[string]any{"requests": entries})
}

func batchEntries(t *testing.T, rr *httptest.ResponseRecorder) []batchEntryResp {
	t.Helper()
	requireStatus(t, rr, http.StatusOK)
	var out struct {
		Responses []batchEntryResp `json:"responses"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode batch reply %q: %v", rr.Body.String(), err)
	}
	return out.Responses
}

func compactJSON(t *testing.T, raw []byte) string {
	t.Helper()
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err != nil {
		t.Fatalf("compact %q: %v", raw, err)
	}
	return buf.String()
}

func errCode(t *testing.T, e batchEntryResp) string {
	t.Helper()
	var b struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(e.Body, &b); err != nil {
		t.Fatalf("entry %s body %q is not an error body: %v", e.ID, e.Body, err)
	}
	return b.Error
}

func batchTestEnv(t *testing.T) (http.Handler, *db.DB, string) {
	t.Helper()
	h, database := fullRouterWithDB(t)
	_, token := seedUserSession(t, database, "batchuser", 4)
	return h, database, token
}

// Every allow-list row is a real GET route on the production router, resolves to the route it names, and
// is matched by its own pattern, so the list cannot drift from the router.
func TestBatchAllowList_EveryEntryIsARealGETRoute(t *testing.T) {
	t.Parallel()
	h := fullRouter(t)
	routes, ok := h.(chi.Routes)
	if !ok {
		t.Fatal("router is not chi.Routes")
	}
	mounted := map[string]bool{}
	if err := chi.Walk(routes, func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet {
			mounted[pattern] = true
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	patterns, samples := api.BatchAllowedForTest()
	if len(patterns) < 20 {
		t.Fatalf("allow-list has %d rows", len(patterns))
	}
	for i, pattern := range patterns {
		if !mounted[pattern] {
			t.Errorf("allow-list row %q is not a mounted GET route", pattern)
		}
		rctx := chi.NewRouteContext()
		if !routes.Match(rctx, http.MethodGet, samples[i]) {
			t.Errorf("sample %q matches no GET route", samples[i])
		} else if got := rctx.RoutePattern(); strings.TrimSuffix(got, "/") != strings.TrimSuffix(pattern, "/") {
			t.Errorf("sample %q resolves to %q, row names %q", samples[i], got, pattern)
		}
		if !api.BatchPathAllowedForTest(samples[i]) {
			t.Errorf("sample %q is not matched by its own row", samples[i])
		}
		if bare := strings.TrimSuffix(samples[i], "/"); bare != samples[i] {
			if !routes.Match(chi.NewRouteContext(), http.MethodGet, bare) || !api.BatchPathAllowedForTest(bare) {
				t.Errorf("slashless %q must be a mounted GET route and allowed", bare)
			}
		}
	}
}

func TestBatch_NeverAllowedPathsAreRefusedPerEntry(t *testing.T) {
	t.Parallel()
	h, _, token := batchTestEnv(t)
	denied := []string{
		"/files/abc", "/files/abc/thumb", "/emoji/1/image", "/stickers/1/image", "/link-previews/images/abc",
		"/external/image", "/gif/search?q=a", "/gif/trending", "/ws", "/livekit/health", "/admin/api/users",
		"/metrics", "/metrics/prometheus", "/client-update/windows/1.0.0", "/batch", "/diagnostics/connectivity",
		"/moderation/queue/", "/moderation/members/", "/health", "/info", "/users/me/uploads", "/search?q=a",
		"/channels/", "/channels/1/media", "/auth/me/extra", "/users/me/sessions/", "/users/me/notes/x",
		"/channels/1x/messages", "/dms/1/icon", "/uploads",
	}
	entries := make([]batchReq, 0, 20)
	for i, p := range denied {
		entries = append(entries, batchReq{ID: fmt.Sprintf("n%d", i), Path: p})
		if len(entries) == 20 || i == len(denied)-1 {
			got := batchEntries(t, postBatch(t, h, token, entries...))
			for j, e := range got {
				if e.Status != http.StatusBadRequest || errCode(t, e) != "INVALID_INPUT" {
					t.Errorf("%s: status %d body %s, want 400 INVALID_INPUT", entries[j].Path, e.Status, e.Body)
				}
			}
			entries = entries[:0]
		}
	}
}

func TestBatch_SeveralReadsMatchDirectCalls(t *testing.T) {
	t.Parallel()
	h, database, token := batchTestEnv(t)
	chID := mustCreateChannel(t, database, "general", "text")
	uid, _ := database.GetUserByUsername(context.Background(), "batchuser")
	for i := range 3 {
		mustCreateMessage(t, database, chID, uid.ID, fmt.Sprintf("hello %d", i))
	}
	paths := []string{
		"/auth/me", "/users/me/sessions", "/users/me/api-tokens", "/users/me/privacy", "/dms", "/dm-requests", "/blocks",
		fmt.Sprintf("/channels/%d/messages?limit=50", chID), fmt.Sprintf("/channels/%d/pins", chID),
		"/gif/favorites", "/reports/mine", "/appeals/mine",
	}
	entries := make([]batchReq, len(paths))
	for i, p := range paths {
		entries[i] = batchReq{ID: fmt.Sprintf("r%d", i), Path: p}
	}
	rr := postBatch(t, h, token, entries...)
	if ct := rr.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("Content-Type %q", ct)
	}
	if cc := rr.Header().Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control %q, want no-store", cc)
	}
	got := batchEntries(t, rr)
	if len(got) != len(paths) {
		t.Fatalf("%d entries, want %d", len(got), len(paths))
	}
	for i, p := range paths {
		direct := doAPI(t, h, http.MethodGet, "/api/v1"+p, token, nil)
		if got[i].ID != entries[i].ID || got[i].Status != direct.Code {
			t.Errorf("%s: id %q status %d, direct status %d", p, got[i].ID, got[i].Status, direct.Code)
			continue
		}
		if p == "/users/me/sessions" {
			// last_used moves with every authenticated call, so only the shape can match.
			if !strings.Contains(string(got[i].Body), `"sessions"`) {
				t.Errorf("%s: batch body %s", p, got[i].Body)
			}
			continue
		}
		if direct.Code == http.StatusOK && compactJSON(t, got[i].Body) != compactJSON(t, direct.Body.Bytes()) {
			t.Errorf("%s: batch body %s differs from direct %s", p, got[i].Body, direct.Body.String())
		}
	}
	if got[0].Status != http.StatusOK || !strings.Contains(string(got[0].Body), "batchuser") {
		t.Errorf("/auth/me entry %d %s, want the outer caller", got[0].Status, got[0].Body)
	}
}

func TestBatch_RequiresAuthentication(t *testing.T) {
	t.Parallel()
	h, _, _ := batchTestEnv(t)
	requireStatus(t, postBatch(t, h, "", batchReq{ID: "a", Path: "/auth/me"}), http.StatusUnauthorized)
	requireStatus(t, postBatch(t, h, "not-a-token", batchReq{ID: "a", Path: "/auth/me"}), http.StatusUnauthorized)
}

func TestBatch_ChannelTheCallerCannotSeeKeepsTheRoutesOwnAnswer(t *testing.T) {
	t.Parallel()
	h, database, token := batchTestEnv(t)
	hidden := mustCreateChannel(t, database, "secret", "text")
	denyReadMessages(t, database, hidden, 4)
	path := fmt.Sprintf("/channels/%d/messages", hidden)
	direct := doAPI(t, h, http.MethodGet, "/api/v1"+path, token, nil)
	if direct.Code < 400 {
		t.Fatalf("direct call status %d, want a refusal", direct.Code)
	}
	got := batchEntries(t, postBatch(t, h, token, batchReq{ID: "x", Path: path}, batchReq{ID: "y", Path: "/channels/987654/messages"}))
	if got[0].Status != direct.Code || compactJSON(t, got[0].Body) != compactJSON(t, direct.Body.Bytes()) {
		t.Errorf("entry %d %s, direct %d %s", got[0].Status, got[0].Body, direct.Code, direct.Body.String())
	}
	if got[1].Status < 400 {
		t.Errorf("unknown channel entry status %d", got[1].Status)
	}
}

// The session is revoked while the batch runs: the entries after the revocation answer 401 on their own.
func TestBatch_RevokedSessionMidBatchMakesLaterEntriesUnauthorized(t *testing.T) {
	t.Parallel()
	router, database, token := batchTestEnv(t)
	calls := 0
	root := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		router.ServeHTTP(w, r)
		calls++
		if calls == 1 {
			if _, err := database.ExecContext(context.Background(), `DELETE FROM sessions WHERE token = ?`, auth.HashToken(token)); err != nil {
				t.Errorf("revoke: %v", err)
			}
		}
	})
	top := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		api.HandleBatchForTest(root).ServeHTTP(w, r)
	})
	req := newAPIRequest(http.MethodPost, "/api/v1/batch", token,
		strings.NewReader(`{"requests":[{"id":"a","path":"/auth/me"},{"id":"b","path":"/users/me/sessions"},{"id":"c","path":"/blocks"}]}`))
	req.Header.Set("Content-Type", "application/json")
	got := batchEntries(t, serveRequest(top, req))
	if got[0].Status != http.StatusOK {
		t.Errorf("first entry %d %s, want 200", got[0].Status, got[0].Body)
	}
	for _, e := range got[1:] {
		if e.Status != http.StatusUnauthorized {
			t.Errorf("entry %s status %d, want 401 after the revocation", e.ID, e.Status)
		}
	}
}

// A route's own rate limit counts every entry run through a batch.
func TestBatch_PerRouteRateLimitStillCounts(t *testing.T) {
	t.Parallel()
	h, _, token := batchTestEnv(t)
	var limited *batchEntryResp
	total := 0
	for round := 0; round < 3 && limited == nil; round++ {
		entries := make([]batchReq, 20)
		for i := range entries {
			entries[i] = batchReq{ID: fmt.Sprintf("m%d", i), Path: "/users/me/moderation"}
		}
		for _, e := range batchEntries(t, postBatch(t, h, token, entries...)) {
			total++
			if e.Status == http.StatusTooManyRequests {
				limited = &e
				break
			}
		}
	}
	if limited == nil {
		t.Fatalf("no 429 after %d entries on a 30/minute route", total)
	}
	if total <= 30 || total > 31 {
		t.Errorf("first 429 at entry %d, want 31", total)
	}
	if limited.RetryAfter == nil || *limited.RetryAfter < 1 {
		t.Errorf("retry_after %v, want a positive number of seconds", limited.RetryAfter)
	}
	if errCode(t, *limited) != "RATE_LIMITED" {
		t.Errorf("429 body %s", limited.Body)
	}
}

func TestBatch_MalformedRequestsAre400AndNothingRuns(t *testing.T) {
	t.Parallel()
	h, _, token := batchTestEnv(t)
	tooMany := make([]batchReq, 21)
	for i := range tooMany {
		tooMany[i] = batchReq{ID: fmt.Sprintf("e%d", i), Path: "/auth/me"}
	}
	rr := postBatch(t, h, token, tooMany...)
	requireStatus(t, rr, http.StatusBadRequest)
	if !strings.Contains(rr.Body.String(), "INVALID_INPUT") {
		t.Errorf("21 entries: body %s", rr.Body.String())
	}
	requireStatus(t, postBatch(t, h, token), http.StatusBadRequest)
	requireStatus(t, postBatch(t, h, token, batchReq{ID: "a", Path: "/auth/me"}, batchReq{ID: "a", Path: "/blocks"}), http.StatusBadRequest)
	for _, id := range []string{"", strings.Repeat("a", 33), "a b", "a/b", "é"} {
		requireStatus(t, postBatch(t, h, token, batchReq{ID: id, Path: "/auth/me"}), http.StatusBadRequest)
	}
	badPaths := []string{
		"", "auth/me", "/auth/../auth/me", "/a//b", `/auth\me`, "/auth/me#x", "/auth/me\x00", "/auth/me\n", "/auth/me x",
		"/channels/1%2fmessages", "/channels/1%2Fmessages", "/channels/%2e%2e/x", "/auth/%2E", "/auth/me%00", "/x?q=\x01",
		"/auth/me?" + strings.Repeat("a", 2048), "/x?a=#b",
	}
	for _, p := range badPaths {
		rr := postBatch(t, h, token, batchReq{ID: "a", Path: p}, batchReq{ID: "b", Path: "/auth/me"})
		if rr.Code != http.StatusBadRequest {
			t.Errorf("path %q: status %d, want 400 for the whole batch", p, rr.Code)
		}
	}
	for _, raw := range []string{``, `{`, `[]`, `{"requests":"x"}`, `{"requests":[{"id":"a","path":"/auth/me","method":"POST"}]}`, `{"requests":[{"id":1,"path":"/auth/me"}]}`} {
		requireStatus(t, doAPIRawJSON(t, h, http.MethodPost, "/api/v1/batch", token, raw), http.StatusBadRequest)
	}
	req := newAPIRequest(http.MethodPost, "/api/v1/batch", token, strings.NewReader(`{"requests":[{"id":"a","path":"/auth/me"}]}`))
	req.Header.Set("Content-Type", "text/plain")
	requireStatus(t, serveRequest(h, req), http.StatusBadRequest)
}

func TestBatch_ReplyIsNeverGzipped(t *testing.T) {
	t.Parallel()
	h, _, token := batchTestEnv(t)
	entries := make([]batchReq, 20)
	for i := range entries {
		entries[i] = batchReq{ID: fmt.Sprintf("g%d", i), Path: "/users/me/sessions"}
	}
	req := newAPIRequest(http.MethodPost, "/api/v1/batch", token, strings.NewReader(mustJSON(t, map[string]any{"requests": entries})))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept-Encoding", "gzip, deflate, br")
	rr := serveRequest(h, req)
	if rr.Header().Get("Content-Encoding") != "" {
		t.Errorf("Content-Encoding %q, want none", rr.Header().Get("Content-Encoding"))
	}
	if len(batchEntries(t, rr)) != 20 {
		t.Error("reply is not plain JSON with 20 entries")
	}
	if _, ok := api.CompressedRESTRoutesForTest()["POST /api/v1/batch"]; ok {
		t.Error("the batch route is on the compression allow-list")
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
