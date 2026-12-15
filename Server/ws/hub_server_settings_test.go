package ws

// hub_server_settings_test.go: the generic client settings path. A save hands the hub its keys; the hub sends
// one server_settings frame with the client settings it changed (plus the older per-setting frames), and
// auth_ok carries every client setting.

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

// serverSettingsFrames returns each queued server_settings frame's settings and the types of every frame, and
// fails on a sequenced server_settings frame.
func serverSettingsFrames(t *testing.T, c *Client) (settings []map[string]any, types []string) {
	t.Helper()
	for _, raw := range drain(c.send) {
		var f struct {
			Type    string                `json:"type"`
			Seq     json.RawMessage       `json:"seq"`
			Payload serverSettingsPayload `json:"payload"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatalf("frame %s: %v", raw, err)
		}
		types = append(types, f.Type)
		if f.Type != MsgTypeServerSettings {
			continue
		}
		if f.Seq != nil {
			t.Fatalf("server_settings carries seq %s: %s", f.Seq, raw)
		}
		settings = append(settings, f.Payload.Settings)
	}
	return settings, types
}

func TestServerSettings_FrameCarriesOnlyChangedClientKeys(t *testing.T) {
	t.Parallel()
	h, database, connect := presenceBatchHub(t)
	a := connect("ssframea", true)
	settle(t, h)
	drain(a.send)
	before := atomic.LoadUint64(&h.seq)
	ctx := context.Background()
	if err := database.SetSetting(ctx, service.VoiceTextChatEnabledKey, "false"); err != nil {
		t.Fatal(err)
	}
	h.ApplySavedSettings(map[string]string{service.VoiceTextChatEnabledKey: "false", "motd": "hi"})
	settings, types := serverSettingsFrames(t, a)
	if len(settings) != 1 || !maps.Equal(settings[0], map[string]any{service.VoiceTextChatEnabledKey: false}) {
		t.Fatalf("server_settings frames = %v, want one with only the switch off", settings)
	}
	// server_settings first, then the frame older apps follow.
	if !slices.Equal(types, []string{MsgTypeServerSettings, MsgTypeVoiceTextChat}) {
		t.Fatalf("frame types = %v", types)
	}
	if after := atomic.LoadUint64(&h.seq); after != before {
		t.Fatalf("seq moved %d -> %d: the frame was sequenced", before, after)
	}
	// A save of no client setting sends nothing.
	h.ApplySavedSettings(map[string]string{"motd": "hello"})
	if settings, types := serverSettingsFrames(t, a); len(settings) != 0 || len(types) != 0 {
		t.Fatalf("a save of no client setting sent %v", types)
	}
}

// One save that turns game activity off and sets the video cap: the shown game is gone when the save returns,
// one server_settings frame carries both keys (the cap in kbps), and each older frame follows it.
func TestServerSettings_MultiKeySaveClearsGamesAndSendsBoth(t *testing.T) {
	t.Parallel()
	h, database, connect := presenceBatchHub(t)
	player := connect("ssmultiplayer", true)
	watcher := connect("ssmultiwatcher", true)
	settle(t, h)
	sendActivity(t, h, player, "Factorio")
	drain(player.send)
	drain(watcher.send)
	ctx := context.Background()
	saved := map[string]string{service.GameActivityEnabledKey: "false", service.VoiceMaxVideoKbpsKey: "2500"}
	for key, value := range saved {
		if err := database.SetSetting(ctx, key, value); err != nil {
			t.Fatal(err)
		}
	}
	h.ApplySavedSettings(saved)
	if player.livePresence().activity != nil {
		t.Fatal("the save returned with the game still shown")
	}
	settings, types := serverSettingsFrames(t, watcher)
	want := map[string]any{service.GameActivityEnabledKey: false, service.VoiceMaxVideoKbpsKey: float64(2500)}
	if len(settings) != 1 || !maps.Equal(settings[0], want) {
		t.Fatalf("server_settings frames = %v, want one with %v", settings, want)
	}
	direct := slices.DeleteFunc(types, func(ty string) bool { return ty == MsgTypePresence })
	if !slices.Equal(direct, []string{MsgTypeServerSettings, MsgTypeGameActivityPolicy, MsgTypeVideoBitrateCap}) {
		t.Fatalf("frame types = %v", types)
	}
	if got := testVideoBitrateCap(h); got != 2_500_000 {
		t.Fatalf("video cap = %d, want 2500000", got)
	}
}

// auth_ok's server_settings holds every client setting, the defaults while nothing is stored.
func TestServerSettings_AuthOkCarriesEveryClientSetting(t *testing.T) {
	t.Parallel()
	h, _, _ := presenceBatchHub(t)
	var env struct {
		Payload struct {
			Settings map[string]any `json:"server_settings"`
		} `json:"payload"`
	}
	raw := h.buildAuthOK(context.Background(), &db.User{ID: 1, Username: "ssauth"}, "member", nil, "none")
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	if got := slices.Sorted(maps.Keys(env.Payload.Settings)); !slices.Equal(got, slices.Sorted(slices.Values(service.ClientSettingKeys()))) {
		t.Fatalf("auth_ok server_settings keys = %v, want %v", got, service.ClientSettingKeys())
	}
	// JSON numbers decode as float64.
	want := map[string]any{
		service.DefaultNotificationLevelKey: "", service.VoiceTextChatEnabledKey: true,
		service.GameActivityEnabledKey: true, service.VoiceMaxVideoKbpsKey: float64(0),
		service.VoiceVideoFECEnabledKey: true,
	}
	if !maps.Equal(env.Payload.Settings, want) {
		t.Fatalf("auth_ok server_settings = %v, want %v", env.Payload.Settings, want)
	}
}

// A save of one client setting keeps the others: auth_ok after two saves of different keys carries both, in
// server_settings and in the older fields.
func TestServerSettings_SaveKeepsOtherSettings(t *testing.T) {
	t.Parallel()
	h, database, _ := presenceBatchHub(t)
	ctx := context.Background()
	for key, value := range map[string]string{service.DefaultNotificationLevelKey: "all", service.VoiceTextChatEnabledKey: "false"} {
		if err := database.SetSetting(ctx, key, value); err != nil {
			t.Fatal(err)
		}
		h.ApplySavedSettings(map[string]string{key: value})
	}
	var env struct {
		Payload struct {
			Settings map[string]any `json:"server_settings"`
			Default  struct {
				Level string `json:"level"`
			} `json:"notification_default"`
			Chat struct {
				Enabled bool `json:"enabled"`
			} `json:"voice_text_chat"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(h.buildAuthOK(ctx, &db.User{ID: 1, Username: "sskeep"}, "member", nil, "buffer"), &env); err != nil {
		t.Fatal(err)
	}
	got := env.Payload.Settings
	if got[service.DefaultNotificationLevelKey] != "all" || got[service.VoiceTextChatEnabledKey] != false ||
		env.Payload.Default.Level != "all" || env.Payload.Chat.Enabled {
		t.Fatalf("auth_ok after two saves = %+v, want both kept", env.Payload)
	}
}

// failingSettingStub fails every read of key while err is set.
type failingSettingStub struct {
	real SettingsReader
	key  string
	err  error
}

func (s *failingSettingStub) Setting(ctx context.Context, key string) (string, error) {
	if key == s.key && s.err != nil {
		return "", s.err
	}
	return s.real.Setting(ctx, key)
}

// hubWithFailedReread is a hub whose reads of key fail from now on (it was built with them working), and
// its captured warn log.
func hubWithFailedReread(t *testing.T, key string) (*Hub, *lockedBuffer) {
	t.Helper()
	database := newTeardownTestDB(t)
	stub := &failingSettingStub{real: service.NewSettingsService(database), key: key}
	h := newTestHubWith(t, HubOptions{DB: database, Settings: stub})
	buf := captureWarns(t)
	stub.err = errors.New("settings read failed")
	return h, buf
}

// setTestServerSetting sets one client setting in the hub's map directly, as a test seam.
func setTestServerSetting(h *Hub, key string, value any) {
	next := maps.Clone(h.settings.server.get())
	next[key] = value
	h.settings.server.set(next)
}

// testVideoBitrateCap is the video cap auth_ok carries, in bits per second.
func testVideoBitrateCap(h *Hub) int {
	return videoBitrateCapBits(h.settings.server.get())
}

// setTestGameActivity sets the game activity switch directly, as a test seam.
func setTestGameActivity(h *Hub, on bool) {
	setTestServerSetting(h, service.GameActivityEnabledKey, on)
}
