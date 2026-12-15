package admin_test

import (
	"context"
	"net/http"
	"slices"
	"strconv"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// The server default notification level is MANAGE_SERVER's: a save hands the hub the stored value so it can
// tell open clients, and a refused value changes nothing and tells nobody.
func TestPatchSettings_DefaultNotificationLevel_AppliesAndNotifiesHub(t *testing.T) {
	database := testdb.Open(t)
	hub := &mockHub{}
	handler := admin.NewAdminAPI(database, "1.0.0", hub, nil, nil, nil, newTestServices(database))
	_, manageToken := createRoleUser(t, database, 20, "ServerAdmin", permissions.ManageServer, 50, "ndmanager")

	steps := []struct {
		value, stored string
		want          []string
	}{
		{"mentions", "mentions", []string{"mentions"}},
		{"ALL", "all", []string{"mentions", "all"}},
		{"", "", []string{"mentions", "all", ""}},
	}
	for _, s := range steps {
		w := doRequest(t, handler, http.MethodPatch, "/settings", manageToken, map[string]string{"default_notification_level": s.value})
		if w.Code != http.StatusOK {
			t.Fatalf("PATCH default_notification_level=%q = %d, want 200; body: %s", s.value, w.Code, w.Body.String())
		}
		if got, err := database.GetSetting(context.Background(), "default_notification_level"); err != nil || got != s.stored {
			t.Errorf("stored after %q = %q, %v; want %q", s.value, got, err, s.stored)
		}
		if !slices.Equal(hub.notificationDefaults, s.want) {
			t.Fatalf("after %q the hub was told %v, want %v", s.value, hub.notificationDefaults, s.want)
		}
	}

	if w := doRequest(t, handler, http.MethodPatch, "/settings", manageToken, map[string]string{"default_notification_level": "nothing"}); w.Code != http.StatusBadRequest {
		t.Errorf("PATCH an invalid level = %d, want 400; body: %s", w.Code, w.Body.String())
	}
	if len(hub.notificationDefaults) != 3 {
		t.Errorf("a refused save told the hub: %v", hub.notificationDefaults)
	}

	// An unrelated save tells the hub nothing about it.
	if w := doRequest(t, handler, http.MethodPatch, "/settings", manageToken, map[string]string{"motd": "hello"}); w.Code != http.StatusOK {
		t.Fatalf("PATCH motd = %d; body: %s", w.Code, w.Body.String())
	}
	if len(hub.notificationDefaults) != 3 {
		t.Errorf("an unrelated save told the hub: %v", hub.notificationDefaults)
	}
}

func TestChannels_DefaultNotificationLevel_CreatePatchBroadcast(t *testing.T) {
	database, hub, handler, token := newAdminHarnessWithHub(t)

	w := doRequest(t, handler, http.MethodPost, "/channels", token, map[string]any{
		"name": "news", "type": "text", "default_notification_level": "mentions",
	})
	expectStatus(t, w, http.StatusCreated)
	created := decodeBody[map[string]any](t, w)
	if created["default_notification_level"] != "mentions" {
		t.Fatalf("created channel level = %v, want mentions", created["default_notification_level"])
	}
	id := strconv.Itoa(int(created["id"].(float64)))
	if len(hub.channelCreates) != 1 || hub.channelCreates[0].DefaultNotificationLevel != "mentions" {
		t.Fatalf("channel_create broadcast = %+v, want the level", hub.channelCreates)
	}

	// An edit that does not name the level keeps it.
	w = doRequest(t, handler, http.MethodPatch, "/channels/"+id, token, map[string]any{"topic": "daily"})
	expectStatus(t, w, http.StatusOK)
	if got := decodeBody[map[string]any](t, w)["default_notification_level"]; got != "mentions" {
		t.Fatalf("level after an unrelated edit = %v, want mentions", got)
	}

	w = doRequest(t, handler, http.MethodPatch, "/channels/"+id, token, map[string]any{"default_notification_level": "all"})
	expectStatus(t, w, http.StatusOK)
	if n := len(hub.channelUpdates); n == 0 || hub.channelUpdates[n-1].DefaultNotificationLevel != "all" {
		t.Fatalf("channel_update broadcast = %+v, want the new level", hub.channelUpdates)
	}

	w = doRequest(t, handler, http.MethodPatch, "/channels/"+id, token, map[string]any{"default_notification_level": ""})
	expectStatus(t, w, http.StatusOK)
	if _, present := decodeBody[map[string]any](t, w)["default_notification_level"]; present {
		t.Error("a channel set back to follow the server still carries the key")
	}

	w = doRequest(t, handler, http.MethodPatch, "/channels/"+id, token, map[string]any{"default_notification_level": "nothing"})
	expectStatus(t, w, http.StatusBadRequest)
	w = doRequest(t, handler, http.MethodPost, "/channels", token, map[string]any{
		"name": "bad", "type": "text", "default_notification_level": "loud",
	})
	expectStatus(t, w, http.StatusBadRequest)
	if ch, _ := database.GetChannel(context.Background(), int64(created["id"].(float64))); ch.DefaultNotificationLevel != "" {
		t.Errorf("a refused edit left level %q", ch.DefaultNotificationLevel)
	}
}
