package api

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/ws"
)

// --- isWebSocketUpgrade tests ---

func TestIsWebSocketUpgrade_ValidUpgrade(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/livekit/", nil)
	r.Header.Set("Connection", "Upgrade")
	r.Header.Set("Upgrade", "websocket")
	if !isWebSocketUpgrade(r) {
		t.Error("expected true for valid WebSocket upgrade")
	}
}

func TestIsWebSocketUpgrade_CaseInsensitive(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/livekit/", nil)
	r.Header.Set("Connection", "upgrade")
	r.Header.Set("Upgrade", "WebSocket")
	if !isWebSocketUpgrade(r) {
		t.Error("expected true for case-insensitive upgrade headers")
	}
}

func TestIsWebSocketUpgrade_MissingConnectionHeader(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/livekit/", nil)
	r.Header.Set("Upgrade", "websocket")
	if isWebSocketUpgrade(r) {
		t.Error("expected false when Connection header is missing")
	}
}

func TestIsWebSocketUpgrade_MissingUpgradeHeader(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/livekit/", nil)
	r.Header.Set("Connection", "Upgrade")
	if isWebSocketUpgrade(r) {
		t.Error("expected false when Upgrade header is missing")
	}
}

func TestIsWebSocketUpgrade_NonWebsocketUpgrade(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/livekit/", nil)
	r.Header.Set("Connection", "Upgrade")
	r.Header.Set("Upgrade", "h2c")
	if isWebSocketUpgrade(r) {
		t.Error("expected false for non-websocket upgrade")
	}
}

func TestIsWebSocketUpgrade_ConnectionKeepAlive(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/livekit/", nil)
	r.Header.Set("Connection", "keep-alive")
	r.Header.Set("Upgrade", "websocket")
	if isWebSocketUpgrade(r) {
		t.Error("expected false when Connection is keep-alive")
	}
}

// --- NewLiveKitProxy HTTP routing tests ---

func TestLiveKitProxy_BlocksAdminPath(t *testing.T) {
	t.Parallel()
	proxy := NewLiveKitProxy("http://localhost:7880", []string{"*"}, AdmitAllVoiceSessionsForTest)
	r := httptest.NewRequest("GET", "/admin/dashboard", nil)
	w := serveRequest(proxy, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403 for /admin path, got %d", w.Code)
	}
}

func TestLiveKitProxy_BlocksMetricsPath(t *testing.T) {
	t.Parallel()
	proxy := NewLiveKitProxy("http://localhost:7880", []string{"*"}, AdmitAllVoiceSessionsForTest)
	r := httptest.NewRequest("GET", "/metrics", nil)
	w := serveRequest(proxy, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403 for /metrics path, got %d", w.Code)
	}
}

func TestLiveKitProxy_BlocksDebugPath(t *testing.T) {
	t.Parallel()
	proxy := NewLiveKitProxy("http://localhost:7880", []string{"*"}, AdmitAllVoiceSessionsForTest)
	r := httptest.NewRequest("GET", "/debug/pprof", nil)
	w := serveRequest(proxy, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403 for /debug path, got %d", w.Code)
	}
}

func TestLiveKitProxy_BlocksTwirpPath(t *testing.T) {
	t.Parallel()
	proxy := NewLiveKitProxy("http://localhost:7880", []string{"*"}, AdmitAllVoiceSessionsForTest)
	r := httptest.NewRequest("POST", "/twirp/livekit.RoomService/ListRooms", nil)
	w := serveRequest(proxy, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403 for /twirp path, got %d", w.Code)
	}
}

// A plain GET on a signalling path reaches LiveKit with the issued credential
// in place of the client's.
func TestLiveKitProxy_ForwardsSignalPathWithIssuedCredential(t *testing.T) {
	t.Parallel()
	var gotAuthz, gotQuery string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuthz, gotQuery = r.Header.Get("Authorization"), r.URL.RawQuery
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("OK"))
	}))
	defer backend.Close()

	proxy := NewLiveKitProxy(backend.URL, []string{"*"}, AdmitAllVoiceSessionsForTest)
	r := httptest.NewRequest("GET", "/rtc/validate?access_token=client&sdk=js", nil)
	w := serveRequest(proxy, r)
	if w.Code != http.StatusOK {
		t.Errorf("expected 200 for a signalling path, got %d", w.Code)
	}
	if want := "Bearer " + IssuedCredentialForTest; gotAuthz != want || gotQuery != "sdk=js" {
		t.Errorf("backend saw Authorization %q and query %q, want %q and %q", gotAuthz, gotQuery, want, "sdk=js")
	}
}

