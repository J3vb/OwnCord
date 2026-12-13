package api

import (
	"regexp"
	"strings"
)

// Route facts: every route the router mounts is declared once, in route_facts_*.go, with what the rest of the
// server must agree about it: who may call it, whether the request deadline covers it, whether the WAF reads
// its body, and which configuration mounts it. The auth posture test, the deadline classification test, the
// WAF body-skip test and the route index in docs/api.md all read these rows, and the request-deadline exempt
// table below is derived from them, so a new REST route needs one row here and nothing else.
//
// This table does not enforce anything at request time except the deadline exemption: authorisation still
// runs in each route's own middleware, and the tests prove it matches the declaration.

// RouteAuth is who may call a route.
type RouteAuth string

const (
	// AuthPublic answers without a bearer token; the row carries the reason it may.
	AuthPublic RouteAuth = "public"
	// AuthSession needs an authenticated account (a session or an API token); a route may add a permission
	// check of its own on top.
	AuthSession RouteAuth = "session"
	// AuthAdmin needs the admin panel's perimeter or the Administrator permission: an ordinary member's
	// session is refused with 403.
	AuthAdmin RouteAuth = "admin"
)

// RouteDeadline says whether the REST request deadline covers a route.
type RouteDeadline string

const (
	// DeadlineBound routes run under restRequestDeadline.
	DeadlineBound RouteDeadline = "bound"
	// DeadlineExempt routes stream, hold a connection open or are deliberately long-running; the row says why.
	DeadlineExempt RouteDeadline = "exempt"
)

// RouteWAFBody says whether the request-body rules of the WAF read a route's body.
type RouteWAFBody string

const (
	// WAFInspect routes have their body scanned.
	WAFInspect RouteWAFBody = "inspect"
	// WAFSkip routes have body access switched off in waf.go and waf_crs.go; the row says why.
	WAFSkip RouteWAFBody = "skip"
)

// Optional families: the configuration or build that mounts a route. A row with none is mounted by the
// default router.
const (
	optStorage       = "storage"        // file storage is wired (upload directory)
	optVoice         = "voice"          // LiveKit is configured
	optLinkPreviews  = "link_previews"  // the runtime carries a link preview store
	optBrowserClient = "browser_client" // server.browser_client_enabled
	optLogBuffer     = "log_buffer"     // the admin API was handed a log ring buffer
	optOtel          = "otel"           // -tags otel with telemetry exporter = prometheus
)

// RouteFact is one declaration row. Key is "METHOD /pattern" exactly as chi.Walk reports it, or "* /prefix/*"
// for a mounted handler that answers every method (see RouteKey).
type RouteFact struct {
	Key            string
	Auth           RouteAuth
	AuthReason     string // required for AuthPublic
	Deadline       RouteDeadline
	DeadlineReason string // required for DeadlineExempt
	WAFBody        RouteWAFBody
	WAFReason      string // required for WAFSkip
	Optional       string // "" or one of routeOptionalFamilies

	// deadlineMatch, when set, replaces the pattern-derived exempt regexp (matched against the escaped path)
	// and deadlineMethod the method ("" is any), for a family whose exemption is wider or stricter than its
	// route pattern.
	deadlineMatch, deadlineMethod string
}

// routeOptionalFamilies is the vocabulary of RouteFact.Optional.
func routeOptionalFamilies() []string {
	return []string{optStorage, optVoice, optLinkPreviews, optBrowserClient, optLogBuffer, optOtel}
}

func newRouteFact(key string, auth RouteAuth) *RouteFact {
	return &RouteFact{Key: key, Auth: auth, Deadline: DeadlineBound, WAFBody: WAFInspect}
}

func sessionRoute(key string) *RouteFact { return newRouteFact(key, AuthSession) }
func adminRoute(key string) *RouteFact   { return newRouteFact(key, AuthAdmin) }

func publicRoute(key, reason string) *RouteFact {
	f := newRouteFact(key, AuthPublic)
	f.AuthReason = reason
	return f
}

func (f *RouteFact) exempt(reason string) *RouteFact {
	f.Deadline, f.DeadlineReason = DeadlineExempt, reason
	return f
}

// exemptMatching is exempt with an explicit method ("" for any) and path regexp, so the request deadline
// treats exactly the paths it always did: a family broader than the one walked pattern, or an id that must be
// numeric.
func (f *RouteFact) exemptMatching(reason, method, rx string) *RouteFact {
	f.deadlineMethod, f.deadlineMatch = method, rx
	return f.exempt(reason)
}

func (f *RouteFact) skipWAF(reason string) *RouteFact {
	f.WAFBody, f.WAFReason = WAFSkip, reason
	return f
}

func (f *RouteFact) optional(family string) *RouteFact {
	f.Optional = family
	return f
}

// RouteKey is the key of a walked route: a mounted handler that answers every method collapses to
// "* /prefix/*", anything else is "METHOD /pattern".
func RouteKey(method, pattern string) string {
	if strings.HasSuffix(pattern, "/*") {
		return "* " + pattern
	}
	return method + " " + pattern
}

// routeFacts is the whole declaration, one slice per area.
var routeFacts = concatRouteFacts(publicRouteFacts, adminRouteFacts, memberRouteFacts)

func concatRouteFacts(parts ...[]*RouteFact) []*RouteFact {
	var out []*RouteFact
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

// RouteFacts returns a copy of every declared row.
func RouteFacts() []RouteFact {
	out := make([]RouteFact, len(routeFacts))
	for i := range routeFacts {
		out[i] = *routeFacts[i]
	}
	return out
}

// RouteFactFor returns the row for a RouteKey.
func RouteFactFor(key string) (RouteFact, bool) {
	for i := range routeFacts {
		if routeFacts[i].Key == key {
			return *routeFacts[i], true
		}
	}
	return RouteFact{}, false
}

var routeParam = regexp.MustCompile(`\{[^}/]*\}`)

// routeFactPath turns a row's path into the anchored regexp the request deadline matches against the escaped
// request path: a {param} is one segment and a trailing /* is any remainder.
func routeFactPath(path string) *regexp.Regexp {
	rest, wild := strings.CutSuffix(path, "*")
	var b strings.Builder
	b.WriteString("^")
	last := 0
	for _, loc := range routeParam.FindAllStringIndex(rest, -1) {
		b.WriteString(regexp.QuoteMeta(rest[last:loc[0]]))
		b.WriteString("[^/]+")
		last = loc[1]
	}
	b.WriteString(regexp.QuoteMeta(rest[last:]))
	if wild {
		b.WriteString(".*")
	} else {
		b.WriteString("$")
	}
	return regexp.MustCompile(b.String())
}

// deriveRequestDeadlineExempt builds the deadline's exempt table from the rows that declare DeadlineExempt.
func deriveRequestDeadlineExempt(facts []*RouteFact) []requestDeadlineExemption {
	var out []requestDeadlineExemption
	for _, f := range facts {
		if f.Deadline != DeadlineExempt {
			continue
		}
		method, path, _ := strings.Cut(f.Key, " ")
		if method == "*" {
			method = ""
		}
		re := routeFactPath(path)
		if f.deadlineMatch != "" {
			method, re = f.deadlineMethod, regexp.MustCompile(f.deadlineMatch)
		}
		out = append(out, requestDeadlineExemption{method: method, path: re, reason: f.DeadlineReason})
	}
	return out
}
