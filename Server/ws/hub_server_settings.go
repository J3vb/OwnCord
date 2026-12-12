package ws

import (
	"context"
	"log/slog"
	"maps"
	"sync/atomic"
	"time"

	"github.com/J3vb/OwnCord/Server/service"
)

// serverSettingsState holds the client settings (service.ClientSettingKeys) auth_ok carries as
// server_settings. The map is replaced whole, never changed in place: written only under
// hubSettings.uploadPolicyMu (and once at build), read lock-free by auth_ok.
type serverSettingsState struct {
	snap atomic.Pointer[map[string]any]
}

// get returns the current values; the map is shared, so callers must not change it.
func (s *serverSettingsState) get() map[string]any {
	if p := s.snap.Load(); p != nil {
		return *p
	}
	return map[string]any{}
}

func (s *serverSettingsState) set(values map[string]any) { s.snap.Store(&values) }

// settingBool and settingString read one value of a loaded map; a key not held (or of another type) is the
// zero value.
func settingBool(values map[string]any, key string) bool {
	v, _ := values[key].(bool)
	return v
}

func settingString(values map[string]any, key string) string {
	v, _ := values[key].(string)
	return v
}

const serverSettingsReadTimeout = 5 * time.Second

// readServerSetting reads one client setting through the settings cache's reader. A failed read returns the
// setting's safe fallback with the error.
func (h *Hub) readServerSetting(ctx context.Context, key string) (any, error) {
	stored, readErr := h.settings.cache.Reader().Setting(ctx, key)
	value, _, err := service.ClientSettingValue(key, stored, readErr)
	return value, err
}

// initServerSettings reads every client setting at build; an unreadable one takes its safe fallback and
// warns.
func (h *Hub) initServerSettings() {
	ctx, cancel := context.WithTimeout(context.Background(), serverSettingsReadTimeout)
	defer cancel()
	keys := service.ClientSettingKeys()
	values := make(map[string]any, len(keys))
	for _, key := range keys {
		v, err := h.readServerSetting(ctx, key)
		if err != nil {
			slog.Warn("server_settings: reading a setting failed", "key", key, "stage", "init", "error", err)
		}
		values[key] = v
	}
	h.settings.server.set(values)
}

// ApplySavedSettings makes the hub follow a settings save. saved is the save's keys with their stored
// values; keys that are not client settings are ignored. Each client setting saved is re-read (the saved
// value if that fails), the new values replace the ones auth_ok carries, and every client gets one
// server_settings frame with the changed keys, plus the older per-setting frames for apps that predate it.
//
// Unsequenced and direct, like upload_policy: auth_ok carries every value on each connect and resume, so a
// replayed older frame could only overwrite a newer one. The values are stored before the client snapshot:
// a connection registered after builds auth_ok from the new values, and one in the snapshot gets the frames
// on a queue that drains after its auth_ok. Saves are serialised end to end (uploadPolicyMu, which orders
// every settings broadcast) and re-read under it, so two close together leave the database's last one.
// Lock order: uploadPolicyMu, the settings reads, Hub.mu (read), then the client leaves. The reads run
// against Background with one shared bound (HubBroadcaster carries no context); a key whose read is cut off
// by it takes the saved value, as a failed read does. A save of no client setting returns before the lock.
func (h *Hub) ApplySavedSettings(saved map[string]string) {
	if !savesClientSetting(saved) {
		return
	}
	h.settings.uploadPolicyMu.Lock()
	defer h.settings.uploadPolicyMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), serverSettingsReadTimeout)
	defer cancel()
	changed := map[string]any{}
	for _, key := range service.ClientSettingKeys() {
		stored, ok := saved[key]
		if !ok {
			continue
		}
		v, err := h.readServerSetting(ctx, key)
		if err != nil {
			slog.Warn("server_settings: reading a setting failed", "key", key, "stage", "apply", "error", err)
			v, _, _ = service.ClientSettingValue(key, stored, nil)
		}
		changed[key] = v
	}
	if len(changed) == 0 {
		return
	}
	next := maps.Clone(h.settings.server.get())
	maps.Copy(next, changed)
	h.settings.server.set(next)
	frames := append([][]byte{buildServerSettings(changed)}, legacySettingFrames(changed)...)
	for _, c := range h.clientSnapshot() {
		for _, f := range frames {
			c.trySendMsg(f)
		}
	}
}

func savesClientSetting(saved map[string]string) bool {
	for _, key := range service.ClientSettingKeys() {
		if _, ok := saved[key]; ok {
			return true
		}
	}
	return false
}

// serverSettingsPayload is the server_settings frame's payload: the client settings a save changed, by key.
// auth_ok's server_settings is the same map with every client setting.
type serverSettingsPayload struct {
	Settings map[string]any `json:"settings"`
}

func buildServerSettings(changed map[string]any) []byte {
	return buildJSON(wsMsg{Type: MsgTypeServerSettings, Payload: serverSettingsPayload{Settings: changed}})
}

// legacySettingFrames builds the per-setting frames apps older than server_settings follow, for the
// changed keys that had one.
func legacySettingFrames(changed map[string]any) [][]byte {
	var frames [][]byte
	if v, ok := changed[service.DefaultNotificationLevelKey].(string); ok {
		frames = append(frames, buildNotificationDefault(v))
	}
	if v, ok := changed[service.VoiceTextChatEnabledKey].(bool); ok {
		frames = append(frames, buildVoiceTextChat(v))
	}
	return frames
}
