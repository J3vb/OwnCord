package ws

// hub_voice_text_chat_test.go: the server switch for voice channel text chat. The hub holds the value auth_ok
// reads and tells connected clients with the unsequenced voice_text_chat frame after each save.

import (
	"context"
	"encoding/json"
	"strconv"
	"sync/atomic"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

func saveVoiceTextChat(t *testing.T, h *Hub, database *db.DB, on bool) {
	t.Helper()
	if err := database.SetSetting(context.Background(), service.VoiceTextChatEnabledKey, strconv.FormatBool(on)); err != nil {
		t.Errorf("SetSetting: %v", err)
		return
	}
	h.ApplySavedSettings(map[string]string{service.VoiceTextChatEnabledKey: strconv.FormatBool(on)})
}

func voiceTextChatFrames(t *testing.T, c *Client) []bool {
	t.Helper()
	var out []bool
	for _, raw := range drain(c.send) {
		var f struct {
			Type    string          `json:"type"`
			Seq     json.RawMessage `json:"seq"`
			Payload struct {
				Enabled *bool `json:"enabled"`
			} `json:"payload"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatalf("frame %s: %v", raw, err)
		}
		if f.Type != MsgTypeVoiceTextChat {
			continue
		}
		if f.Seq != nil {
			t.Fatalf("voice_text_chat carries seq %s: %s", f.Seq, raw)
		}
		if f.Payload.Enabled == nil {
			t.Fatalf("voice_text_chat has no enabled: %s", raw)
		}
		out = append(out, *f.Payload.Enabled)
	}
	return out
}

func authOKVoiceTextChat(t *testing.T, h *Hub, u *db.User, replaySource string) bool {
	t.Helper()
	var env struct {
		Payload struct {
			Chat *struct {
				Enabled bool `json:"enabled"`
			} `json:"voice_text_chat"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(h.buildAuthOK(context.Background(), u, "member", nil, replaySource), &env); err != nil {
		t.Fatal(err)
	}
	if env.Payload.Chat == nil {
		t.Fatalf("auth_ok (%s) has no voice_text_chat", replaySource)
	}
	return env.Payload.Chat.Enabled
}

func TestVoiceTextChat_FrameUnsequencedToAll(t *testing.T) {
	t.Parallel()
	h, database, connect := presenceBatchHub(t)
	a := connect("vtcframea", true)
	b := connect("vtcframeb", true)
	settle(t, h)
	drain(a.send)
	drain(b.send)
	before := atomic.LoadUint64(&h.seq)

	saveVoiceTextChat(t, h, database, false)
	for _, c := range []*Client{a, b} {
		if got := voiceTextChatFrames(t, c); len(got) != 1 || got[0] {
			t.Fatalf("client %d frames = %v, want one off", c.userID, got)
		}
	}
	if after := atomic.LoadUint64(&h.seq); after != before {
		t.Fatalf("seq moved %d -> %d: the frame was sequenced", before, after)
	}
	saveVoiceTextChat(t, h, database, true)
	for _, c := range []*Client{a, b} {
		if got := voiceTextChatFrames(t, c); len(got) != 1 || !got[0] {
			t.Fatalf("client %d frames after turning on = %v, want one on", c.userID, got)
		}
	}
}

// A client that was away during the save learns the switch from auth_ok on connect and on resume.
func TestVoiceTextChat_AuthOkCarriesSwitch_ConnectAndResume(t *testing.T) {
	t.Parallel()
	h, database, _ := presenceBatchHub(t)
	u := &db.User{ID: 1, Username: "vtcauth"}
	for _, source := range []string{"none", "buffer", "db"} {
		if !authOKVoiceTextChat(t, h, u, source) {
			t.Errorf("auth_ok (%s) = off with no setting, want on", source)
		}
	}
	saveVoiceTextChat(t, h, database, false)
	for _, source := range []string{"none", "buffer", "db"} {
		if authOKVoiceTextChat(t, h, u, source) {
			t.Errorf("auth_ok (%s) = on after the switch went off, want off", source)
		}
	}
}

// The stored value wins over the one handed to the hub: a save the database already superseded is not kept.
func TestVoiceTextChat_ApplyRereadsStoredValue(t *testing.T) {
	t.Parallel()
	h, database, _ := presenceBatchHub(t)
	if err := database.SetSetting(context.Background(), service.VoiceTextChatEnabledKey, "false"); err != nil {
		t.Fatal(err)
	}
	h.ApplySavedSettings(map[string]string{service.VoiceTextChatEnabledKey: "true"})
	if settingBool(h.settings.server.get(), service.VoiceTextChatEnabledKey) {
		t.Fatal("hub kept the handed value over the stored off")
	}
}

func TestChannelPayload_CarriesTextChat(t *testing.T) {
	t.Parallel()
	ch := &db.Channel{ID: 5, Type: "voice", TextChat: db.TextChatOff}
	raw, err := json.Marshal(channelPayloadFrom(ch, false))
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got["text_chat"] != "off" {
		t.Fatalf("text_chat = %v, want off", got["text_chat"])
	}
	ch.TextChat = ""
	raw, _ = json.Marshal(channelPayloadFrom(ch, false))
	got = map[string]any{}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if _, present := got["text_chat"]; present {
		t.Fatalf("a channel following the server carries text_chat: %s", raw)
	}
}
