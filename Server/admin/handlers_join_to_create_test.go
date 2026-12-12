package admin_test

import (
	"context"
	"net/http"
	"testing"

	"github.com/J3vb/OwnCord/Server/admin"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// The route sits in the ManageChannels group, wants an explicit enabled, broadcasts the
// channel once when the flag moves and nothing when it does not.
func TestJoinToCreateRoute_ManageChannelsAndBroadcast(t *testing.T) {
	ctx := context.Background()
	database := testdb.Open(t)
	hub := &mockHub{}
	handler := admin.NewAdminAPI(database, "1.0.0", hub, nil, nil, nil, newTestServices(database))
	voice, err := database.AdminCreateChannel(ctx, "lounge", "voice", "", "", 0)
	if err != nil {
		t.Fatal(err)
	}
	text, err := database.AdminCreateChannel(ctx, "chat", "text", "", "", 1)
	if err != nil {
		t.Fatal(err)
	}
	memberToken := createMemberUser(t, database)
	_, channelsToken := createRoleUser(t, database, 14, "Channels", permissions.ManageChannels, 50, "chanmanager")
	on := map[string]any{"enabled": true}
	path := "/channels/" + itoa(voice) + "/join-to-create"

	if w := doRequest(t, handler, http.MethodPut, path, memberToken, on); w.Code != http.StatusForbidden {
		t.Fatalf("member: status = %d, want 403", w.Code)
	}
	if w := doRequest(t, handler, http.MethodPut, path, channelsToken, map[string]any{}); w.Code != http.StatusBadRequest {
		t.Fatalf("missing enabled: status = %d, want 400", w.Code)
	}
	if w := doRequest(t, handler, http.MethodPut, "/channels/"+itoa(text)+"/join-to-create", channelsToken, on); w.Code != http.StatusBadRequest {
		t.Fatalf("text channel: status = %d, want 400", w.Code)
	}
	if len(hub.channelUpdates) != 0 {
		t.Fatalf("refused requests broadcast %d channel_updates", len(hub.channelUpdates))
	}
	if w := doRequest(t, handler, http.MethodPut, path, channelsToken, on); w.Code != http.StatusOK {
		t.Fatalf("manage channels: status = %d; body: %s", w.Code, w.Body.String())
	}
	if len(hub.channelUpdates) != 1 || hub.channelUpdates[0].ID != voice || !hub.channelUpdates[0].JoinToCreate {
		t.Fatalf("broadcast = %+v, want channel %d with join_to_create", hub.channelUpdates, voice)
	}
	if w := doRequest(t, handler, http.MethodPut, path, channelsToken, on); w.Code != http.StatusOK || len(hub.channelUpdates) != 1 {
		t.Fatalf("repeat: status = %d, broadcasts = %d, want 200 and still 1", w.Code, len(hub.channelUpdates))
	}
}
