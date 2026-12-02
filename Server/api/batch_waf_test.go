package api_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/go-chi/chi/v5"
)

// wafPostBatch sends the batch the way a real client does (sized JSON body, User-Agent and Accept set), so
// only the body's content can make the rule set refuse it.
func wafPostBatch(t *testing.T, h http.Handler, token string, entries ...batchReq) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"requests": entries})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/batch", strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "OwnCordClient/1.0")
	req.Header.Set("Authorization", "Bearer "+token)
	return serveRequest(h, req)
}

func wafBatchEnv(t *testing.T, level int) (http.Handler, string, int64) {
	t.Helper()
	h, database := fullRouterWithConfig(t, func(c *config.Config) {
		c.Server.WAFEnabled = true
		c.Server.WAFParanoiaLevel = level
		c.Server.WAFCRSMode = "block"
	})
	uid, token := seedUserSession(t, database, "wafbatch", 4)
	chID := mustCreateChannel(t, database, "general", "text")
	mustCreateMessage(t, database, chID, uid, "hello")
	return h, token, chID
}

// The batch body is a list of paths, so the rule set must not scan it as arguments: a message page that
// passes when sent directly passes in a batch, at every paranoia level. Each entry is still inspected as a
// real URI when it re-enters the router.
func TestBatch_WAFBlockModeDoesNotRefuseTheBatchBody(t *testing.T) {
	t.Parallel()
	for _, level := range []int{3, 4} {
		t.Run(fmt.Sprintf("level%d", level), func(t *testing.T) {
			t.Parallel()
			h, token, chID := wafBatchEnv(t, level)
			page := fmt.Sprintf("/channels/%d/messages?limit=50&before=120", chID)
			direct := doAPIJSON(t, h, http.MethodGet, "/api/v1"+page, token, nil)
			if direct.Code != http.StatusOK {
				t.Fatalf("direct GET: %d %s", direct.Code, direct.Body.String())
			}
			rr := wafPostBatch(t, h, token, batchReq{ID: "page", Path: page}, batchReq{ID: "me", Path: "/auth/me"})
			got := batchEntries(t, rr)
			if len(got) != 2 || got[0].Status != http.StatusOK || got[1].Status != http.StatusOK {
				t.Fatalf("batch entries: %+v", got)
			}
		})
	}
}

// A default install runs the inline rules with the CRS off or in detect mode. They must not refuse a batch on
// the raw text of its entry paths: a path whose text trips an argument rule while its parsed query does not
// (here "&&", which a query parser drops) is served in a batch like the direct GET.
func TestBatch_WAFInlineRulesDoNotRefuseTheBatchBody(t *testing.T) {
	t.Parallel()
	for _, mode := range []string{"off", "detect"} {
		t.Run(mode, func(t *testing.T) {
			t.Parallel()
			h, database := fullRouterWithConfig(t, func(c *config.Config) {
				c.Server.WAFEnabled = true
				c.Server.WAFCRSMode = mode
			})
			uid, token := seedUserSession(t, database, "wafinline", 4)
			chID := mustCreateChannel(t, database, "general", "text")
			mustCreateMessage(t, database, chID, uid, "hello")
			page := fmt.Sprintf("/channels/%d/messages?limit=50&&before=120", chID)
			direct := doAPIJSON(t, h, http.MethodGet, "/api/v1"+page, token, nil)
			if direct.Code != http.StatusOK {
				t.Fatalf("direct GET: %d %s", direct.Code, direct.Body.String())
			}
			got := batchEntries(t, wafPostBatch(t, h, token, batchReq{ID: "page", Path: page}, batchReq{ID: "me", Path: "/auth/me"}))
			if len(got) != 2 || got[0].Status != http.StatusOK || got[1].Status != http.StatusOK {
				t.Fatalf("batch entries: %+v", got)
			}
		})
	}
}

func TestBatch_WAFStillInspectsEntryPathsOnReentry(t *testing.T) {
	t.Parallel()
	h, token, chID := wafBatchEnv(t, 3)
	bad := fmt.Sprintf("/channels/%d/messages?q=<script>alert(1)</script>", chID)
	direct := doAPIJSON(t, h, http.MethodGet, "/api/v1"+bad, token, nil)
	if direct.Code != http.StatusForbidden {
		t.Fatalf("direct malicious GET: %d, want 403", direct.Code)
	}
	got := batchEntries(t, wafPostBatch(t, h, token, batchReq{ID: "bad", Path: bad}, batchReq{ID: "me", Path: "/auth/me"}))
	if got[0].Status != http.StatusForbidden {
		t.Errorf("malicious entry: %d %s, want 403", got[0].Status, got[0].Body)
	}
	if got[1].Status != http.StatusOK {
		t.Errorf("clean entry: %d", got[1].Status)
	}
}

var batchSampleParam = regexp.MustCompile(`\{[^}/]+\}`)

// Every mounted GET route outside the allow-list is refused by batchPathAllowed, and every allowed row's
// sample resolves to exactly the route its row names (chi reports a subrouter root with or without its
// trailing slash, so that one slash is not compared).
func TestBatchAllowList_RefusesEveryOtherMountedGETRoute(t *testing.T) {
	t.Parallel()
	h := fullRouter(t)
	routes, ok := h.(chi.Routes)
	if !ok {
		t.Fatal("router is not chi.Routes")
	}
	allowedRoutes, samples := api.BatchAllowedForTest()
	allowed := map[string]bool{}
	for i, route := range allowedRoutes {
		allowed[route] = true
		rctx := chi.NewRouteContext()
		if !routes.Match(rctx, http.MethodGet, samples[i]) {
			t.Errorf("sample %q matches no GET route", samples[i])
		} else if got := rctx.RoutePattern(); strings.TrimSuffix(got, "/") != strings.TrimSuffix(route, "/") {
			t.Errorf("sample %q resolves to %q, row names %q", samples[i], got, route)
		}
	}
	checked := 0
	if err := chi.Walk(routes, func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method != http.MethodGet || allowed[pattern] {
			return nil
		}
		sample := batchSampleParam.ReplaceAllString(pattern, "12")
		sample = strings.ReplaceAll(sample, "*", "seg")
		checked++
		if api.BatchPathAllowedForTest(sample) {
			t.Errorf("mounted GET route %q (sample %q) is batchable but not on the allow-list", pattern, sample)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if checked < 20 {
		t.Fatalf("only %d non-allowed GET routes walked", checked)
	}
}
