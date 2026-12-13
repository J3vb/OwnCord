package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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

// TestRouteFacts_WAFBodySkipMatchesTheRules proves the declared wafBody of every body-carrying row against
// the real rules of both engines. The rules stay hand-written SecLang in waf.go and waf_crs.go, because the
// skip set is not a function of the route patterns alone: the upload rules match by prefix, the batch and
// webhook rules by regexp with their own method guard, the CRS engine also drops rule 920420 and the engines
// carry different rule ids. Generating that text from patterns would hide those differences in a translator;
// this test instead sends each row a body that trips the rules and requires it to pass exactly when the row
// says skip. In CRS block mode (both engines) a JSON chat snippet is scored past the threshold; with the CRS
// off (inline rules only) a form body with a semicolon is refused by rule 932100.
//
// Only POST, PUT and PATCH rows are compared. The prefix rules also switch body access off for the DELETE of
// the same path, which has no body to read.
func TestRouteFacts_WAFBodySkipMatchesTheRules(t *testing.T) {
	probes := []struct {
		mode string
		body wafBodyCase
	}{
		{CRSModeBlock, webhookBodyCases[0]},
		{CRSModeOff, webhookBodyCases[1]},
	}
	var problems []string
	compared, skipped := 0, 0
	for _, p := range probes {
		middleware := NewWAFMiddlewareCRS(2, p.mode)
		handler := middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
		for _, f := range routeFacts {
			method, path := samplePathForFact(f.Key)
			if method != http.MethodPost && method != http.MethodPut && method != http.MethodPatch {
				continue
			}
			req := wafPost(path, p.body)
			req.Method = method
			rr := httptest.NewRecorder()
			captureSlog(t, func() { handler.ServeHTTP(rr, req) })
			passed := rr.Code == http.StatusNoContent
			compared++
			if passed != (f.WAFBody == WAFSkip) {
				problems = append(problems, f.Key+" is declared "+string(f.WAFBody)+" but the "+p.mode+" probe was answered "+http.StatusText(rr.Code))
			}
			if passed {
				skipped++
			}
		}
	}
	if compared < 100 || skipped == 0 {
		t.Fatalf("compared %d probes, %d passed: the probe does not exercise both outcomes", compared, skipped)
	}
	if len(problems) > 0 {
		t.Fatalf("route rows and the WAF rules disagree on which request bodies are read:\n  %s", strings.Join(problems, "\n  "))
	}
}
