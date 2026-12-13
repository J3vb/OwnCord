package api_test

import (
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/go-chi/chi/v5"
)

// The declaration table (api/route_facts_*.go) holds one row per route the
// router mounts. These tests keep the rows and the router in step: no walked
// route without a row, no row without a route, and a row marked optional is
// mounted only by the configuration it names.

// maxRouter builds the production router with every optional family on that
// a test can switch on: file storage, voice, the GIF proxy, link previews, the
// browser client portal and the admin log stream. Only the otel Prometheus
// exporter needs a build tag and stays out; cmd/gendocs walks that one.
func maxRouter(t *testing.T) http.Handler {
	t.Helper()
	handler, _ := maxRouterWithDB(t)
	return handler
}

// maxRouterWithDB is maxRouter handing back the database too, for tests that mint sessions behind it.
func maxRouterWithDB(t *testing.T) (http.Handler, *db.DB) {
	t.Helper()
	database := testdb.Open(t)
	cfg := browserClientTestConfig(t.TempDir())
	cfg.Voice = config.VoiceConfig{
		LiveKitAPIKey:    "facts-test-key",
		LiveKitAPISecret: "facts-test-secret-at-least-32-chars-long",
		LiveKitURL:       "ws://127.0.0.1:7880",
	}
	cfg.GIF = config.GIFConfig{APIKey: "facts-test"}
	handler, _ := startRouterWithLogs(t, cfg, database, admin.NewRingBuffer(1))
	return handler, database
}

// walkedKeys is the set of RouteKeys h mounts.
func walkedKeys(t *testing.T, h http.Handler) map[string]bool {
	t.Helper()
	routes, ok := h.(chi.Routes)
	if !ok {
		t.Fatalf("router is %T, want a chi.Routes so the mounted tree can be walked", h)
	}
	keys := map[string]bool{}
	if err := chi.Walk(routes, func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		keys[api.RouteKey(method, pattern)] = true
		return nil
	}); err != nil {
		t.Fatalf("chi.Walk: %v", err)
	}
	return keys
}

