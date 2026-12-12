package ws

import (
	"log/slog"
	"strings"
	"testing"
)

// An allowed_origins entry that is a pattern or has no scheme can never match
// a literal comparison, so construction names each one; "*" and full origins
// pass silently. Not parallel: it swaps the default logger.
//
//nolint:paralleltest // swaps the default logger
func TestLogOriginPolicy_WarnsForEntriesThatMatchNothing(t *testing.T) {
	logged := new(lockedBuffer)
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(logged, &slog.HandlerOptions{Level: slog.LevelWarn})))

	logOriginPolicy([]string{"https://chat.example.com", "https://*.example.com", "chat.example.com", "https://[::1]:8443"})
	out := logged.String()
	if n := strings.Count(out, "is not a literal origin"); n != 2 {
		t.Fatalf("logged %d unmatchable-entry warnings, want 2:\n%s", n, out)
	}
	for _, entry := range []string{"entry=https://*.example.com", "entry=chat.example.com"} {
		if !strings.Contains(out, entry) {
			t.Errorf("warnings do not name %s:\n%s", entry, out)
		}
	}

	logged.Reset()
	logOriginPolicy([]string{"*"})
	if again := logged.String(); strings.Contains(again, "is not a literal origin") {
		t.Errorf("a lone \"*\" was reported as unmatchable:\n%s", again)
	}
}
