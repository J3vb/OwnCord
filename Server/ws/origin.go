package ws

import (
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/coder/websocket"

	"github.com/J3vb/OwnCord/Server/origincheck"
)

// acceptOptions is what ServeWS hands websocket.Accept. Accept's own origin
// check is skipped because originAllowed has already decided the request with
// the server's shared rule; Accept's check compares configured origins as
// path globs, which would refuse a bracketed IPv6 origin the shared rule
// admits.
var acceptOptions = &websocket.AcceptOptions{InsecureSkipVerify: true}

// logOriginPolicy records, once at construction, how ServeWS will treat
// cross-origin browsers, and names each allowed_origins entry that can never
// match because origins compare literally: a pattern with "*" in it, or an
// entry without a scheme.
func logOriginPolicy(allowedOrigins []string) {
	for _, entry := range allowedOrigins {
		if entry != "*" && (strings.Contains(entry, "*") || !strings.Contains(entry, "://")) {
			slog.Warn("ws: allowed_origins entry is not a literal origin and matches nothing (list each full scheme://host[:port] origin, or \"*\")",
				"entry", entry)
		}
	}
	switch {
	case len(allowedOrigins) == 0:
		slog.Info("ws: no allowed_origins configured — denying cross-origin connections (safe default)")
	case slices.Contains(allowedOrigins, "*"):
		slog.Warn("ws: allowed_origins contains wildcard '*' — accepting connections from ANY origin (insecure)")
	}
}

// originAllowed reports whether r may upgrade. No Origin (the desktop
// client's Rust proxy sends none), a same-origin page, the desktop webview's
// fixed origins and an allowed_origins entry pass; "*" admits any origin and
// an empty list denies every other cross-origin page.
func originAllowed(r *http.Request, allowedOrigins []string) bool {
	return origincheck.IsAllowed(r, allowedOrigins, true)
}
