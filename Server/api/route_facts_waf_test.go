package api

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/corazawaf/coraza/v3/types"
)

// samplePathForFact turns a row's pattern into a path its WAF rules can be asked about: every {param} is a
// number (the webhook and icon rules want digits) and a trailing /* is a segment.
func samplePathForFact(key string) (method, path string) {
	method, pattern, _ := strings.Cut(key, " ")
	if method == "*" {
		method = http.MethodPost
	}
	return method, strings.ReplaceAll(routeParam.ReplaceAllString(pattern, "7"), "*", "x")
}

// bodyRowsDisagree runs one probe per body-carrying row and reports every row whose declared wafBody
// disagrees with the probe's verdict: a request the probe lets through must belong to a skipWAF row, and
// a refused one to an inspected row. Only POST, PUT and PATCH rows are compared. The prefix rules also
// switch body access off for the DELETE of the same path, which has no body to read.
func bodyRowsDisagree(t *testing.T, label string, passes func(req *http.Request) bool, body wafBodyCase) (problems []string, compared, skipped int) {
	t.Helper()
	for _, f := range routeFacts {
		method, path := samplePathForFact(f.Key)
		if method != http.MethodPost && method != http.MethodPut && method != http.MethodPatch {
			continue
		}
		req := wafPost(path, body)
		req.Method = method
		passed := passes(req)
		compared++
		if passed != (f.WAFBody == WAFSkip) {
			problems = append(problems, f.Key+" is declared "+string(f.WAFBody)+" but the "+label+" probe's verdict was passed="+strconv.FormatBool(passed))
		}
		if passed {
			skipped++
		}
	}
	if compared < 100 || skipped == 0 {
		t.Fatalf("%s: compared %d probes, %d passed: the probe does not exercise both outcomes", label, compared, skipped)
	}
	return problems, compared, skipped
}

// TestRouteFacts_WAFBodySkipMatchesTheRules proves the declared wafBody of every body-carrying row against
// the inline engine's rules, as the middleware runs them. The rules stay hand-written SecLang in waf.go and
// waf_crs.go, because the skip set is not a function of the route patterns alone: the upload rules match by
// prefix, the batch and webhook rules by regexp with their own method guard, the CRS engine also drops rule
// 920420 and the engines carry different rule ids. Generating that text from patterns would hide those
// differences in a translator; this test instead sends each row a body that trips the rules and requires it
// to pass exactly when the row says skip. With the CRS off (inline rules only) a form body with a semicolon
// is refused by rule 932100; in CRS block mode the same middleware is probed with a JSON chat snippet.
//
// The middleware only feeds the CRS engine a body the inline engine buffered, so this probe does not see
// the CRS engine's own skip rules (id 1001 to 1008): TestRouteFacts_CRSBodySkipMatchesTheRules pins those.
func TestRouteFacts_WAFBodySkipMatchesTheRules(t *testing.T) {
	var problems []string
	for _, p := range []struct {
		mode string
		body wafBodyCase
	}{
		{CRSModeBlock, webhookBodyCases[0]},
		{CRSModeOff, webhookBodyCases[1]},
	} {
		middleware := NewWAFMiddlewareCRS(2, p.mode)
		handler := middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
		got, _, _ := bodyRowsDisagree(t, p.mode, func(req *http.Request) bool {
			rr := httptest.NewRecorder()
			captureSlog(t, func() { handler.ServeHTTP(rr, req) })
			return rr.Code == http.StatusNoContent
		}, p.body)
		problems = append(problems, got...)
	}
	if len(problems) > 0 {
		t.Fatalf("route rows and the inline WAF rules disagree on which request bodies are read:\n  %s", strings.Join(problems, "\n  "))
	}
}

// TestRouteFacts_CRSBodySkipMatchesTheRules is the same proof for the CRS engine's own skip rules, which
// the middleware cannot show: it hands the CRS engine a body only when the inline engine buffered one, so
// removing a CRS rule for a row the inline engine already skips changes nothing end to end. The probe runs
// the CRS engine alone, in block mode, headers then body, and a JSON chat snippet that it scores past the
// threshold must be let through exactly by the rows that say skip.
func TestRouteFacts_CRSBodySkipMatchesTheRules(t *testing.T) {
	crs, _ := wafCRSEngine(2, CRSModeBlock, func(types.MatchedRule) {})
	if crs == nil {
		t.Fatal("the CRS engine did not load")
	}
	problems, _, _ := bodyRowsDisagree(t, "CRS", func(req *http.Request) bool {
		tx := crs.NewTransaction()
		defer func() { _ = tx.Close() }()
		if it := wafCRSRequestHeaders(tx, req); it != nil {
			return false
		}
		if it, _, _ := tx.ReadRequestBodyFrom(req.Body); it != nil {
			return false
		}
		it, _ := tx.ProcessRequestBody()
		return it == nil
	}, webhookBodyCases[0])
	if len(problems) > 0 {
		t.Fatalf("route rows and the CRS skip rules disagree on which request bodies are read:\n  %s", strings.Join(problems, "\n  "))
	}
}
