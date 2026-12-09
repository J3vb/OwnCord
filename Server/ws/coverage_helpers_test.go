package ws_test

// coverage_helpers_test.go holds the shared schema, hub constructors, and
// drain/seed helpers used by the coverage_* test files (split from the former
// coverage_boost_test.go, which added tests for low-coverage functions).

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/ws"
)

// ─── schema with voice_states + audit_log for coverage tests ──────────────────

var coverageSchema = append(hubTestSchema, []byte(`
CREATE TABLE IF NOT EXISTS voice_states (
    user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    channel_id  INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    muted       INTEGER NOT NULL DEFAULT 0,
    deafened    INTEGER NOT NULL DEFAULT 0,
    speaking    INTEGER NOT NULL DEFAULT 0,
    camera      INTEGER NOT NULL DEFAULT 0,
    screenshare INTEGER NOT NULL DEFAULT 0,
    server_muted    INTEGER NOT NULL DEFAULT 0,
    server_muted_by INTEGER,
    server_deafened INTEGER NOT NULL DEFAULT 0,
    joined_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS voice_channel_sessions (
    channel_id INTEGER PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    started_at TEXT    NOT NULL,
    status     TEXT    NOT NULL DEFAULT '',
    status_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    rev        INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_voice_states_channel_cov ON voice_states(channel_id);

CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id    INTEGER NOT NULL REFERENCES users(id),
    action      TEXT    NOT NULL,
    target_type TEXT    NOT NULL DEFAULT '',
    target_id   INTEGER NOT NULL DEFAULT 0,
    detail      TEXT    NOT NULL DEFAULT '',
    subject_token TEXT,
    actor_token TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attachments (
    id          TEXT    PRIMARY KEY,
    message_id  INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    uploader_id INTEGER REFERENCES users(id),
    filename    TEXT    NOT NULL,
    stored_as   TEXT    NOT NULL,
    mime_type   TEXT    NOT NULL,
    size        INTEGER NOT NULL,
    uploaded_at TEXT    NOT NULL DEFAULT (datetime('now')),
    width       INTEGER,
    height      INTEGER,
    duration_ms INTEGER,
    waveform    TEXT
);

`)...)

func openCoverageDB(t *testing.T) *db.DB {
	t.Helper()
	return openSchemaDB(t, coverageSchema)
}

func newCoverageHub(t *testing.T) (*ws.Hub, *db.DB) {
	t.Helper()
	database := openCoverageDB(t)
	limiter := auth.NewRateLimiter()
	st := database
	svc := service.New(st, limiter)

	// A test LiveKit client so voice_join passes the livekit!=nil guard and
	// the externally-managed reachability probe (voice_join.go).
	lk := healthyLiveKitClient(t)
	hub := newTestHubWith(t, ws.HubOptions{DB: database, Limiter: limiter, Services: svc, LiveKit: lk})

	go hub.Run()
	t.Cleanup(func() { hub.Stop() })
	return hub, database
}

func seedCoverageOwner(t *testing.T, database *db.DB, username string) *db.User {
	t.Helper()
	return seedUserWithRole(t, database, username, 1)
}

// ─── helpers ──────────────────────────────────────────────────────────────────

// waitEnvelope reads ch until a frame accepted by match arrives, returning
// its decoded envelope, or nil once deadline passes.
func waitEnvelope(ch <-chan []byte, deadline time.Duration, match func(env map[string]any) bool) map[string]any {
	timer := time.NewTimer(deadline)
	defer timer.Stop()
	for {
		select {
		case msg := <-ch:
			var env map[string]any
			if err := json.Unmarshal(msg, &env); err != nil {
				continue
			}
			if match(env) {
				return env
			}
		case <-timer.C:
			return nil
		}
	}
}

// waitErrorEnvelope is waitEnvelope restricted to error frames.
func waitErrorEnvelope(ch <-chan []byte, deadline time.Duration, match func(env map[string]any) bool) map[string]any {
	return waitEnvelope(ch, deadline, func(env map[string]any) bool { return env["type"] == "error" && match(env) })
}

// errorPayload returns the payload object of an error envelope.
func errorPayload(env map[string]any) (map[string]any, bool) {
	payload, ok := env["payload"].(map[string]any)
	return payload, ok
}

// drainForErrorCode reads from ch until an error message is found or deadline passes.
func drainForErrorCode(ch <-chan []byte, deadline time.Duration) string {
	env := waitErrorEnvelope(ch, deadline, func(env map[string]any) bool {
		_, ok := errorPayload(env)
		return ok
	})
	if env == nil {
		return ""
	}
	payload, _ := errorPayload(env)
	code, _ := payload["code"].(string)
	return code
}

// drainChanBuf drains all buffered messages from a channel.
func drainChanBuf(ch <-chan []byte) {
	for {
		select {
		case _, ok := <-ch:
			if !ok {
				return
			}
		default:
			return
		}
	}
}

// drainChanTimeout reads messages until timeout, returning all collected.
func drainChanTimeout(ch <-chan []byte, d time.Duration) [][]byte {
	var msgs [][]byte
	timer := time.NewTimer(d)
	defer timer.Stop()
	for {
		select {
		case msg, ok := <-ch:
			if !ok {
				return msgs
			}
			msgs = append(msgs, msg)
		case <-timer.C:
			return msgs
		}
	}
}

func seedVoiceChannel(t *testing.T, database *db.DB, name string) int64 {
	t.Helper()
	return mustCreateChannel(t, database, name, "voice")
}

func voiceTokenRefreshMsg() []byte {
	raw := envelope("voice_token_refresh", map[string]any{})
	return raw
}

// hasErrorCode reports whether any drained frame is an error with the given code.
func hasErrorCode(msgs [][]byte, code string) bool {
	for _, m := range msgs {
		var env map[string]any
		if json.Unmarshal(m, &env) != nil || env["type"] != "error" {
			continue
		}
		if payload, ok := errorPayload(env); ok && payload["code"] == code {
			return true
		}
	}
	return false
}
