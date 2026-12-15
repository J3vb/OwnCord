package ws

import (
	"encoding/json"
	"testing"

	"github.com/J3vb/OwnCord/Server/permissions"
)

// media_suffix was retired in epoch 2: every server it admits strips the suffix.
func TestReady_MediaSuffixCapabilityRetired(t *testing.T) {
	t.Parallel()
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
	if v, ok := env.Payload.Capabilities["media_suffix"]; ok {
		t.Errorf("capabilities.media_suffix = %v: retired in epoch 2, where every server has it", v)
	}
}
