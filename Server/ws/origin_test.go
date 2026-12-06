package ws_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/ws"
)

// originServer is a running hub behind ServeWS with the given allowed_origins.
func originServer(t *testing.T, allowedOrigins []string) string {
	t.Helper()
	hub := newTestHubDeps(t, openServeTestDB(t), auth.NewRateLimiter(), nil)
	go hub.Run()
	t.Cleanup(hub.Stop)
	srv := httptest.NewServer(ws.ServeWS(hub, allowedOrigins, 0))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws"
}

// dialStatus opens a real upgrade with the given Host and Origin (either may be
// empty) and returns the handshake's HTTP status: 101 on success.
func dialStatus(t *testing.T, url, host, origin string) int {
	t.Helper()
	opts := &websocket.DialOptions{Host: host, HTTPHeader: http.Header{}}
	if origin != "" {
		opts.HTTPHeader.Set("Origin", origin)
	}
	conn, resp, err := websocket.Dial(testCtx(t, 10*time.Second), url, opts)
	if resp != nil && resp.Body != nil {
		defer resp.Body.Close() //nolint:errcheck // best-effort close in test
	}
	if err == nil {
		conn.Close(websocket.StatusNormalClosure, "") //nolint:errcheck // best-effort close in test
		return http.StatusSwitchingProtocols
	}
	if resp == nil {
		t.Fatalf("dial %s (Host=%q, Origin=%q) failed without a response: %v", url, host, origin, err)
	}
	return resp.StatusCode
}

func TestServeWS_OriginPolicy(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		allowed []string
		host    string
		origin  string
		want    int
	}{
		{"no Origin (desktop Rust proxy)", nil, "", "", http.StatusSwitchingProtocols},
		{"same origin on an empty allowlist", nil, "chat.example.com:8443", "https://chat.example.com:8443", http.StatusSwitchingProtocols},
		{"same origin behind a proxy keeping :443 in Host", nil, "chat.example.com:443", "https://chat.example.com", http.StatusSwitchingProtocols},
		{"cross origin on an empty allowlist", nil, "chat.example.com", "https://evil.example", http.StatusForbidden},
		{"desktop webview tauri:// origin", nil, "chat.example.com", "tauri://localhost", http.StatusSwitchingProtocols},
		{"desktop webview WebView2 origin", nil, "chat.example.com", "http://tauri.localhost", http.StatusSwitchingProtocols},
		{"configured IPv6 origin", []string{"https://[::1]:8443"}, "chat.example.com", "https://[::1]:8443", http.StatusSwitchingProtocols},
		{"IPv6 origin on another port", []string{"https://[::1]:8443"}, "chat.example.com", "https://[::1]:9443", http.StatusForbidden},
		{"configured origin", []string{"https://app.example"}, "chat.example.com", "https://app.example", http.StatusSwitchingProtocols},
		{"configured origins are not globs", []string{"https://*.example"}, "chat.example.com", "https://app.example", http.StatusForbidden},
		{"wildcard admits any origin", []string{"*"}, "chat.example.com", "https://anywhere.example", http.StatusSwitchingProtocols},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			url := originServer(t, tt.allowed)
			if got := dialStatus(t, url, tt.host, tt.origin); got != tt.want {
				t.Errorf("upgrade (Host=%q, Origin=%q, allowed=%v) = %d, want %d", tt.host, tt.origin, tt.allowed, got, tt.want)
			}
		})
	}
}
