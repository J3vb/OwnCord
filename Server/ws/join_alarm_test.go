package ws_test

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/ws"
)

// A join alarm reaches the connected moderation-bit holders only, and names no account.
func TestSendJoinAlarm_OnlyModerators(t *testing.T) {
	t.Parallel()
	database := testdb.Open(t)
	ctx := context.Background()
	ownerID := mustCreateUser(t, database, "ja-owner", 1)
	modID := mustCreateUser(t, database, "ja-mod", 3)
	memberID := mustCreateUser(t, database, "ja-member", 4)

	limiter := auth.NewRateLimiter()
	svc := service.New(database, limiter)
	hub := newTestHubDeps(t, database, limiter, svc)
	go hub.Run()
	defer hub.Stop()

	ownerSend := make(chan []byte, 4)
	modSend := make(chan []byte, 4)
	memberSend := make(chan []byte, 4)
	for _, c := range []*ws.Client{
		ws.NewTestClient(hub, ownerID, ownerSend),
		ws.NewTestClient(hub, modID, modSend),
		ws.NewTestClient(hub, memberID, memberSend),
	} {
		hub.Register(c)
		waitRegistered(t, hub, c)
	}

	hub.SendJoinAlarm(ctx, service.JoinAlarmEvent{Count: 12, Minutes: 5, Lockdown: true})

	want := []byte(`{"type":"join_alarm","payload":{"count":12,"minutes":5,"lockdown":true}}`)
	assertReceived(t, ownerSend, want, "owner")
	assertReceived(t, modSend, want, "moderator")
	assertNotReceived(t, memberSend, "plain member")
}
