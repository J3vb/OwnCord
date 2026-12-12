package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// VoiceTextChatEnabledKey is the server switch for the chat of every voice channel ("true"/"false"); a missing
// row means on. A voice channel's own text_chat ("on"/"off") overrides it; "" follows it.
const VoiceTextChatEnabledKey = "voice_text_chat_enabled"

const voiceTextChatCacheTTL = 30 * time.Second

// ErrTextChatOff refuses a message into a voice channel whose chat is turned off.
var ErrTextChatOff = fmt.Errorf("%w: text chat is turned off in this voice channel", ErrForbidden)

// VoiceTextChatEnabled reads a stored value: on when blank or unparseable, so a damaged row never hides the
// chat on a guess (the admin panel writes only "true" or "false").
func VoiceTextChatEnabled(stored string) bool {
	if strings.TrimSpace(stored) == "" {
		return true
	}
	v, err := parseBooleanSettingValue(stored)
	return err != nil || v
}

// VoiceTextChatEnabledFromRead interprets a read of VoiceTextChatEnabledKey: a missing row is on; any other
// error is on too, returned for the caller to log.
func VoiceTextChatEnabledFromRead(stored string, err error) (enabled bool, readErr error) {
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return true, nil
		}
		return true, fmt.Errorf("read %s: %w", VoiceTextChatEnabledKey, err)
	}
	return VoiceTextChatEnabled(stored), nil
}

// TextChatOpen reports whether ch takes messages as far as the text chat switch goes: every channel that is
// not a voice channel does; a voice channel follows its own choice, else the server switch.
func TextChatOpen(ch *db.Channel, serverOn bool) bool {
	if ch == nil || ch.Type != "voice" {
		return true
	}
	switch ch.TextChat {
	case db.TextChatOn:
		return true
	case db.TextChatOff:
		return false
	}
	return serverOn
}

// NormalizeTextChat lower-cases and trims a voice channel's text chat choice: "on", "off", or "" to follow
// the server switch.
func NormalizeTextChat(field, v string) (string, error) {
	choice := strings.ToLower(strings.TrimSpace(v))
	if !db.ValidTextChat(choice) {
		return "", fmt.Errorf("%s must be on, off, or empty to follow the server%.0w", field, ErrBadRequest)
	}
	return choice, nil
}

// textChatAuditSuffix names a change of a channel's text chat choice for the audit row; "" when unchanged.
func textChatAuditSuffix(before, after string) string {
	if before == after {
		return ""
	}
	if after == "" {
		return ", text chat follows the server"
	}
	return ", text chat " + after
}

// writtenTextChat is the choice of the row an update wrote, or the requested one when that row could not be
// read back.
func writtenTextChat(written *db.Channel, requested string) string {
	if written == nil {
		return requested
	}
	return written.TextChat
}

// voiceTextChat caches the server switch for the send path; a settings save forgets it.
type voiceTextChat struct {
	st    settingGetter
	cache settingCache[bool]
}

// enabled is the server switch. A nil receiver (a bare test service) is on.
func (v *voiceTextChat) enabled(ctx context.Context) bool {
	if v == nil {
		return true
	}
	if on, ok := v.cache.get(voiceTextChatCacheTTL); ok {
		return on
	}
	gen := v.cache.begin()
	on, err := VoiceTextChatEnabledFromRead(v.st.GetSetting(ctx, VoiceTextChatEnabledKey))
	if err != nil {
		slog.Warn("voice_text_chat_enabled: reading the setting failed, chat stays on", "error", err)
		return on
	}
	v.cache.put(gen, on)
	return on
}

// forget drops the cached switch after a settings save.
func (v *voiceTextChat) forget() {
	if v != nil {
		v.cache.forget()
	}
}

// requireTextChatOpen refuses (ErrTextChatOff) a write into a voice channel whose chat is turned off.
func (s *MessageService) requireTextChatOpen(ctx context.Context, ch *db.Channel) error {
	if ch == nil || ch.Type != "voice" {
		return nil
	}
	if !TextChatOpen(ch, s.voiceTextChat.enabled(ctx)) {
		return ErrTextChatOff
	}
	return nil
}
