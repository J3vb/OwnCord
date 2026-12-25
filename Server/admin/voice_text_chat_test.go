package admin_test

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// The voice text chat switch is MANAGE_SERVER's: a save hands the hub the stored value so it can tell open
// clients, and an unrelated save tells it nothing.
func TestPatchSettings_VoiceTextChat_AppliesAndNotifiesHub(t *testing.T) {
	database := testdb.Open(t)
	hub := &mockHub{}
	handler := admin.NewAdminAPI(database, "1.0.0", hub, nil, nil, nil, newTestServices(database))
	_, token := createRoleUser(t, database, 20, "ServerAdmin", permissions.ManageServer, 50, "vtcmanager")

	for i, value := range []string{"false", "1"} {
		w := doRequest(t, handler, http.MethodPatch, "/settings", token, map[string]string{"voice_text_chat_enabled": value})
		if w.Code != http.StatusOK {
			t.Fatalf("PATCH voice_text_chat_enabled=%q = %d, want 200; body: %s", value, w.Code, w.Body.String())
		}
		want := []bool{false, true}[:i+1]
		if !slices.Equal(hub.voiceTextChats, want) {
			t.Fatalf("after %q the hub was told %v, want %v", value, hub.voiceTextChats, want)
		}
	}
	if got, err := database.GetSetting(context.Background(), "voice_text_chat_enabled"); err != nil || got != "true" {
		t.Errorf("stored = %q, %v; want true", got, err)
	}
	if w := doRequest(t, handler, http.MethodPatch, "/settings", token, map[string]string{"motd": "hi"}); w.Code != http.StatusOK {
		t.Fatalf("PATCH motd = %d", w.Code)
	}
	if len(hub.voiceTextChats) != 2 {
		t.Errorf("an unrelated save told the hub: %v", hub.voiceTextChats)
	}
}

// A voice channel takes its own text chat choice; a text channel refuses one.
func TestPatchChannel_TextChat(t *testing.T) {
	database := testdb.Open(t)
	handler := admin.NewAdminAPI(database, "1.0.0", &mockHub{}, nil, nil, nil, newTestServices(database))
	_, token := createRoleUser(t, database, 20, "ChannelAdmin", permissions.ManageChannels, 50, "vtcchannels")

	create := func(name, kind string) string {
		t.Helper()
		w := doRequest(t, handler, http.MethodPost, "/channels", token, map[string]string{"name": name, "type": kind})
		if w.Code != http.StatusCreated {
			t.Fatalf("create %s = %d; body: %s", kind, w.Code, w.Body.String())
		}
		var ch struct {
			ID int64 `json:"id"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &ch); err != nil {
			t.Fatal(err)
		}
		return strconv.FormatInt(ch.ID, 10)
	}
	voice, text := create("lounge", "voice"), create("general", "text")

	w := doRequest(t, handler, http.MethodPatch, "/channels/"+voice, token, map[string]string{"text_chat": "OFF"})
	if w.Code != http.StatusOK {
		t.Fatalf("PATCH voice text_chat=off = %d; body: %s", w.Code, w.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got["text_chat"] != "off" {
		t.Fatalf("reply text_chat = %v (%v), want off; body: %s", got["text_chat"], err, w.Body.String())
	}
	// A body without the field keeps the choice.
	if w := doRequest(t, handler, http.MethodPatch, "/channels/"+voice, token, map[string]string{"topic": "chat"}); w.Code != http.StatusOK {
		t.Fatalf("PATCH topic = %d", w.Code)
	}
	ch, err := database.GetChannel(context.Background(), mustAtoi(t, voice))
	if err != nil || ch.TextChat != "off" {
		t.Fatalf("stored text_chat after an unrelated edit = %+v, %v; want off", ch, err)
	}
	if w := doRequest(t, handler, http.MethodPatch, "/channels/"+voice, token, map[string]string{"text_chat": "maybe"}); w.Code != http.StatusBadRequest {
		t.Errorf("PATCH text_chat=maybe = %d, want 400", w.Code)
	}
	if w := doRequest(t, handler, http.MethodPatch, "/channels/"+text, token, map[string]string{"text_chat": "off"}); w.Code != http.StatusBadRequest {
		t.Errorf("PATCH a text channel's text_chat = %d, want 400", w.Code)
	}
}

func mustAtoi(t *testing.T, s string) int64 {
	t.Helper()
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	return n
}
