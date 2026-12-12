package ws

import (
	"context"
	"log/slog"
	"time"

	"github.com/J3vb/OwnCord/Server/service"
)

const voiceTextChatReadTimeout = 5 * time.Second

// readVoiceTextChat reads the stored switch; a missing row is on, and so is a failed read, whose error is
// returned for the caller to log.
func (h *Hub) readVoiceTextChat(ctx context.Context) (bool, error) {
	return service.VoiceTextChatEnabledFromRead(h.settings.cache.Reader().Setting(ctx, service.VoiceTextChatEnabledKey))
}

// initVoiceTextChat sets the switch from the stored setting at build; an unreadable setting leaves it on and
// warns.
func (h *Hub) initVoiceTextChat() {
	ctx, cancel := context.WithTimeout(context.Background(), voiceTextChatReadTimeout)
	defer cancel()
	on, err := h.readVoiceTextChat(ctx)
	if err != nil {
		slog.Warn("voice_text_chat: reading the setting failed", "stage", "init", "error", err)
	}
	h.settings.voiceTextChat.Store(on)
}

// ApplyVoiceTextChat makes the hub follow the saved switch: re-read the stored value (saved if that fails),
// keep it for auth_ok, and send voice_text_chat to every client so open apps hide or show the chat without a
// reconnect. Unsequenced and direct, like notification_default, and for the same reasons: auth_ok carries the
// value on every connect and resume, the value is stored before the client snapshot, and saves are
// serialised under uploadPolicyMu and re-read under it. Lock order: uploadPolicyMu, the settings read,
// Hub.mu (read), then the client leaves.
func (h *Hub) ApplyVoiceTextChat(saved bool) {
	h.settings.uploadPolicyMu.Lock()
	defer h.settings.uploadPolicyMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), voiceTextChatReadTimeout)
	defer cancel()
	on, err := h.readVoiceTextChat(ctx)
	if err != nil {
		slog.Warn("voice_text_chat: reading the setting failed", "stage", "apply", "error", err)
		on = saved
	}
	h.settings.voiceTextChat.Store(on)
	msg := buildVoiceTextChat(on)
	for _, c := range h.clientSnapshot() {
		c.trySendMsg(msg)
	}
}
