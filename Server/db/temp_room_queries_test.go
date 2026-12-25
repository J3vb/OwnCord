package db_test

import (
	"context"
	"errors"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/internal/testdb"
)

func tempRoomHub(t *testing.T, database *db.DB) int64 {
	t.Helper()
	hub := mustCreateChannel(t, database, "Create", "voice", "", "", 3)
	if err := database.SetChannelJoinToCreate(context.Background(), hub, true); err != nil {
		t.Fatalf("flag hub: %v", err)
	}
	return hub
}

// A first open makes the room next to the hub with the hub's overrides; a second open for
// the same owner returns that room and writes nothing.
func TestOpenTempRoom_CreatesOnceAndCopiesOverrides(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	owner := seedUser(t, database, "room-owner")
	hub := tempRoomHub(t, database)
	if _, err := database.ExecContext(ctx, `INSERT INTO channel_overrides (channel_id, role_id, allow, deny) VALUES (?, 4, 1, 2)`, hub); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `INSERT INTO channel_user_overrides (channel_id, user_id, allow, deny) VALUES (?, ?, 4, 0)`, hub, owner); err != nil {
		t.Fatal(err)
	}

	id, existing, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: owner, HubID: hub, Name: "owner's room", Max: 5})
	if err != nil || existing || id == 0 {
		t.Fatalf("first open: id=%d existing=%v err=%v", id, existing, err)
	}
	ch, err := database.GetChannel(ctx, id)
	if err != nil || ch == nil {
		t.Fatalf("GetChannel: %+v %v", ch, err)
	}
	if !ch.TempRoom || ch.TempOwnerID != owner || ch.JoinToCreate || ch.Name != "owner's room" || ch.Position != 3 || ch.Type != "voice" {
		t.Fatalf("room = %+v, want a voice temp room of %d at position 3", ch, owner)
	}
	roles, err := database.ListChannelRoleOverrides(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range roles {
		want := db.ChannelRoleOverride{}
		if r.RoleID == 4 {
			want = db.ChannelRoleOverride{Allow: 1, Deny: 2}
		}
		if r.Allow != want.Allow || r.Deny != want.Deny {
			t.Fatalf("role %d override = %d/%d, want the hub's %d/%d", r.RoleID, r.Allow, r.Deny, want.Allow, want.Deny)
		}
	}
	users, err := database.ListChannelUserOverrides(ctx, id)
	if err != nil || len(users) != 1 || users[0].UserID != owner {
		t.Fatalf("user overrides = %+v err=%v, want the hub's row", users, err)
	}

	again, existing, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: owner, HubID: hub, Name: "other", Max: 5})
	if err != nil || !existing || again != id {
		t.Fatalf("second open: id=%d existing=%v err=%v, want %d existing", again, existing, err, id)
	}

	refs, err := database.ListTempRooms(ctx)
	if err != nil || len(refs) != 1 || refs[0] != (db.TempRoomRef{ID: id, OwnerID: owner}) {
		t.Fatalf("ListTempRooms = %+v err=%v", refs, err)
	}
}

func TestOpenTempRoom_Refusals(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	a := seedUser(t, database, "room-a")
	b := seedUser(t, database, "room-b")
	hub := tempRoomHub(t, database)
	plain := mustCreateChannel(t, database, "Lounge", "voice", "", "", 1)

	if _, _, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: a, HubID: plain, Name: "x", Max: 5}); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("plain voice channel as hub: err=%v, want ErrNotFound", err)
	}
	if _, _, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: a, HubID: 999999, Name: "x", Max: 5}); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("missing hub: err=%v, want ErrNotFound", err)
	}

	room, _, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: a, HubID: hub, Name: "a's room", Max: 1})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: b, HubID: hub, Name: "b's room", Max: 1}); !errors.Is(err, db.ErrTempRoomLimit) {
		t.Fatalf("full server: err=%v, want ErrTempRoomLimit", err)
	}

	if _, err := database.ExecContext(ctx, `UPDATE channels SET archived = 1 WHERE id = ?`, room); err != nil {
		t.Fatal(err)
	}
	if _, _, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: a, HubID: hub, Name: "a's room", Max: 5}); !errors.Is(err, db.ErrTempRoomClosing) {
		t.Fatalf("archived room: err=%v, want ErrTempRoomClosing", err)
	}
	refs, err := database.ListTempRooms(ctx)
	if err != nil || len(refs) != 1 || !refs[0].Archived {
		t.Fatalf("ListTempRooms = %+v err=%v, want the archived room", refs, err)
	}
	if err := database.UpdateTempRoom(ctx, room, new("renamed"), new(4)); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("UpdateTempRoom on archived room: err=%v, want ErrNotFound", err)
	}
}

func TestSetChannelJoinToCreateAndUpdateTempRoom(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testdb.Open(t)
	owner := seedUser(t, database, "room-edit")
	hub := tempRoomHub(t, database)
	text := mustCreateChannel(t, database, "general", "text", "", "", 0)

	if err := database.SetChannelJoinToCreate(ctx, text, true); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("text channel: err=%v, want ErrNotFound", err)
	}
	if err := database.UpdateTempRoom(ctx, hub, new("nope"), new(2)); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("UpdateTempRoom on a hub: err=%v, want ErrNotFound", err)
	}

	room, _, err := database.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: owner, HubID: hub, Name: "room", Max: 5})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.SetChannelJoinToCreate(ctx, room, true); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("temp room as hub: err=%v, want ErrNotFound", err)
	}
	if err := database.UpdateTempRoom(ctx, room, new("renamed"), new(4)); err != nil {
		t.Fatal(err)
	}
	ch, err := database.GetChannel(ctx, room)
	if err != nil || ch.Name != "renamed" || ch.VoiceMaxUsers != 4 {
		t.Fatalf("after update: %+v err=%v", ch, err)
	}
	// Edits of different settings, each made from the same earlier read, keep each other.
	if err := database.UpdateTempRoom(ctx, room, nil, new(7)); err != nil {
		t.Fatal(err)
	}
	if err := database.UpdateTempRoom(ctx, room, new("again"), nil); err != nil {
		t.Fatal(err)
	}
	ch, err = database.GetChannel(ctx, room)
	if err != nil || ch.Name != "again" || ch.VoiceMaxUsers != 7 {
		t.Fatalf("after two partial updates: name=%q limit=%d err=%v, want again/7", ch.Name, ch.VoiceMaxUsers, err)
	}

	if err := database.SetChannelJoinToCreate(ctx, hub, false); err != nil {
		t.Fatal(err)
	}
	ch, err = database.GetChannel(ctx, hub)
	if err != nil || ch.JoinToCreate {
		t.Fatalf("hub after clear: %+v err=%v", ch, err)
	}
}
