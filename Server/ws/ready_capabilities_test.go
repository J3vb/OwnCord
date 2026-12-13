package ws

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/service"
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

// capabilityProbePayloads is the smallest payload each capability-gated command parses.
// A command that declares a capability and is missing here fails the test, so a new gated
// command cannot ship without a behavioural check.
var capabilityProbePayloads = map[string]map[string]any{
	MsgTypeThreadCreate:    {"client_request_id": "p", "channel_id": 1, "message_id": 1, "name": "t"},
	MsgTypeThreadUpdate:    {"thread_id": 1, "name": "t"},
	MsgTypeThreadDelete:    {"thread_id": 1},
	MsgTypeThreadFocus:     {"thread_id": 1},
	MsgTypeForumPostCreate: {"client_message_id": "p", "channel_id": 1, "name": "t", "content": "c"},
	MsgTypeThreadFollow:    {"thread_id": 1, "follow": true},
	MsgTypeSidebarPin:      {"channel_id": 1, "pinned": true},
	MsgTypeActivityUpdate:  {"activity": map[string]any{"name": "g", "started_at": 1}},
	MsgTypeListeningUpdate: {"listening": map[string]any{"title": "t", "artist": "a", "player": "p", "started_at": 1, "duration_ms": 1000}},
}

// serviceGatedCapabilities are the capabilities that follow a service the hub may lack, and answer
// "... unavailable" when it is missing; forums answer a masked INTERNAL, and the rest follow the
// game activity switch.
var serviceGatedCapabilities = []string{"threads", "thread_follows", "sidebar_pins"}

// noOptionalStores hides every optional store interface of the database (threads, forums, sidebar
// pins), the way a Store double that serves none of them looks to service.New.
type noOptionalStores struct{ service.Store }

// probeCommand sends one frame as a connected user and returns the error frame it drew, or nil.
func probeCommand(t *testing.T, h *Hub, c *Client, typ string, payload map[string]any) map[string]any {
	t.Helper()
	drainFrames(c)
	h.handleMessage(c, voiceFrame(t, typ, "probe-"+typ, payload))
	for _, f := range drainFrames(c) {
		if f["type"] == MsgTypeError {
			return f
		}
	}
	return nil
}

func probeErrorPayload(f map[string]any) (code, message string) {
	p, _ := f["payload"].(map[string]any)
	code, _ = p["code"].(string)
	message, _ = p["message"].(string)
	return code, message
}

// Every command whose schema entry names a capability must be refused when the server lacks what
// that capability advertises, and a command that names none must not be refused that way: the
// declared mapping is what the client trusts to skip a command.
func TestCommandFacts_CapabilityGatesHandler(t *testing.T) {
	t.Parallel()
	database := newHarvestVoiceDB(t)
	uid := seedHarvestVoiceUser(t, database, "cap-gate")
	// No thread service and no sidebar pin service: the hub a minimal deployment runs.
	limiter := auth.NewRateLimiter()
	svc := service.New(noOptionalStores{database}, limiter)
	svc.Threads = nil
	h := newTestHub(t, database, limiter, svc)
	t.Cleanup(h.Stop)
	go h.Run()
	c := NewTestClient(h, uid, make(chan []byte, 256))
	c.user = mustGetUser(t, database, uid)
	h.clients[uid] = []*Client{c}
	saveGameActivitySwitch(t, h, database, false)

	gated := map[string]bool{}
	for typ, fact := range CommandFacts {
		if fact.Capability == "" {
			continue
		}
		gated[typ] = true
		payload, ok := capabilityProbePayloads[typ]
		if !ok {
			t.Errorf("%s declares capability %q but has no probe payload", typ, fact.Capability)
			continue
		}
		f := probeCommand(t, h, c, typ, payload)
		if f == nil {
			t.Errorf("%s (capability %q) drew no error with the capability off", typ, fact.Capability)
			continue
		}
		code, msg := probeErrorPayload(f)
		switch {
		case fact.Capability == "forums":
			// The forum service refuses with ErrInternal, which serviceErrorToResult masks, so the
			// client sees only the code; the reason is in the server log.
			if code != ErrCodeInternal {
				t.Errorf("%s (capability %q) answered %s %q, want %s", typ, fact.Capability, code, msg, ErrCodeInternal)
			}
		case slices.Contains(serviceGatedCapabilities, fact.Capability):
			if !strings.Contains(msg, "unavailable") {
				t.Errorf("%s (capability %q) answered %s %q, want an unavailable refusal", typ, fact.Capability, code, msg)
			}
		case code != ErrCodeGameActivityDisabled:
			t.Errorf("%s (capability %q) answered %s %q, want %s", typ, fact.Capability, code, msg, ErrCodeGameActivityDisabled)
		}
	}
	for typ := range capabilityProbePayloads {
		if !gated[typ] {
			t.Errorf("probe payload for %s, which declares no capability", typ)
		}
	}

	// Undeclared commands are never refused as unavailable on this hub.
	for typ, payload := range map[string]map[string]any{
		MsgTypePing: {},
	} {
		if CommandFacts[typ].Capability != "" {
			t.Fatalf("%s declares a capability; pick another undeclared command", typ)
		}
		if f := probeCommand(t, h, c, typ, payload); f != nil {
			if code, msg := probeErrorPayload(f); strings.Contains(msg, "unavailable") || code == ErrCodeGameActivityDisabled {
				t.Errorf("%s answered %s %q, a capability refusal it does not declare", typ, code, msg)
			}
		}
	}
}

// Every boolean the ready frame advertises must be declared by some command, except
// link_previews, which gates frames and message fields rather than a command. A flag nobody
// declares is one the client cannot map to a command.
func TestCommandFacts_EveryCommandFlagIsDeclared(t *testing.T) {
	t.Parallel()
	declared := map[string]bool{}
	for _, fact := range CommandFacts {
		declared[fact.Capability] = true
	}
	for key, v := range readyCapabilityFlags(t) {
		if _, isBool := v.(bool); !isBool || key == "link_previews" {
			continue
		}
		if !declared[key] {
			t.Errorf("ready.capabilities.%s is declared by no command in protocol/schema.json", key)
		}
	}
}
