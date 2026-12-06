package origincheck_test

import (
	"net/http/httptest"
	"testing"

	"github.com/J3vb/OwnCord/Server/origincheck"
)

func TestStripDefaultPort(t *testing.T) {
	t.Parallel()
	tests := []struct{ scheme, host, want string }{
		{"https", "chat.example:443", "chat.example"},
		{"https", "chat.example:80", "chat.example:80"},
		{"http", "chat.example:80", "chat.example"},
		{"http", "chat.example:443", "chat.example:443"},
		{"https", "[::1]:443", "[::1]"},
		{"tauri", "localhost:443", "localhost:443"},
		{"https", "chat.example:8443", "chat.example:8443"},
	}
	for _, tt := range tests {
		if got := origincheck.StripDefaultPort(tt.scheme, tt.host); got != tt.want {
			t.Errorf("StripDefaultPort(%q, %q) = %q, want %q", tt.scheme, tt.host, got, tt.want)
		}
	}
}

// Only an Origin naming this exact host:port may pass as same-origin; it is
// what lets a page served by this server through on an empty allowlist.
func TestIsSameOrigin(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		origin string
		host   string
		want   bool
	}{
		{"admin panel on the default port", "https://localhost:8443", "localhost:8443", true},
		{"host comparison is case-insensitive", "https://LocalHost:8443", "localhost:8443", true},
		{"plain http against a proxied host", "http://chat.example", "chat.example", true},
		{"proxy Host keeps :443", "https://chat.example.com", "chat.example.com:443", true},
		{"Origin keeps :443, proxy Host drops it", "https://chat.example.com:443", "chat.example.com", true},
		{"proxy Host keeps :80 for http", "http://chat.example.com", "chat.example.com:80", true},
		{"https origin is not stripped of :80", "https://chat.example.com", "chat.example.com:80", false},
		{"bracketed IPv6 host", "https://[::1]:8443", "[::1]:8443", true},
		{"a different host", "https://evil.example", "localhost:8443", false},
		{"a different port", "https://localhost:9999", "localhost:8443", false},
		{"loopback by IP is not loopback by name", "https://127.0.0.1:8443", "localhost:8443", false},
		{"a suffix of the host", "https://evil-localhost:8443", "localhost:8443", false},
		{"schemeless origin", "//localhost:8443", "localhost:8443", false},
		{"opaque origin (sandboxed iframe)", "null", "localhost:8443", false},
		{"empty origin", "", "localhost:8443", false},
		{"empty host", "https://localhost:8443", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := origincheck.IsSameOrigin(tt.origin, tt.host); got != tt.want {
				t.Errorf("IsSameOrigin(%q, %q) = %v, want %v", tt.origin, tt.host, got, tt.want)
			}
		})
	}
}

func TestMatchesAllowlist(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		origin     string
		allowed    []string
		firstParty bool
		want       bool
	}{
		{"empty allowlist denies", "https://app.example", nil, false, false},
		{"empty origin never matches", "", []string{"*"}, true, false},
		{"exact match", "https://app.example", []string{"https://app.example"}, false, true},
		{"case-insensitive", "HTTPS://APP.example", []string{"https://app.example"}, false, true},
		{"wildcard allows anything", "https://anywhere.example", []string{"*"}, false, true},
		{"wildcard anywhere in the list", "https://anywhere.example", []string{"https://app.example", "*"}, false, true},
		{"non-matching origin", "https://evil.example", []string{"https://app.example"}, false, false},
		{"any list entry", "https://second.example", []string{"https://first.example", "https://second.example"}, false, true},
		{"suffix is not a match", "https://evil-app.example", []string{"https://app.example"}, false, false},
		{"prefix is not a match", "https://app.example.evil.test", []string{"https://app.example"}, false, false},
		{"scheme must match", "http://app.example", []string{"https://app.example"}, false, false},
		{"bracketed IPv6 matches literally", "https://[::1]:8443", []string{"https://[::1]:8443"}, false, true},
		{"bracketed IPv6 other port", "https://[::1]:9443", []string{"https://[::1]:8443"}, false, false},
		{"entries are not globs", "https://a.example", []string{"https://*.example"}, false, false},
		{"tauri origin with first party", "tauri://localhost", nil, true, true},
		{"WebView2 http origin with first party", "http://tauri.localhost", nil, true, true},
		{"WebView2 https origin with first party", "https://tauri.localhost", nil, true, true},
		{"first party is case-insensitive", "HTTP://TAURI.LOCALHOST", nil, true, true},
		{"tauri origin without first party", "tauri://localhost", nil, false, false},
		{"lookalike suffix", "http://tauri.localhost.evil.com", nil, true, false},
		{"lookalike prefix", "http://eviltauri.localhost", nil, true, false},
		{"first-party host on another port", "http://tauri.localhost:8080", nil, true, false},
		{"tauri scheme, other host", "tauri://evil", nil, true, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := origincheck.MatchesAllowlist(tt.origin, tt.allowed, tt.firstParty); got != tt.want {
				t.Errorf("MatchesAllowlist(%q, %v, %v) = %v, want %v", tt.origin, tt.allowed, tt.firstParty, got, tt.want)
			}
		})
	}
}

func TestIsAllowed(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		host    string
		origin  string
		allowed []string
		want    bool
	}{
		{"no Origin is a non-browser client", "chat.example", "", nil, true},
		{"same origin on an empty allowlist", "192.168.0.125:8443", "https://192.168.0.125:8443", nil, true},
		{"same origin behind a proxy keeping :443", "chat.example.com:443", "https://chat.example.com", nil, true},
		{"same host, other port", "192.168.0.125:8443", "https://192.168.0.125:9999", nil, false},
		{"cross origin on an empty allowlist", "chat.example", "https://cross.example.net", []string{}, false},
		{"cross origin in the allowlist", "chat.example", "https://app.example.net", []string{"https://app.example.net"}, true},
		{"IPv6 origin in the allowlist", "chat.example", "https://[::1]:8443", []string{"https://[::1]:8443"}, true},
		{"IPv6 origin on another port", "chat.example", "https://[::1]:9443", []string{"https://[::1]:8443"}, false},
		{"desktop webview origin", "chat.example", "tauri://localhost", nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			r := httptest.NewRequest("GET", "/", nil)
			r.Host = tt.host
			if tt.origin != "" {
				r.Header.Set("Origin", tt.origin)
			}
			if got := origincheck.IsAllowed(r, tt.allowed, true); got != tt.want {
				t.Errorf("IsAllowed(Host=%q, Origin=%q, %v) = %v, want %v", tt.host, tt.origin, tt.allowed, got, tt.want)
			}
		})
	}
}