func TestLiveKitProxy_BlocksCrossOriginHTTP(t *testing.T) {
	t.Parallel()
	proxy := NewLiveKitProxy("http://localhost:7880", []string{"https://myapp.com"}, AdmitAllVoiceSessionsForTest)
	r := httptest.NewRequest("GET", "/rtc", nil)
	r.Header.Set("Origin", "https://evil.com")
	w := serveRequest(proxy, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("expected 403 for cross-origin HTTP, got %d", w.Code)
	}
}

// A configured origin passes; the desktop client's webview, which issues
// LiveKit validate requests directly (not via its Origin-stripping Rust proxy),
// passes even on the default empty allowlist; a lookalike or foreign origin
// does not.
func TestLiveKitProxy_OriginGateHTTP(t *testing.T) {
	t.Parallel()
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("OK")) // an empty answer can be cut off, see plainBackend
	}))
	defer backend.Close()

	configured := NewLiveKitProxy(backend.URL, []string{"https://myapp.com"}, AdmitAllVoiceSessionsForTest)
	unconfigured := NewLiveKitProxy(backend.URL, nil, AdmitAllVoiceSessionsForTest)
	for _, tc := range []struct {
		proxy  http.Handler
		origin string
		want   int
	}{
		{configured, "https://myapp.com", http.StatusOK},
		{unconfigured, "tauri://localhost", http.StatusOK},
		{unconfigured, "http://tauri.localhost", http.StatusOK},
		{unconfigured, "https://tauri.localhost", http.StatusOK},
		{unconfigured, "http://tauri.localhost.evil.com", http.StatusForbidden},
		{unconfigured, "https://cross.example.net", http.StatusForbidden},
	} {
		r := httptest.NewRequest("GET", "/rtc/validate?access_token=client", nil)
		r.Header.Set("Origin", tc.origin)
		if w := serveRequest(tc.proxy, r); w.Code != tc.want {
			t.Errorf("Origin %q: status %d, want %d", tc.origin, w.Code, tc.want)
		}
	}
}

// Only the four signalling paths are forwarded, matched exactly and as a GET,
// the session paths only as a WebSocket and the validate paths never as one;
// everything else LiveKit serves on the same port is refused before the gate
// or the backend is asked, with a 403 (the SDK reads a 404 as "not this
// signalling version").
func TestLiveKitProxy_ForwardsOnlySignalPaths(t *testing.T) {
	t.Parallel()
	var backendHits, gateCalls int
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		backendHits++
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("OK")) // an empty answer can be cut off, see plainBackend
	}))
	defer backend.Close()
	gate := func(ctx context.Context, presented string) (ws.VoiceSessionTicket, error) {
		gateCalls++
		return AdmitAllVoiceSessionsForTest(ctx, presented)
	}
	proxy := NewLiveKitProxy(backend.URL, []string{"*"}, gate)

	for _, tc := range []struct {
		method, path string
		upgrade      bool
	}{
		{"GET", "/", false},
		{"GET", "/user-metrics", false},
		{"GET", "/agent", true},
		{"POST", "/whip/v1", false},
		{"GET", "/rtc/", false},
		{"GET", "/rtc", false},
		{"GET", "/rtc/v1", false},
		{"GET", "/rtc/v1/validate", true},
		{"GET", "/RTC", true},
		{"GET", "/rtc/v2", true},
		{"GET", "/rtc/validate/extra", false},
		{"POST", "/rtc/validate", false},
		{"GET", "/rtc/validate", true},
	} {
		r := httptest.NewRequest(tc.method, tc.path+"?access_token=client", nil)
		if tc.upgrade {
			r.Header.Set("Connection", "Upgrade")
			r.Header.Set("Upgrade", "websocket")
		}
		if w := serveRequest(proxy, r); w.Code != http.StatusForbidden {
			t.Errorf("%s %s (upgrade=%v): status %d, want 403", tc.method, tc.path, tc.upgrade, w.Code)
		}
	}
	if backendHits != 0 || gateCalls != 0 {
		t.Errorf("refused paths reached the backend %d times and the gate %d times, want 0 and 0", backendHits, gateCalls)
	}

	for _, path := range []string{"/rtc/validate", "/rtc/v1/validate"} {
		if w := serveRequest(proxy, httptest.NewRequest("GET", path+"?access_token=client", nil)); w.Code != http.StatusOK {
			t.Errorf("GET %s: status %d, want 200", path, w.Code)
		}
	}
	if backendHits != 2 || gateCalls != 2 {
		t.Errorf("signalling paths reached the backend %d times and the gate %d times, want 2 and 2", backendHits, gateCalls)
	}
}

