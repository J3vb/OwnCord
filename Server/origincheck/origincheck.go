// Package origincheck is the one place the server decides whether a browser
// Origin header may reach an endpoint: the chat WebSocket, the LiveKit
// signalling proxy, first-run setup and the CORS reflection on file
// downloads. Standard library only.
//
// Every comparison is literal and case-insensitive. A configured origin is
// never treated as a glob, so an IPv6 origin such as "https://[::1]:8443"
// matches itself.
package origincheck

import (
	"net/http"
	"net/url"
	"strings"
)

// firstPartyOrigins are the fixed webview origins of the desktop client
// (tauri.localhost on WebView2, tauri:// on WKWebView and WebKitGTK). A remote
// website cannot present them, so admitting them does not widen what a page
// on another site can reach.
var firstPartyOrigins = [...]string{
	"http://tauri.localhost",
	"https://tauri.localhost",
	"tauri://localhost",
}

// StripDefaultPort removes a trailing ":443" (https) or ":80" (http) so an
// explicit default port and its RFC 6454 equivalent compare equal; a reverse
// proxy may normalize one side of an origin/host comparison but not the other.
func StripDefaultPort(scheme, host string) string {
	switch strings.ToLower(scheme) {
	case "https":
		return strings.TrimSuffix(host, ":443")
	case "http":
		return strings.TrimSuffix(host, ":80")
	default:
		return host
	}
}

// IsSameOrigin reports whether origin names host, the Host the request was
// addressed to. The scheme is not compared, because a TLS-terminating proxy
// hides the external one; it only decides which default port is dropped from
// both sides. An origin without a scheme or host, or an empty host, never
// matches.
func IsSameOrigin(origin, host string) bool {
	if host == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return false
	}
	return strings.EqualFold(StripDefaultPort(u.Scheme, u.Host), StripDefaultPort(u.Scheme, host))
}

// MatchesAllowlist reports whether a non-empty origin is admitted without
// reference to the request: one of the desktop client's webview origins when
// allowFirstParty is set, "*" anywhere in allowedOrigins, or an entry equal to
// origin ignoring case. An empty allowedOrigins admits nothing else.
func MatchesAllowlist(origin string, allowedOrigins []string, allowFirstParty bool) bool {
	if origin == "" {
		return false
	}
	if allowFirstParty {
		for _, fp := range firstPartyOrigins {
			if strings.EqualFold(origin, fp) {
				return true
			}
		}
	}
	for _, pattern := range allowedOrigins {
		if pattern == "*" || strings.EqualFold(origin, pattern) {
			return true
		}
	}
	return false
}

// IsAllowed reports whether r's Origin may reach the endpoint. No Origin
// (a non-browser client) passes, as does a same-origin request; anything else
// must satisfy MatchesAllowlist.
func IsAllowed(r *http.Request, allowedOrigins []string, allowFirstParty bool) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if IsSameOrigin(origin, r.Host) {
		return true
	}
	return MatchesAllowlist(origin, allowedOrigins, allowFirstParty)
}
