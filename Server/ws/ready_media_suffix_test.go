package ws

import (
	"encoding/json"
	"testing"

	"github.com/J3vb/OwnCord/Server/permissions"
)

// TestReady_CapabilityMediaSuffix: ready advertises media_suffix so a new client
// adds a file extension to automatic media fetches only against a server that
// strips it.
func TestReady_CapabilityMediaSuffix(t *testing.T) {
	f := newActivityFixture(t)
	u := f.user(t, "suffix-cap", permissions.MemberRoleID)
	raw, err := f.hub.readyBytes(f.db, u.ID, nil)
	if err != nil {
		t.Fatalf("readyBytes: %v", err)
	}
	var env struct {
		Payload struct {
			Capabilities map[string]any `json:"capabilities"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatalf("unmarshal ready: %v", err)
	}
	if got, ok := env.Payload.Capabilities["media_suffix"].(bool); !ok || !got {
		t.Errorf("capabilities.media_suffix = %v, want true", env.Payload.Capabilities["media_suffix"])
	}
}
