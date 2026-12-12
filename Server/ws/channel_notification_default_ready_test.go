package ws_test

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// A channel's admin default notification level is in `ready` (a client that just connected has seen no
// broadcast) and left out while the channel follows the server default, so an older client sees no new key.
func TestBuildReady_CarriesChannelDefaultNotificationLevel(t *testing.T) {
	t.Parallel()
	hub, database := newCoverageHub(t)
	user := seedCoverageOwner(t, database, "notif-default-user")
	role, err := database.GetRoleByID(context.Background(), 1)
	if err != nil || role == nil {
		t.Fatalf("GetRoleByID: %v", err)
	}

	plainID := mustCreateChannel(t, database, "general", "text")
	newsID, err := database.CreateChannelIn(context.Background(), db.NewChannel{
		Name: "news", Type: "text", Position: 1, DefaultNotificationLevel: db.NotificationLevelAll,
	})
	if err != nil {
		t.Fatalf("CreateChannelIn: %v", err)
	}

	msg := mustBuildReadyWithRole(t, hub, database, user.ID, role)
	var env struct {
		Payload struct {
			Channels []map[string]any `json:"channels"`
		} `json:"payload"`
	}
	mustUnmarshal(t, msg, &env)

	byID := map[float64]map[string]any{}
	for _, ch := range env.Payload.Channels {
		id, _ := ch["id"].(float64)
		byID[id] = ch
	}
	news, ok := byID[float64(newsID)]
	if !ok {
		t.Fatalf("news missing from ready channels: %v", env.Payload.Channels)
	}
	if news["default_notification_level"] != "all" {
		t.Errorf("news default_notification_level = %v, want all", news["default_notification_level"])
	}
	plain, ok := byID[float64(plainID)]
	if !ok {
		t.Fatalf("general missing from ready channels: %v", env.Payload.Channels)
	}
	if _, present := plain["default_notification_level"]; present {
		t.Errorf("a channel following the server default carries default_notification_level = %v", plain["default_notification_level"])
	}
}
