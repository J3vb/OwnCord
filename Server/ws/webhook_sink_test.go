package ws_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/ws"
)

func TestWebhookMessage_BroadcastCarriesWebhookAuthor(t *testing.T) {
	hub, database := newTestHub(t)
	go hub.Run()
	defer hub.Stop()

	chID := seedTestChannel(t, database, "alerts")
	reader := seedTestUser(t, database, "reader")
	readerSend := make(chan []byte, 8)
	hub.Register(ws.NewTestClientWithChannel(hub, reader, chID, readerSend))

	avatar := "att-1"
	hub.WebhookMessage(context.Background(), &service.WebhookPostResult{
		MessageID: 701, ChannelID: chID, WebhookID: 9, Name: "Monitor", AvatarID: &avatar,
		AccountID: 1, Content: "disk is full", Timestamp: "2026-12-06 10:00:00",
	})

	select {
	case raw := <-readerSend:
		var frame struct {
			Type    string `json:"type"`
			Payload struct {
				ID            int64 `json:"id"`
				WebhookAuthor *struct {
					WebhookID *int64  `json:"webhook_id"`
					Name      string  `json:"name"`
					AvatarID  *string `json:"avatar_id"`
				} `json:"webhook_author"`
			} `json:"payload"`
		}
		if err := json.Unmarshal(raw, &frame); err != nil {
			t.Fatalf("decode %s: %v", raw, err)
		}
		wa := frame.Payload.WebhookAuthor
		if frame.Type != "chat_message" || frame.Payload.ID != 701 || wa == nil ||
			wa.Name != "Monitor" || wa.WebhookID == nil || *wa.WebhookID != 9 || wa.AvatarID == nil || *wa.AvatarID != avatar {
			t.Fatalf("frame = %s", raw)
		}
	case <-time.After(time.Second):
		t.Fatal("channel reader did not receive the webhook message")
	}

	hub.WebhookMessage(context.Background(), nil)
}