// TestProxyWebSocket_DialFailureDoesNotLogAccessToken locks the credential out
// of the log stream: websocket.Dial wraps a *url.Error carrying the full
// backend URL, so a dial failure (LiveKit down, restarting, refused) used to
// print the caller's live room-join JWT at Warn level — replayable inside its
// 5-minute TTL by anyone reading stdout or the admin panel's log ring buffer.
func TestProxyWebSocket_DialFailureDoesNotLogAccessToken(t *testing.T) {
	const token = "eyJhbGciOiJIUzI1NiJ9.SECRET-LIVEKIT-JWT-PAYLOAD.c2lnbmF0dXJl"
	// The native (Rust SDK) client sends its token as a header instead.
	const headerToken = "eyJhbGciOiJIUzI1NiJ9.SECRET-HEADER-JWT-PAYLOAD.c2lnbmF0dXJl"

	var logs bytes.Buffer
	captureDebugLogs(t, &logs)

	// Port 1 on loopback refuses connections, which is the exact branch where
	// the wrapped *url.Error carries the query string.
	const issued = "eyJhbGciOiJIUzI1NiJ9.SECRET-ISSUED-JWT-PAYLOAD.c2lnbmF0dXJl"
	gate := func(context.Context, string) (ws.VoiceSessionTicket, error) {
		return ws.VoiceSessionTicket{Token: issued, Confirm: func(context.Context) error { return nil }}, nil
	}
	proxy := NewLiveKitProxy("http://127.0.0.1:1", []string{"*"}, gate)
	r := httptest.NewRequest("GET", "/rtc?access_token="+token, nil)
	r.Header.Set("Connection", "Upgrade")
	r.Header.Set("Upgrade", "websocket")
	r.Header.Set("Authorization", "Bearer "+headerToken)
	w := serveRequest(proxy, r)

	if w.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 when the backend refuses the dial, got %d", w.Code)
	}
	out := logs.String()
	if out == "" {
		t.Fatal("expected the dial failure to be logged at all")
	}
	if strings.Contains(out, token) {
		t.Fatalf("the LiveKit access token leaked into the log stream:\n%s", out)
	}
	// Future-proofing: coder/websocket's dial errors omit request headers
	// today, so this holds even without the proxy's Authorization scrub.
	if strings.Contains(out, headerToken) {
		t.Fatalf("the Authorization token leaked into the log stream:\n%s", out)
	}
	if strings.Contains(out, issued) {
		t.Fatalf("the issued credential leaked into the log stream:\n%s", out)
	}
	if !strings.Contains(out, "backend dial failed") {
		t.Errorf("the failure must still be diagnosable, got:\n%s", out)
	}
}

func TestLiveKitProxy_InvalidURL_FallsBackToLocalhost(t *testing.T) {
	t.Parallel()
	// Should not panic with invalid URL
	proxy := NewLiveKitProxy("://invalid", []string{"*"}, AdmitAllVoiceSessionsForTest)
	r := httptest.NewRequest("GET", "/rtc/validate?access_token=client", nil)
	w := httptest.NewRecorder()
	// This will fail to connect to localhost:7880, but should not panic
	proxy.ServeHTTP(w, r)
	// We expect a 502 or similar because localhost:7880 isn't running
	if w.Code == http.StatusOK {
		t.Error("expected non-200 for invalid backend URL fallback")
	}
}
