package ws

// hub_notification_default_test.go: the admin's server default notification level. The setting is the
// admin's; the hub holds the value auth_ok reads and tells connected clients with the unsequenced
// notification_default frame after each save.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
)

// saveNotificationDefault stores the default the way the admin PATCH does and hands it to the hub, which
// re-reads the stored value.
func saveNotificationDefault(t *testing.T, h *Hub, database *db.DB, level string) {
	t.Helper()
	if err := database.SetSetting(context.Background(), service.DefaultNotificationLevelKey, level); err != nil {
		t.Errorf("SetSetting: %v", err)
		return
	}
	h.ApplySavedSettings(map[string]string{service.DefaultNotificationLevelKey: level})
}

// notificationDefaultFrames returns the level each queued notification_default frame carries, and fails on a
// sequenced one.
func notificationDefaultFrames(t *testing.T, c *Client) []string {
	t.Helper()
	var out []string
	for _, raw := range drain(c.send) {
		var f struct {
			Type    string          `json:"type"`
			Seq     json.RawMessage `json:"seq"`
			Payload struct {
				Level *string `json:"level"`
			} `json:"payload"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatalf("frame %s: %v", raw, err)
		}
		if f.Type != MsgTypeNotificationDefault {
			continue
		}
		if f.Seq != nil {
			t.Fatalf("notification_default carries seq %s: %s", f.Seq, raw)
		}
		if f.Payload.Level == nil {
			t.Fatalf("notification_default has no level: %s", raw)
		}
		out = append(out, *f.Payload.Level)
	}
	return out
}

func authOKNotificationDefault(t *testing.T, h *Hub, u *db.User, replaySource string) string {
	t.Helper()
	var env struct {
		Payload struct {
			Default *struct {
				Level string `json:"level"`
			} `json:"notification_default"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(h.buildAuthOK(context.Background(), u, "member", nil, replaySource), &env); err != nil {
		t.Fatal(err)
	}
	if env.Payload.Default == nil {
		t.Fatalf("auth_ok (%s) has no notification_default", replaySource)
	}
	return env.Payload.Default.Level
}

func TestNotificationDefault_FrameUnsequencedToAll(t *testing.T) {
	h, database, connect := presenceBatchHub(t)
	a := connect("ndframea", true)
	b := connect("ndframeb", true)
	settle(t, h)
	drain(a.send)
	drain(b.send)
	before := atomic.LoadUint64(&h.seq)

	saveNotificationDefault(t, h, database, "mentions")
	for _, c := range []*Client{a, b} {
		if got := notificationDefaultFrames(t, c); len(got) != 1 || got[0] != "mentions" {
			t.Fatalf("client %d frames = %v, want one mentions", c.userID, got)
		}
	}
	if after := atomic.LoadUint64(&h.seq); after != before {
		t.Fatalf("seq moved %d -> %d: the frame was sequenced", before, after)
	}

	// Cleared: the stored blank reads as no default.
	saveNotificationDefault(t, h, database, "")
	for _, c := range []*Client{a, b} {
		if got := notificationDefaultFrames(t, c); len(got) != 1 || got[0] != "" {
			t.Fatalf("client %d frames after clearing = %v, want one empty level", c.userID, got)
		}
	}
}

// A resume gets no ready, so auth_ok carries the default on every tier; a server that never had one says none.
func TestNotificationDefault_AuthOkCarriesLevel_ConnectAndResume(t *testing.T) {
	h, database, _ := presenceBatchHub(t)
	u := &db.User{ID: 1, Username: "ndauth"}
	for _, source := range []string{"none", "buffer", "db"} {
		if got := authOKNotificationDefault(t, h, u, source); got != "" {
			t.Errorf("auth_ok (%s) level = %q with no setting, want empty", source, got)
		}
	}
	saveNotificationDefault(t, h, database, "all")
	for _, source := range []string{"none", "buffer", "db"} {
		if got := authOKNotificationDefault(t, h, u, source); got != "all" {
			t.Errorf("auth_ok (%s) level = %q, want all", source, got)
		}
	}
}

// Two saves close together and connections registering meanwhile all end on the last save.
func TestNotificationDefault_ConcurrentSaves_EndOnLast(t *testing.T) {
	h, database, connect := presenceBatchHub(t)
	const conns = 8
	clients := make([]*Client, conns)
	auths := make([]string, conns)
	var wg sync.WaitGroup
	wg.Go(func() {
		for _, level := range []string{"all", "mentions", "all", "mentions"} {
			saveNotificationDefault(t, h, database, level)
		}
	})
	for i := range conns {
		wg.Go(func() {
			c := connect("ndrace"+string(rune('a'+i)), true)
			clients[i] = c
			auths[i] = authOKNotificationDefault(t, h, c.user, "none")
		})
	}
	wg.Wait()
	for i, c := range clients {
		got := auths[i]
		if frames := notificationDefaultFrames(t, c); len(frames) > 0 {
			got = frames[len(frames)-1]
		}
		if got != "mentions" {
			t.Errorf("connection %d ended on %q, want the last save mentions", i, got)
		}
	}
}

type notificationDefaultSettingsStub struct {
	real SettingsReader
	err  error
}

func (s *notificationDefaultSettingsStub) Setting(ctx context.Context, key string) (string, error) {
	if key == service.DefaultNotificationLevelKey && s.err != nil {
		return "", s.err
	}
	return s.real.Setting(ctx, key)
}

// The PATCH committed but the hub's re-read fails: the value the admin just saved is used.
func TestNotificationDefault_ApplyReadErrorUsesSavedValue(t *testing.T) {
	database := newTeardownTestDB(t)
	stub := &notificationDefaultSettingsStub{real: service.NewSettingsService(database)}
	h := newTestHubWith(t, HubOptions{DB: database, Settings: stub})
	buf := captureWarns(t)
	stub.err = errors.New("settings read failed")

	h.ApplySavedSettings(map[string]string{service.DefaultNotificationLevelKey: "mentions"})
	if got := settingString(h.settings.server.get(), service.DefaultNotificationLevelKey); got != "mentions" {
		t.Fatalf("default after a failed re-read = %q, want the saved mentions", got)
	}
	if !bytes.Contains(buf.Bytes(), []byte("server_settings: reading a setting failed")) || !bytes.Contains(buf.Bytes(), []byte("stage=apply")) {
		t.Fatalf("warn log = %q, want the apply warning", buf.String())
	}
	// A saved value that is not a level is no default, never a bogus level on the wire.
	h.ApplySavedSettings(map[string]string{service.DefaultNotificationLevelKey: "nothing"})
	if got := settingString(h.settings.server.get(), service.DefaultNotificationLevelKey); got != "" {
		t.Fatalf("default from an invalid saved value = %q, want empty", got)
	}
}

func TestNotificationDefault_InitReadsStoredValue(t *testing.T) {
	database := newTeardownTestDB(t)
	if err := database.SetSetting(context.Background(), service.DefaultNotificationLevelKey, "all"); err != nil {
		t.Fatal(err)
	}
	h := newTestHubWith(t, HubOptions{DB: database})
	if got := settingString(h.settings.server.get(), service.DefaultNotificationLevelKey); got != "all" {
		t.Fatalf("default at start = %q, want all", got)
	}
	// A hand-edited row that is not a level reads as none.
	db2 := newTeardownTestDB(t)
	if err := db2.SetSetting(context.Background(), service.DefaultNotificationLevelKey, "loud"); err != nil {
		t.Fatal(err)
	}
	if got := settingString(newTestHubWith(t, HubOptions{DB: db2}).settings.server.get(), service.DefaultNotificationLevelKey); got != "" {
		t.Fatalf("default from an invalid row = %q, want empty", got)
	}
}

func TestNotificationDefault_InitReadErrorMeansNone(t *testing.T) {
	database := newTeardownTestDB(t)
	buf := captureWarns(t)
	h := newTestHubWith(t, HubOptions{
		DB:       database,
		Settings: &notificationDefaultSettingsStub{real: service.NewSettingsService(database), err: errors.New("settings read failed")},
	})
	if got := settingString(h.settings.server.get(), service.DefaultNotificationLevelKey); got != "" {
		t.Fatalf("default after an unreadable setting = %q, want empty", got)
	}
	if !bytes.Contains(buf.Bytes(), []byte("stage=init")) {
		t.Fatalf("warn log = %q, want the init warning", buf.String())
	}
}

// channel_create and channel_update carry the channel's default, and leave the key out while the channel
// follows the server default, which is how a client learns it was cleared.
func TestChannelPayload_DefaultNotificationLevel(t *testing.T) {
	set := &db.Channel{ID: 1, Name: "news", Type: "text"}
	set.DefaultNotificationLevel = db.NotificationLevelMentions
	raw, err := json.Marshal(channelPayloadFrom(set, false))
	if err != nil {
		t.Fatal(err)
	}
	var withLevel map[string]any
	if err := json.Unmarshal(raw, &withLevel); err != nil {
		t.Fatal(err)
	}
	if withLevel["default_notification_level"] != "mentions" {
		t.Errorf("payload level = %v, want mentions", withLevel["default_notification_level"])
	}

	raw, err = json.Marshal(channelPayloadFrom(&db.Channel{ID: 2, Name: "general", Type: "text"}, false))
	if err != nil {
		t.Fatal(err)
	}
	var without map[string]any
	if err := json.Unmarshal(raw, &without); err != nil {
		t.Fatal(err)
	}
	if _, present := without["default_notification_level"]; present {
		t.Errorf("payload of a channel with no default carries the key: %s", raw)
	}
}
