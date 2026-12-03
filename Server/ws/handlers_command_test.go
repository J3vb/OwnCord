package ws_test

// handlers_command_test.go — tests for the chat_command handler.

import (
	"encoding/json"
	"testing"

	"github.com/J3vb/OwnCord/Server/plugin"
	"github.com/J3vb/OwnCord/Server/ws"
)

// The registry arrives via HubOptions since B3-4; these tests wire it at
// construction.

// ─── chat_command dispatch via HandleMessageForTest ───────────────────────────

// TestChatCommand_NoRegistry returns an error when no plugin registry is wired.
func TestChatCommand_NoRegistry_ReturnsError(t *testing.T) {
	hub, _ := newTestHub(t)
	send := make(chan []byte, 4)
	c := ws.NewTestClient(hub, 1, send)
	hub.Register(c)
	defer hub.Unregister(c)

	raw := envelope("chat_command", map[string]any{
		"channel_id": int64(1),
		"command":    "/hello",
		"args":       []string{},
	})
	hub.HandleMessageForTest(c, raw)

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

// TestChatCommand_UnknownCommand returns an error when the registry has no
// plugin owning the command.
func TestChatCommand_UnknownCommand_ReturnsError(t *testing.T) {
	database := openTestDB(t)
	reg, err := plugin.NewRegistry(plugin.Config{Store: database})
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}
	hub := newTestHubWith(t, ws.HubOptions{DB: database, PluginRegistry: reg})
	send := make(chan []byte, 4)
	c := ws.NewTestClient(hub, 1, send)
	hub.Register(c)
	defer hub.Unregister(c)

	raw := envelope("chat_command", map[string]any{
		"channel_id": int64(1),
		"command":    "/notexist",
		"args":       []string{},
	})
	hub.HandleMessageForTest(c, raw)

	select {
	case msg := <-send:
		var env map[string]any
		_ = json.Unmarshal(msg, &env)
		if env["type"] != "error" {
			t.Fatalf("expected type=error, got %v", env["type"])
		}
	default:
		t.Fatal("expected error message to client")
	}
}

// TestChatCommand_MalformedPayload returns bad-request when payload is not valid JSON.
func TestChatCommand_MalformedPayload_ReturnsBadRequest(t *testing.T) {
	hub, database := newTestHub(t)
	_ = database
	send := make(chan []byte, 4)
	c := ws.NewTestClient(hub, 1, send)
	hub.Register(c)
	defer hub.Unregister(c)

	raw := []byte(`{"type":"chat_command","payload":"not-an-object"}`)
	hub.HandleMessageForTest(c, raw)

	select {
	case msg := <-send:
		var env map[string]any
		_ = json.Unmarshal(msg, &env)
		if env["type"] != "error" {
			t.Fatalf("expected type=error, got %v", env["type"])
		}
	default:
		t.Fatal("expected error message")
	}
}

// TestChatCommand_RateLimited_ReturnsError verifies that chat_command is
// throttled per-user, same as every other V2 handler (OC-0091): a burst of
// commands beyond the limit must be rejected with RATE_LIMITED instead of
// running DispatchCommand (and therefore the plugin's WASM invocation) once
// per frame with no cap.
func TestChatCommand_RateLimited_ReturnsError(t *testing.T) {
	database := openTestDB(t)
	reg, err := plugin.NewRegistry(plugin.Config{Store: database})
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}
	hub := newTestHubWith(t, ws.HubOptions{DB: database, PluginRegistry: reg})
	send := make(chan []byte, 32)
	c := ws.NewTestClient(hub, 1, send)
	hub.Register(c)
	defer hub.Unregister(c)

	sawRateLimited := false
	for i := range 20 {
		raw := envelope("chat_command", map[string]any{
			"channel_id": int64(1),
			"command":    "/notexist",
			"args":       []string{},
		})
		hub.HandleMessageForTest(c, raw)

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