// routeFactCoverageProblems compares the rows with what the maximal and the
// default router mount. The otel row is mounted by neither (it needs a build
// tag), so it is exempt from the "never mounted" check only.
func routeFactCoverageProblems(facts []api.RouteFact, maximal, minimal map[string]bool) []string {
	declared := map[string]*api.RouteFact{}
	for i := range facts {
		declared[facts[i].Key] = &facts[i]
	}
	var out []string
	for _, walked := range []map[string]bool{maximal, minimal} {
		for key := range walked {
			if declared[key] == nil {
				out = append(out, "route "+key+" has no row: declare it in api/route_facts_*.go")
			}
		}
	}
	for i := range facts {
		f := &facts[i]
		switch {
		case f.Optional == "" && !maximal[f.Key]:
			out = append(out, "row "+f.Key+" matches no mounted route: remove it, or mark it optional if a configuration mounts it")
		case f.Optional == "" && !minimal[f.Key]:
			out = append(out, "row "+f.Key+" is not mounted by the default router: mark it optional("+"family)")
		case f.Optional != "" && minimal[f.Key]:
			out = append(out, "row "+f.Key+" is marked optional ("+f.Optional+") but the default router mounts it")
		case f.Optional != "" && f.Optional != "otel" && !maximal[f.Key]:
			out = append(out, "optional row "+f.Key+" ("+f.Optional+") is mounted by no configuration the test can build")
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func TestRouteFacts_EveryRouteHasARowAndEveryRowARoute(t *testing.T) {
	t.Parallel()
	maximal, minimal := walkedKeys(t, maxRouter(t)), walkedKeys(t, setupRouter(t))
	if len(maximal) < 100 || len(minimal) < 100 || len(minimal) >= len(maximal) {
		t.Fatalf("walked %d (full) and %d (default) routes; expected two real trees, the default the smaller", len(maximal), len(minimal))
	}
	if problems := routeFactCoverageProblems(api.RouteFacts(), maximal, minimal); len(problems) > 0 {
		t.Fatalf("route rows and the router disagree:\n  %s", strings.Join(problems, "\n  "))
	}
}

var routeFactKey = regexp.MustCompile(`^(GET|POST|PUT|PATCH|DELETE|\*) /\S*$`)

// routeFactProblems checks the rows on their own: unique, well-formed keys,
// the reasons each category requires, a known optional family, and a row for
// each prefix a route is mounted under (the webhook routes live under /api
// and /api/v1 and are declared twice, identically).
func routeFactProblems(facts []api.RouteFact) []string {
	var out []string
	byKey := map[string]*api.RouteFact{}
	for i := range facts {
		f := &facts[i]
		if byKey[f.Key] != nil {
			out = append(out, "duplicate row "+f.Key)
		}
		byKey[f.Key] = f
		star := strings.HasPrefix(f.Key, "* ")
		if !routeFactKey.MatchString(f.Key) || star != strings.HasSuffix(f.Key, "/*") {
			out = append(out, "malformed key "+f.Key+`: want "METHOD /pattern", or "* /prefix/*" for a mounted handler`)
		}
		if f.Auth == api.AuthPublic && strings.TrimSpace(f.AuthReason) == "" {
			out = append(out, f.Key+" is public without a reason")
		}
		if f.Auth != api.AuthPublic && f.AuthReason != "" {
			out = append(out, f.Key+" carries an auth reason but is not public")
		}
		if !slices.Contains([]api.RouteAuth{api.AuthPublic, api.AuthSession, api.AuthAdmin}, f.Auth) {
			out = append(out, f.Key+" has unknown auth "+string(f.Auth))
		}
		if f.Deadline == api.DeadlineExempt && strings.TrimSpace(f.DeadlineReason) == "" {
			out = append(out, f.Key+" is deadline-exempt without a reason")
		}
		if f.WAFBody == api.WAFSkip && strings.TrimSpace(f.WAFReason) == "" {
			out = append(out, f.Key+" skips the WAF body without a reason")
		}
		if f.Optional != "" && !slices.Contains(api.RouteOptionalFamiliesForTest(), f.Optional) {
			out = append(out, f.Key+" has unknown optional family "+f.Optional)
		}
	}
	for i := range facts {
		f := &facts[i]
		for _, twins := range [][2]string{{"/api/webhooks/", "/api/v1/webhooks/"}, {"/api/v1/webhooks/", "/api/webhooks/"}} {
			if !strings.Contains(f.Key, " "+twins[0]) {
				continue
			}
			twin := byKey[strings.Replace(f.Key, twins[0], twins[1], 1)]
			switch {
			case twin == nil:
				out = append(out, f.Key+" has no row for its "+strings.TrimSuffix(twins[1], "/webhooks/")+" twin")
			case twin.Auth != f.Auth || twin.Deadline != f.Deadline || twin.WAFBody != f.WAFBody:
				out = append(out, f.Key+" and "+twin.Key+" declare different facts")
			}
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func TestRouteFacts_RowsAreWellFormed(t *testing.T) {
	t.Parallel()
	if problems := routeFactProblems(api.RouteFacts()); len(problems) > 0 {
		t.Fatalf("route rows are malformed:\n  %s", strings.Join(problems, "\n  "))
	}
}

// The two checkers above must be able to fail: a green run is otherwise only
// proof that they ran.
func TestRouteFacts_CheckersCanFail(t *testing.T) {
	t.Parallel()
	row := func(key string) api.RouteFact {
		return api.RouteFact{Key: key, Auth: api.AuthSession, Deadline: api.DeadlineBound, WAFBody: api.WAFInspect}
	}
	optional := row("GET /opt")
	optional.Optional = "voice"
	set := func(keys ...string) map[string]bool {
		m := map[string]bool{}
		for _, k := range keys {
			m[k] = true
		}
		return m
	}
	for _, tc := range []struct {
		name             string
		facts            []api.RouteFact
		maximal, minimal map[string]bool
		want             string
	}{
		{"route without a row", []api.RouteFact{row("GET /a")}, set("GET /a", "GET /b"), set("GET /a"), "route GET /b has no row"},
		{"row without a route", []api.RouteFact{row("GET /a"), row("GET /gone")}, set("GET /a"), set("GET /a"), "row GET /gone matches no mounted route"},
		{"missing from the default router", []api.RouteFact{row("GET /a")}, set("GET /a"), set(), "row GET /a is not mounted by the default router"},
		{"optional row in the default router", []api.RouteFact{optional}, set("GET /opt"), set("GET /opt"), "marked optional (voice) but the default router mounts it"},
		{"optional row never mounted", []api.RouteFact{optional}, set(), set(), "optional row GET /opt (voice) is mounted by no configuration"},
	} {
		got := strings.Join(routeFactCoverageProblems(tc.facts, tc.maximal, tc.minimal), "\n")
		if !strings.Contains(got, tc.want) {
			t.Errorf("%s: problems %q do not contain %q", tc.name, got, tc.want)
		}
	}
	if got := routeFactCoverageProblems([]api.RouteFact{optional}, set("GET /opt"), set()); len(got) != 0 {
		t.Errorf("a consistent optional row was reported: %v", got)
	}

	hook := row("POST /api/webhooks/{id}/{token}")
	v1 := row("POST /api/v1/webhooks/{id}/{token}")
	skip := v1
	skip.WAFBody, skip.WAFReason = api.WAFSkip, "x"
	noReason := row("GET /x")
	noReason.Auth = api.AuthPublic
	for _, tc := range []struct {
		name  string
		facts []api.RouteFact
		want  string
	}{
		{"duplicate", []api.RouteFact{row("GET /a"), row("GET /a")}, "duplicate row GET /a"},
		{"missing /api/v1 twin", []api.RouteFact{hook}, "POST /api/webhooks/{id}/{token} has no row for its /api/v1 twin"},
		{"missing /api twin", []api.RouteFact{v1}, "POST /api/v1/webhooks/{id}/{token} has no row for its /api twin"},
		{"twins disagree", []api.RouteFact{hook, skip}, "declare different facts"},
		{"public without a reason", []api.RouteFact{noReason}, "GET /x is public without a reason"},
		{"malformed key", []api.RouteFact{row("GET /livekit/*")}, "malformed key"},
	} {
		got := strings.Join(routeFactProblems(tc.facts), "\n")
		if !strings.Contains(got, tc.want) {
			t.Errorf("%s: problems %q do not contain %q", tc.name, got, tc.want)
		}
	}
	if got := routeFactProblems([]api.RouteFact{hook, v1}); len(got) != 0 {
		t.Errorf("matching twins were reported: %v", got)
	}
}

// An admin row is refused to an ordinary member with the uniform FORBIDDEN code: the declaration says the
// route is staff-only, and a member's session proves it. An owner session on the same rows is the positive
// control: a row that refuses everyone would pass the member probe for the wrong reason.
func TestAuthPosture_AdminRoutesRefuseAMember(t *testing.T) {
	t.Parallel()
	h, database := maxRouterWithDB(t)
	_, memberToken := seedUserSession(t, database, "factsmember", 4)
	_, ownerToken := seedUserSession(t, database, "factsowner", 1)
	checked, ownerAllowed := 0, 0
	for _, f := range api.RouteFacts() {
		if f.Auth != api.AuthAdmin {
			continue
		}
		if f.Key == "GET /admin/api/logs/stream" {
			continue // opened with a single-use stream ticket, not a bearer token; the anonymous walk covers it
		}
		method, pattern, _ := strings.Cut(f.Key, " ")
		path := concretePath(pattern)
		rec := doAPI(t, h, method, path, memberToken, nil)
		if rec.Code == http.StatusNotFound && f.Optional != "" {
			continue // not mounted by this router
		}
		checked++
		var body struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if rec.Code != http.StatusForbidden || body.Error != "FORBIDDEN" {
			t.Errorf("%s: a member session got %d %s, want 403 FORBIDDEN", f.Key, rec.Code, strings.TrimSpace(rec.Body.String()))
		}
		// The update check asks GitHub for the latest release; the owner control stays offline.
		if method == http.MethodGet && f.Deadline == api.DeadlineBound && f.Key != "GET /admin/api/updates" {
			if own := doAPI(t, h, method, path, ownerToken, nil); own.Code == http.StatusForbidden || own.Code == http.StatusUnauthorized {
				t.Errorf("%s: an owner session got %d %s, want the route to admit it", f.Key, own.Code, strings.TrimSpace(own.Body.String()))
			} else {
				ownerAllowed++
			}
		}
	}
	if checked < 50 || ownerAllowed < 10 {
		t.Fatalf("checked %d admin routes and admitted an owner on %d", checked, ownerAllowed)
	}
}
