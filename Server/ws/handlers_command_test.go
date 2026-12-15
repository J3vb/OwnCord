package ws_test

// handlers_command_test.go — tests for the chat_command handler.

import (
	"testing"

	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/plugin"
	"github.com/J3vb/OwnCord/Server/ws"
)

// The registry arrives via HubOptions since B3-4; these tests wire it at
// construction.

// newCommandTestClient registers one client on hub with a send buffer of size buf.
func newCommandTestClient(t *testing.T, hub *ws.Hub, buf int) (*ws.Client, chan []byte) {
	t.Helper()
	send := make(chan []byte, buf)
	c := ws.NewTestClient(hub, 1, send)
	hub.Register(c)
	t.Cleanup(func() { hub.Unregister(c) })
	return c, send
}

// newRegistryHub builds a hub wired to an empty plugin registry.
func newRegistryHub(t *testing.T) *ws.Hub {
	t.Helper()
	database := testdb.Open(t)
	reg, err := plugin.NewRegistry(plugin.Config{Store: database})
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}
	return newTestHubWith(t, ws.HubOptions{DB: database, PluginRegistry: reg})
}

func chatCommandFrame(command string) []byte {
	return envelope("chat_command", map[string]any{
		"channel_id": int64(1),
		"command":    command,
		"args":       []string{},
	})
}

// expectErrorFrame fails unless the next queued frame is an error.
func expectErrorFrame(t *testing.T, send chan []byte) {
	t.Helper()
	select {
	case msg := <-send:
		var env map[string]any
		mustUnmarshal(t, msg, &env)
		if env["type"] != "error" {
			t.Fatalf("expected type=error, got %v; raw=%s", env["type"], msg)
		}
	default:
		t.Fatal("expected error message to client")
	}
}

// ─── chat_command dispatch via HandleMessageForTest ───────────────────────────

// TestChatCommand_NoRegistry returns an error when no plugin registry is wired.
func TestChatCommand_NoRegistry_ReturnsError(t *testing.T) {
	t.Parallel()
	hub, _ := newTestHub(t)
	c, send := newCommandTestClient(t, hub, 4)
	hub.HandleMessageForTest(c, chatCommandFrame("/hello"))
	expectErrorFrame(t, send)
}

// TestChatCommand_UnknownCommand returns an error when the registry has no
// plugin owning the command.
func TestChatCommand_UnknownCommand_ReturnsError(t *testing.T) {
	t.Parallel()
	hub := newRegistryHub(t)
	c, send := newCommandTestClient(t, hub, 4)
	hub.HandleMessageForTest(c, chatCommandFrame("/notexist"))
	expectErrorFrame(t, send)
}

// TestChatCommand_MalformedPayload returns bad-request when payload is not valid JSON.
func TestChatCommand_MalformedPayload_ReturnsBadRequest(t *testing.T) {
	t.Parallel()
	hub, _ := newTestHub(t)
	c, send := newCommandTestClient(t, hub, 4)
	hub.HandleMessageForTest(c, []byte(`{"type":"chat_command","payload":"not-an-object"}`))
	expectErrorFrame(t, send)
}

// TestChatCommand_RateLimited_ReturnsError verifies that chat_command is
// throttled per-user, same as every other V2 handler (OC-0091): a burst of
// commands beyond the limit must be rejected with RATE_LIMITED instead of
// running DispatchCommand (and therefore the plugin's WASM invocation) once
// per frame with no cap.
func TestChatCommand_RateLimited_ReturnsError(t *testing.T) {
	t.Parallel()
	hub := newRegistryHub(t)
	c, send := newCommandTestClient(t, hub, 32)

	sawRateLimited := false
	for i := range 20 {
		hub.HandleMessageForTest(c, chatCommandFrame("/notexist"))

		select {
		case msg := <-send:
			var env map[string]any
			mustUnmarshal(t, msg, &env)
			payload, _ := env["payload"].(map[string]any)
			if payload != nil && payload["code"] == "RATE_LIMITED" {
				sawRateLimited = true
			}
		default:
			t.Fatalf("expected a response for message %d", i)
		}
	}
	if !sawRateLimited {
		t.Fatal("expected at least one RATE_LIMITED response within 20 rapid chat_command frames")
	}
}
