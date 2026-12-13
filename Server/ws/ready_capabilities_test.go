package ws

import (
	"encoding/json"
	"maps"
	"slices"
	"testing"
)

// readyCapabilityFlags decodes the capabilities object a ready frame carries.
func readyCapabilityFlags(t *testing.T) map[string]any {
	t.Helper()
	raw, err := json.Marshal(readyCapabilities(0, false, false, false, false))
	if err != nil {
		t.Fatalf("marshal capabilities: %v", err)
	}
	var caps map[string]any
	if err := json.Unmarshal(raw, &caps); err != nil {
		t.Fatalf("unmarshal capabilities: %v", err)
	}
	return caps
}

// Epoch 2 retired the flags every admitted server had; what is left follows a runtime switch or
// carries a timing, so the set is exact.
func TestReadyCapabilities_OnlySwitchesAndTimings(t *testing.T) {
	t.Parallel()
	caps := readyCapabilityFlags(t)
	want := []string{
		"forums", "game_activity", "link_previews", "listening_activity",
		"message_retry_floor_ms", "message_retry_window_seconds", "sidebar_pins", "thread_follows", "threads",
	}
	got := slices.Sorted(maps.Keys(caps))
	if !slices.Equal(got, want) {
		t.Errorf("capability keys = %v, want %v", got, want)
	}
}

// A capability a command declares in protocol/schema.json must be a boolean
// flag of the ready capabilities object, or the client could never read it.
func TestCommandFacts_CapabilitiesAreReadyFlags(t *testing.T) {
	t.Parallel()
	caps := readyCapabilityFlags(t)
	named := 0
	for typ, fact := range CommandFacts {
		if fact.Capability == "" {
			continue
		}
		named++
		flag, ok := caps[fact.Capability]
		if !ok {
			t.Errorf("%s declares capability %q, which ready.capabilities does not carry", typ, fact.Capability)
			continue
		}
		if _, isBool := flag.(bool); !isBool {
			t.Errorf("%s declares capability %q, which is %T, not a boolean flag", typ, fact.Capability, flag)
		}
	}
	if named == 0 {
		t.Error("no command declares a capability")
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
