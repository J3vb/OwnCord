package admin_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

// The setup endpoint creates the server owner, so its Origin gate is pinned at
// the handler: same-origin (including a reverse proxy that keeps :443 in Host)
// and allowed_origins entries get through, while the desktop webview origins
// are not admitted here because setup is driven from the admin panel.
func TestSetup_OriginGate(t *testing.T) {
	tests := []struct {
		name    string
		host    string
		origin  string
		allowed []string
		want    int
	}{
		{"no Origin (non-browser client)", "chat.example.com", "", nil, http.StatusCreated},
		{"cross-origin page on an empty allowlist", "chat.example.com", "https://evil.example", nil, http.StatusForbidden},
		{"allowlisted origin", "chat.example.com", "https://app.example", []string{"https://app.example"}, http.StatusCreated},
		{"same origin behind a proxy keeping :443 in Host", "chat.example.com:443", "https://chat.example.com", nil, http.StatusCreated},
		{"same origin with :443 in Origin only", "chat.example.com", "https://chat.example.com:443", nil, http.StatusCreated},
		{"configured IPv6 origin", "chat.example.com", "https://[::1]:8443", []string{"https://[::1]:8443"}, http.StatusCreated},
		{"IPv6 origin on another port", "chat.example.com", "https://[::1]:9443", []string{"https://[::1]:8443"}, http.StatusForbidden},
		{"wildcard", "chat.example.com", "https://anywhere.example", []string{"*"}, http.StatusCreated},
		{"desktop webview origin is not first-party here", "chat.example.com", "tauri://localhost", nil, http.StatusForbidden},
		{"same host, different port", "chat.example.com:8443", "https://chat.example.com:9443", nil, http.StatusForbidden},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			database := testdb.Open(t)
			handler := admin.NewAdminAPI(database, "1.0.0", nil, nil, nil, tt.allowed, newTestServices(database))

			req := httptest.NewRequest(http.MethodPost, "/setup", strings.NewReader(`{"username":"owner","password":"correct-horse"}`))
			req.Host, req.Header["Content-Type"] = tt.host, []string{"application/json"}
			if tt.origin != "" {
				req.Header["Origin"] = []string{tt.origin}
			}
			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, req)

			requireStatus(t, rr, tt.want)
			count, err := database.UserCount(context.Background())
			if err != nil {
				t.Fatalf("UserCount: %v", err)
			}
			wantUsers := int64(0)
			if tt.want == http.StatusCreated {
				wantUsers = 1
			}
			if count != wantUsers {
				t.Errorf("user count = %d, want %d", count, wantUsers)
			}
		})
	}
}
