package ws_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/ws"
)

// secondSession gives userID another session token, as a second device signing in would.
func (r *epochRig) secondSession(t *testing.T, userID int64) string {
	t.Helper()
	token, err := auth.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	if _, err := r.db.CreateSession(context.Background(), userID, auth.HashToken(token), "test-2", "127.0.0.1"); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	return token
}

// dialOtherDevice connects a user who already has a live connection: no member_join follows,
// because the user was online already, only the presence_batch the connect announces.
func (r *epochRig) dialOtherDevice(t *testing.T, name, token string) *wsConn {
	t.Helper()
	c := r.dial(t, name)
	c.send(map[string]any{
		"type":    "auth",
		"id":      "req-auth-" + name,
		"payload": map[string]any{"token": token, "last_seq": 0, "epoch": ws.ProtocolEpoch},
	})
	c.drain("auth_ok", "ready", "presence_batch")
	return c
}

// A DM the user opens over REST from one device must reach the user's other live connections,
// both when the channel is new and when it reopens one the user had closed.
func TestCreateDM_ReachesTheCallersOtherConnections(t *testing.T) {
	t.Parallel()
	r := newEpochRig(t, "dm-open-every-connection")
	aliceID, bobID, aliceTok, bobTok := r.seedBaseline(t)
	if err := r.db.TrustSender(context.Background(), bobID, aliceID, "accepted"); err != nil {
		t.Fatalf("TrustSender: %v", err)
	}
	rest := r.mountREST(t)

	a, b := r.connectPair(t, aliceTok, bobTok)
	a2 := r.dialOtherDevice(t, "a2", r.secondSession(t, aliceID))
	a.drain("presence_batch")
	b.drain("presence_batch")

	rest.do(t, http.MethodPost, "/api/v1/dms", aliceTok, map[string]any{"recipient_id": bobID}, http.StatusCreated)
	open := a2.expect("dm_channel_open")
	payload, _ := open["payload"].(map[string]any)
	channelID := fmt.Sprint(payload["channel_id"])
	if channelID == "" || channelID == "<nil>" {
		t.Fatalf("dm_channel_open without a channel_id: %v", open)
	}
	a.expect("dm_channel_open")
	b.expect("dm_channel_open")

	rest.do(t, http.MethodDelete, "/api/v1/dms/"+channelID, aliceTok, nil, http.StatusNoContent)
	a.expect("dm_channel_close")
	a2.expect("dm_channel_close")

	rest.do(t, http.MethodPost, "/api/v1/dms", aliceTok, map[string]any{"recipient_id": bobID}, http.StatusOK)
	a2.expect("dm_channel_open")
	a.expect("dm_channel_open")

	// Opening a DM that is already open changes nothing, so nobody hears about it again. These are
	// alice's only two pings: the server drops a third within a second per user.
	rest.do(t, http.MethodPost, "/api/v1/dms", aliceTok, map[string]any{"recipient_id": bobID}, http.StatusOK)
	a.barrier()
	a2.barrier()
	b.barrier()
}
