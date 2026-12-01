package ws

import (
	"context"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// A revocation that runs while the revoked session's socket is still parking its call (its
// teardown holds the member lock, and the socket has already left h.clients) waits for the park
// and evicts the parked call, instead of reading the grace window before the entry lands.
func TestVoiceGrace_RevocationDuringTeardownEvictsParkedCall(t *testing.T) {
	withGraceWindow(t, 15*time.Second)
	ctx := context.Background()
	database := newHarvestVoiceDB(t)
	uid := seedHarvestVoiceUser(t, database, "grace-teardown-revoke")
	chID := mustCreateVoiceChannel(t, database, "grace-teardown-revoke-vc")
	tok := "hash-teardown-device"
	if _, err := database.CreateSession(ctx, uid, tok, "desktop", "10.0.0.3"); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	mustJoinVoice(t, database, uid, chID)
	vs, err := database.GetVoiceState(ctx, uid)
	if err != nil || vs == nil {
		t.Fatalf("GetVoiceState: %v", err)
	}

	h := newTestHubWith(t, HubOptions{DB: database})
	c := newClient(h, nil, &db.User{ID: uid, Username: "grace-teardown-revoke"}, tok, 0, ctx)
	c.voice.setState(chID, vs.JoinedAt)
	if !c.voice.markCompletedIfMatch(chID, vs.JoinedAt) {
		t.Fatal("markCompletedIfMatch failed")
	}
	t.Cleanup(func() { h.voiceHub.reg.voiceGrace.take(uid) })

	// The socket's teardown has taken the member lock but not parked yet.
	txn := h.begin(uid)
	if err := database.DeleteSession(ctx, tok); err != nil {
		txn.end()
		t.Fatalf("DeleteSession: %v", err)
	}
	revoked := make(chan struct{})
	go func() {
		defer close(revoked)
		h.DisconnectIfSessionRevoked(uid)
	}()
	// Give the revocation time to reach the member lock before the park lands.
	select {
	case <-revoked:
	case <-time.After(100 * time.Millisecond):
	}
	h.disconnectVoice(ctx, txn, c, voiceLeaveReasonDisconnect)
	txn.end()
	select {
	case <-revoked:
	case <-time.After(10 * time.Second):
		t.Fatal("DisconnectIfSessionRevoked did not return")
	}

	if e := h.voiceHub.reg.voiceGrace.get(uid); e != nil {
		t.Fatalf("the revoked session's call stayed parked in channel %d", e.snap.chID)
	}
	if row, err := database.GetVoiceState(ctx, uid); err != nil || row != nil {
		t.Fatalf("voice_states row after the revoked session's park = %+v, err=%v; want deleted", row, err)
	}
}
