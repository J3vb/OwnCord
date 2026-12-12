package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// newVoiceTextChatFixture is the voice chat fixture with the server switch read from the database and a
// settings service that forgets the cached switch on save, as service.New wires them.
func newVoiceTextChatFixture(t *testing.T) (*MessageService, *SettingsService, *db.DB) {
	t.Helper()
	svc, _, database := newVoiceChatFixture(t)
	svc.voiceTextChat = &voiceTextChat{st: database}
	settings := NewSettingsService(database)
	settings.onSaved(svc.voiceTextChat.forget, VoiceTextChatEnabledKey)
	return svc, settings, database
}

func setChannelTextChat(t *testing.T, database *db.DB, channelID int64, choice any) {
	t.Helper()
	if _, err := database.ExecContext(context.Background(),
		`UPDATE channels SET text_chat = ? WHERE id = ?`, choice, channelID); err != nil {
		t.Fatalf("set text_chat: %v", err)
	}
}

func TestVoiceTextChat_ServerSwitchOffRefusesSendKeepsHistory(t *testing.T) {
	t.Parallel()
	svc, settings, _ := newVoiceTextChatFixture(t)
	mustDo(t, "send while chat is on", voiceChatSend(svc, 1, "before"))
	if _, err := settings.Patch(context.Background(), 1, map[string]string{VoiceTextChatEnabledKey: "false"}); err != nil {
		t.Fatalf("turn the switch off: %v", err)
	}
	// The send right after the save must not ride a cached "on".
	if err := voiceChatSend(svc, 1, "after"); !errors.Is(err, ErrTextChatOff) || !errors.Is(err, ErrForbidden) {
		t.Fatalf("send after the switch went off = %v, want ErrTextChatOff (a Forbidden)", err)
	}
	msgs, _, err := svc.GetMessages(context.Background(), 1, vcChatChannel, 0, 10)
	if err != nil || len(msgs) != 1 {
		t.Fatalf("history with chat off = %d messages, err %v, want the 1 sent before", len(msgs), err)
	}
	if _, err := settings.Patch(context.Background(), 1, map[string]string{VoiceTextChatEnabledKey: "true"}); err != nil {
		t.Fatalf("turn the switch on: %v", err)
	}
	mustDo(t, "send after the switch came back on", voiceChatSend(svc, 1, "again"))
}

func TestVoiceTextChat_ChannelChoiceOverridesServerSwitch(t *testing.T) {
	t.Parallel()
	svc, settings, database := newVoiceTextChatFixture(t)
	setChannelTextChat(t, database, vcChatChannel, db.TextChatOff)
	if err := voiceChatSend(svc, 1, "into an off channel"); !errors.Is(err, ErrTextChatOff) {
		t.Fatalf("send into a channel set off = %v, want ErrTextChatOff", err)
	}
	if _, err := settings.Patch(context.Background(), 1, map[string]string{VoiceTextChatEnabledKey: "false"}); err != nil {
		t.Fatalf("turn the switch off: %v", err)
	}
	setChannelTextChat(t, database, vcChatChannel, db.TextChatOn)
	mustDo(t, "send into a channel set on while the server is off", voiceChatSend(svc, 1, "kept on"))
	setChannelTextChat(t, database, vcChatChannel, nil)
	if err := voiceChatSend(svc, 1, "follows the server"); !errors.Is(err, ErrTextChatOff) {
		t.Fatalf("send into a following channel with the server off = %v, want ErrTextChatOff", err)
	}
}

func TestVoiceTextChat_EditRefusedWhileOff(t *testing.T) {
	t.Parallel()
	svc, _, database := newVoiceTextChatFixture(t)
	res, err := svc.SendMessage(context.Background(), SendMessageParams{
		ChannelID: vcChatChannel, UserID: 1, Username: "u", RoleName: "member", Content: "hello",
	})
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	setChannelTextChat(t, database, vcChatChannel, db.TextChatOff)
	if _, err := svc.EditMessage(context.Background(), 1, res.MessageID, "edited"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("edit while chat is off = %v, want ErrForbidden", err)
	}
}

func TestVoiceTextChat_TextChannelsIgnoreTheSwitch(t *testing.T) {
	t.Parallel()
	svc, settings, _ := newVoiceTextChatFixture(t)
	if _, err := settings.Patch(context.Background(), 1, map[string]string{VoiceTextChatEnabledKey: "false"}); err != nil {
		t.Fatalf("turn the switch off: %v", err)
	}
	if _, err := svc.SendMessage(context.Background(), SendMessageParams{
		ChannelID: 10, UserID: 1, Username: "u", RoleName: "member", Content: "text channel",
	}); err != nil {
		t.Fatalf("send into a text channel with voice chat off: %v", err)
	}
}

// TestOnByDefaultSwitches_Reads covers every switch that is on unless a row says false.
func TestOnByDefaultSwitches_Reads(t *testing.T) {
	t.Parallel()
	switches := map[string]struct {
		read     func(string) bool
		fromRead func(string, error) (bool, error)
	}{
		VoiceTextChatEnabledKey: {VoiceTextChatEnabled, VoiceTextChatEnabledFromRead},
		VoiceVideoFECEnabledKey: {VoiceVideoFECEnabled, VoiceVideoFECEnabledFromRead},
	}
	for key, sw := range switches {
		for stored, want := range map[string]bool{"": true, "true": true, "1": true, "false": false, "0": false, "junk": true} {
			if got := sw.read(stored); got != want {
				t.Errorf("%s: read(%q) = %v, want %v", key, stored, got, want)
			}
		}
		if on, err := sw.fromRead("false", nil); on || err != nil {
			t.Errorf("%s: stored false = %v, %v, want off and no error", key, on, err)
		}
		if on, err := sw.fromRead("", db.ErrNotFound); !on || err != nil {
			t.Errorf("%s: missing row = %v, %v, want on and no error", key, on, err)
		}
		if on, err := sw.fromRead("", errors.New("disk")); !on || err == nil || !strings.Contains(err.Error(), key) {
			t.Errorf("%s: failed read = %v, %v, want on and the error naming the key", key, on, err)
		}
	}
}

func TestTextChatOpen(t *testing.T) {
	t.Parallel()
	voice := func(choice string) *db.Channel {
		return &db.Channel{Type: "voice", TextChat: choice}
	}
	cases := []struct {
		name     string
		ch       *db.Channel
		serverOn bool
		want     bool
	}{
		{"text channel, server off", &db.Channel{Type: "text"}, false, true},
		{"voice follows on", voice(""), true, true},
		{"voice follows off", voice(""), false, false},
		{"voice on, server off", voice(db.TextChatOn), false, true},
		{"voice off, server on", voice(db.TextChatOff), true, false},
	}
	for _, c := range cases {
		if got := TextChatOpen(c.ch, c.serverOn); got != c.want {
			t.Errorf("%s: TextChatOpen = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestNormalizeTextChat(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{"": "", "ON": "on", "off": "off"} {
		if got, err := NormalizeTextChat("text_chat", in); err != nil || got != want {
			t.Errorf("NormalizeTextChat(%q) = %q, %v, want %q", in, got, err, want)
		}
	}
	if _, err := NormalizeTextChat("text_chat", "maybe"); !errors.Is(err, ErrBadRequest) {
		t.Errorf("NormalizeTextChat(maybe) = %v, want ErrBadRequest", err)
	}
}
