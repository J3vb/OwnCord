package api_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// Only the room's owner may rename it or set its limit; a plain voice channel is no room.
func TestPatchTempRoom_OwnerOnly(t *testing.T) {
	ctx := context.Background()
	database, router, ownerToken, owner, hubID := newChannelEnv(t, "room-owner", 4, "Join to talk", "voice")
	otherToken := chTestCreateToken(t, database, "room-guest", 4)
	if err := database.SetChannelJoinToCreate(ctx, hubID, true); err != nil {
		t.Fatal(err)
	}
	roomID, _, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: owner.ID, HubID: hubID, Name: "room-owner's room", Max: 50})
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/v1/channels/" + strconv.FormatInt(roomID, 10) + "/room"
	body := map[string]any{"name": "Squad", "voice_max_users": 3}

	if w := doAPIJSON(t, router, http.MethodPatch, path, otherToken, body); w.Code != http.StatusNotFound {
		t.Fatalf("guest: status = %d, want 404, as for a channel that is not a room; body: %s", w.Code, w.Body.String())
	}
	w := doAPIJSON(t, router, http.MethodPatch, path, ownerToken, body)
	if w.Code != http.StatusOK {
		t.Fatalf("owner: status = %d; body: %s", w.Code, w.Body.String())
	}
	var got struct {
		Name          string `json:"name"`
		VoiceMaxUsers int    `json:"voice_max_users"`
		TempRoom      bool   `json:"temp_room"`
		TempOwnerID   int64  `json:"temp_owner_id"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Name != "Squad" || got.VoiceMaxUsers != 3 || !got.TempRoom || got.TempOwnerID != owner.ID {
		t.Fatalf("response = %+v", got)
	}
	hubPath := "/api/v1/channels/" + strconv.FormatInt(hubID, 10) + "/room"
	if w := doAPIJSON(t, router, http.MethodPatch, hubPath, ownerToken, body); w.Code != http.StatusNotFound {
		t.Fatalf("hub: status = %d, want 404", w.Code)
	}
	if w := doAPIJSON(t, router, http.MethodPatch, path, ownerToken, map[string]any{"voice_max_users": 1000}); w.Code != http.StatusBadRequest {
		t.Fatalf("limit past the bound: status = %d, want 400", w.Code)
	}
}
