package ws

// session_expired_during_handshake_test.go: a session that passes the
// handshake's credential check but expires before the connection is
// registered (its row still present) ends the connection at the
// post-register re-check instead of getting a ready.

import (
	"context"
	"testing"
	"time"
)

//nolint:paralleltest // sets freshConnectPreRegisterRaceHook
func TestFreshConnect_SessionExpiredDuringHandshake_DisconnectsSocket(t *testing.T) {
	database := newHarvestVoiceDB(t)
	ctx := context.Background()
	uid := seedHarvestVoiceUser(t, database, "session-expire-race-user")
	token, tokenHash := seedRevocableSession(t, database, uid)

	rig := newServeRigOn(t, database, nil)

	var hookRan bool
	freshConnectPreRegisterRaceHook = func() {
		if hookRan {
			return
		}
		hookRan = true
		past := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
		if _, err := database.ExecContext(context.Background(),
			`UPDATE sessions SET expires_at = ? WHERE token = ?`, past, tokenHash); err != nil {
			t.Errorf("expire session: %v", err)
		}
	}
	defer func() { freshConnectPreRegisterRaceHook = nil }()

	conn := dialAndAuth(t, ctx, rig.srv.URL, token, 0, 0)
	defer func() { _ = conn.CloseNow() }()
	sawReady := sawFrameBeforeClose(t, conn, MsgTypeReady)

	if !hookRan {
		t.Fatal("freshConnectPreRegisterRaceHook never fired")
	}
	if sawReady {
		t.Fatal("server sent a ready payload for a session that expired during the handshake")
	}
	requireNotLiveRegistered(t, rig.hub, uid,
		"a socket on a session that expired during the handshake is live and registered")
	if sess, err := database.GetSessionByTokenHash(ctx, tokenHash); err != nil || sess == nil {
		t.Fatalf("precondition: the expired session row must still exist, got %+v, %v", sess, err)
	}
}
