package ws

import (
	"encoding/json"
	"maps"
	"slices"
	"testing"
)

// Epoch 2 retired the flags every admitted server had; what is left follows a runtime switch or
// carries a timing, so the set is exact.
func TestReadyCapabilities_OnlySwitchesAndTimings(t *testing.T) {
	t.Parallel()
	raw, err := json.Marshal(readyCapabilities(0, false, false, false, false))
	if err != nil {
		t.Fatalf("marshal capabilities: %v", err)
	}
	var caps map[string]any
	if err := json.Unmarshal(raw, &caps); err != nil {
		t.Fatalf("unmarshal capabilities: %v", err)
	}
	want := []string{
		"forums", "game_activity", "link_previews", "listening_activity",
		"message_retry_floor_ms", "message_retry_window_seconds", "sidebar_pins", "thread_follows", "threads",
	}
	got := slices.Sorted(maps.Keys(caps))
	if !slices.Equal(got, want) {
		t.Errorf("capability keys = %v, want %v", got, want)
	}
}

// capabilities.link_previews tells a client the server builds cards, so it must follow the switch.
func TestReadyCapabilities_LinkPreviewsFollowTheSwitch(t *testing.T) {
	t.Parallel()
	for _, on := range []bool{true, false} {
		raw, err := json.Marshal(readyCapabilities(0, false, false, on, false))
		if err != nil {
			t.Fatalf("marshal capabilities: %v", err)
		}
		var caps map[string]any
		if err := json.Unmarshal(raw, &caps); err != nil {
			t.Fatalf("unmarshal capabilities: %v", err)
		}
		if caps["link_previews"] != on {
			t.Errorf("capabilities.link_previews = %v, want %v", caps["link_previews"], on)
		}
	}
}
