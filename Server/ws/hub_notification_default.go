package ws

import (
	"context"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/J3vb/OwnCord/Server/service"
)

// notificationDefaultState is the server-wide default notification level an admin set ("all", "mentions" or
// "" for none). It is written only under hubSettings.uploadPolicyMu (and once at build) and read lock-free
// by auth_ok.
type notificationDefaultState struct {
	level atomic.Pointer[string]
}

func (s *notificationDefaultState) get() string {
	if p := s.level.Load(); p != nil {
		return *p
	}
	return ""
}

func (s *notificationDefaultState) set(level string) { s.level.Store(&level) }

const notificationDefaultReadTimeout = 5 * time.Second

// readNotificationDefault reads the stored server default; a missing row is no default, any other read error
// is returned for the caller to log.
func (h *Hub) readNotificationDefault(ctx context.Context) (string, error) {
	return service.DefaultNotificationLevelFromRead(h.settings.cache.Reader().Setting(ctx, service.DefaultNotificationLevelKey))
}

// initNotificationDefault sets the default from the stored setting at build; an unreadable setting leaves
// none and warns.
func (h *Hub) initNotificationDefault() {
	ctx, cancel := context.WithTimeout(context.Background(), notificationDefaultReadTimeout)
	defer cancel()
	level, err := h.readNotificationDefault(ctx)
	if err != nil {
		slog.Warn("notification_default: reading the setting failed", "stage", "init", "error", err)
	}
	h.settings.notificationDefault.set(level)
}

// ApplyNotificationDefault makes the hub follow the saved default: re-read the stored value (saved if that
// fails), keep it for auth_ok, and send notification_default to every client so open apps follow without a
// reconnect. Unsequenced and direct, like upload_policy: auth_ok carries the value on every connect and
// resume, so a replayed older frame could only overwrite a newer one. The value is stored before the client
// snapshot: a connection registered after builds auth_ok from the new value, and one in the snapshot gets the
// frame on a queue that drains after its auth_ok.
// Saves are serialised end to end (uploadPolicyMu, which orders every settings broadcast) and re-read under
// it, so two close together leave the database's last one. Lock order: uploadPolicyMu, the settings read,
// Hub.mu (read), then the client leaves. The read runs against Background with its own bound.
func (h *Hub) ApplyNotificationDefault(saved string) {
	h.settings.uploadPolicyMu.Lock()
	defer h.settings.uploadPolicyMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), notificationDefaultReadTimeout)
	defer cancel()
	level, err := h.readNotificationDefault(ctx)
	if err != nil {
		slog.Warn("notification_default: reading the setting failed", "stage", "apply", "error", err)
		level = service.DefaultNotificationLevel(saved)
	}
	h.settings.notificationDefault.set(level)
	msg := buildNotificationDefault(level)
	for _, c := range h.clientSnapshot() {
		c.trySendMsg(msg)
	}
}
