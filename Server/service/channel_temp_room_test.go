package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

type tempRoomFixture struct {
	svc      *ChannelService
	database *db.DB
	actor    int64
	owner    *db.User
	hub      *db.Channel
}

func newTempRoomFixture(t *testing.T) tempRoomFixture {
	t.Helper()
	ctx := context.Background()
	svc, database := newChannelAdminService(t)
	actor, err := database.CreateUser(ctx, "room-admin", "hash", 1)
	mustDo(t, "CreateUser admin", err)
	ownerID, err := database.CreateUser(ctx, "alice", "hash", 4)
	mustDo(t, "CreateUser owner", err)
	owner, err := database.GetUserByID(ctx, ownerID)
	mustDo(t, "GetUserByID", err)
	created, _, err := svc.AdminCreateChannel(ctx, actor, AdminChannelCreate{Name: "Join to talk", Type: "voice", Category: "Voice", Position: 4}, nil)
	mustDo(t, "AdminCreateChannel", err)
	hub, err := svc.SetJoinToCreate(ctx, actor, created.ID, true)
	mustDo(t, "SetJoinToCreate", err)
	if !hub.JoinToCreate {
		t.Fatalf("hub not flagged: %+v", hub)
	}
	return tempRoomFixture{svc: svc, database: database, actor: actor, owner: owner, hub: hub}
}

// A room sits in the hub's category at the hub's position, is named for its owner and
// carries a copy of the hub's overrides; a second open returns the same room.
func TestOpenTempRoom_CreatesOnceAndCopiesTheHub(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	mustDo(t, "UpsertChannelOverride", f.database.UpsertChannelOverride(ctx, f.hub.ID, 4, 0, 1024))
	mustDo(t, "UpsertChannelUserOverride", f.database.UpsertChannelUserOverride(ctx, f.hub.ID, f.actor, 1024, 0))

	room, created, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	if err != nil || !created {
		t.Fatalf("OpenTempRoom: created=%v err=%v", created, err)
	}
	if !room.TempRoom || room.TempOwnerID != f.owner.ID || room.JoinToCreate || room.Type != "voice" {
		t.Fatalf("room flags wrong: %+v", room)
	}
	if room.Name != "alice's room" || room.CategoryID != f.hub.CategoryID || room.Position != f.hub.Position {
		t.Fatalf("room placement wrong: name=%q category=%d position=%d, hub category=%d position=%d",
			room.Name, room.CategoryID, room.Position, f.hub.CategoryID, f.hub.Position)
	}
	roles, err := f.database.ListChannelRoleOverrides(ctx, room.ID)
	mustDo(t, "ListChannelRoleOverrides", err)
	var copied bool
	for _, r := range roles {
		if r.RoleID == 4 && r.Deny == 1024 {
			copied = true
		}
	}
	users, err := f.database.ListChannelUserOverrides(ctx, room.ID)
	mustDo(t, "ListChannelUserOverrides", err)
	if !copied || len(users) != 1 || users[0].UserID != f.actor || users[0].Allow != 1024 {
		t.Fatalf("hub overrides not copied: roles=%+v users=%+v", roles, users)
	}

	again, created, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	if err != nil || created || again.ID != room.ID {
		t.Fatalf("second open: id=%d created=%v err=%v, want the same room %d", again.ID, created, err, room.ID)
	}
}

// Two joins racing for one member end in one room.
func TestOpenTempRoom_ConcurrentOpensMakeOneRoom(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	const n = 8
	ids := make([]int64, n)
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			room, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
			errs[i] = err
			if room != nil {
				ids[i] = room.ID
			}
		})
	}
	wg.Wait()
	for i := range n {
		if errs[i] != nil || ids[i] != ids[0] {
			t.Fatalf("open %d: id=%d err=%v, want room %d", i, ids[i], errs[i], ids[0])
		}
	}
	all, err := f.svc.ListTempRooms(ctx)
	if err != nil || len(all) != 1 {
		t.Fatalf("rooms = %v err=%v, want exactly one", all, err)
	}
}

// openRoomBesideTakenName makes a voice channel named taken in the hub's category, opens the owner's room,
// and requires the room to have been numbered past it.
func openRoomBesideTakenName(ctx context.Context, t *testing.T, f tempRoomFixture, taken string) *db.Channel {
	t.Helper()
	_, _, err := f.svc.AdminCreateChannel(ctx, f.actor, AdminChannelCreate{Name: taken, Type: "voice", CategoryID: f.hub.CategoryID}, nil)
	mustDo(t, "AdminCreateChannel", err)
	room, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	mustDo(t, "OpenTempRoom", err)
	if room.Name != "alice's room 2" {
		t.Fatalf("name = %q, want %q", room.Name, "alice's room 2")
	}
	return room
}

// The room's own name is picked with the comparison a rename is checked with: a channel whose name differs
// from "alice's room" only by an invisible character takes that name, and the room gets the next number,
// which a rename back to it then accepts as the room's own.
func TestOpenTempRoom_NameSkipsAnInvisibleVariant(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	room := openRoomBesideTakenName(ctx, t, f, "ALICE\u200b's room")
	taken := "alice's room"
	if _, err := f.svc.EditTempRoom(ctx, f.owner.ID, room.ID, TempRoomEdit{Name: &taken}); !errors.Is(err, ErrConflict) {
		t.Fatalf("rename to the taken name: err = %v, want ErrConflict", err)
	}
}

// A taken name gets a number, and the server's room limit refuses the next room.
func TestOpenTempRoom_NumbersTakenNamesAndStopsAtTheLimit(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	openRoomBesideTakenName(ctx, t, f, "alice's room")

	for i := range MaxTempRooms - 1 {
		uid, err := f.database.CreateUser(ctx, "member"+string(rune('a'+i%26))+string(rune('a'+i/26)), "hash", 4)
		mustDo(t, "CreateUser", err)
		u, err := f.database.GetUserByID(ctx, uid)
		mustDo(t, "GetUserByID", err)
		if _, _, err := f.svc.OpenTempRoom(ctx, u, f.hub); err != nil {
			t.Fatalf("room %d refused: %v", i+2, err)
		}
	}
	uid, err := f.database.CreateUser(ctx, "one-too-many", "hash", 4)
	mustDo(t, "CreateUser", err)
	u, err := f.database.GetUserByID(ctx, uid)
	mustDo(t, "GetUserByID", err)
	if _, _, err := f.svc.OpenTempRoom(ctx, u, f.hub); !errors.Is(err, ErrTempRoomLimit) {
		t.Fatalf("room past the limit: err = %v, want ErrTempRoomLimit", err)
	}
}

// A hub that stopped being join-to-create opens nothing.
func TestOpenTempRoom_RefusesAHubNoLongerFlagged(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	if _, err := f.svc.SetJoinToCreate(ctx, f.actor, f.hub.ID, false); err != nil {
		t.Fatalf("SetJoinToCreate off: %v", err)
	}
	if _, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub); !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}

// A room on its way out (archived, row not yet gone) is neither handed back nor replaced:
// the member is told to try again, and gets a fresh room once it is gone.
func TestOpenTempRoom_ClosingRoomAsksForARetry(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	room, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	mustDo(t, "OpenTempRoom", err)
	if _, err := f.database.ExecContext(ctx, `UPDATE channels SET archived = 1 WHERE id = ?`, room.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub); !errors.Is(err, ErrTempRoomClosing) || !errors.Is(err, ErrConflict) {
		t.Fatalf("err = %v, want ErrTempRoomClosing as a conflict", err)
	}
	deleted, _, err := f.svc.DeleteTempRoom(ctx, room.ID, func(int64) {})
	if err != nil || !deleted {
		t.Fatalf("delete: deleted=%v err=%v", deleted, err)
	}
	next, created, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	if err != nil || !created || next.ID == room.ID {
		t.Fatalf("after the delete: room=%+v created=%v err=%v, want a new room", next, created, err)
	}
}

// Only a plain voice channel can be a hub, and only an ordinary one can be AFK.
func TestSetJoinToCreate_RefusesWhatCannotBeAHub(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	text, _, err := f.svc.AdminCreateChannel(ctx, f.actor, AdminChannelCreate{Name: "chat", Type: "text"}, nil)
	mustDo(t, "AdminCreateChannel", err)
	afk, _, err := f.svc.AdminCreateChannel(ctx, f.actor, AdminChannelCreate{Name: "afk", Type: "voice"}, nil)
	mustDo(t, "AdminCreateChannel", err)
	afkID := afk.ID
	_, err = f.svc.SetAFKChannel(ctx, f.actor, &afkID)
	mustDo(t, "SetAFKChannel", err)
	room, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	mustDo(t, "OpenTempRoom", err)

	for name, id := range map[string]int64{"text": text.ID, "afk": afk.ID, "room": room.ID} {
		if _, err := f.svc.SetJoinToCreate(ctx, f.actor, id, true); !errors.Is(err, ErrBadRequest) {
			t.Errorf("%s: err = %v, want ErrBadRequest", name, err)
		}
	}
	for name, id := range map[string]int64{"hub": f.hub.ID, "room": room.ID} {
		chID := id
		if _, err := f.svc.SetAFKChannel(ctx, f.actor, &chID); !errors.Is(err, ErrBadRequest) {
			t.Errorf("AFK on %s: err = %v, want ErrBadRequest", name, err)
		}
	}
	var n int
	if err := f.database.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_log WHERE action = 'join_to_create_change'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("join_to_create_change audit rows = %d err=%v, want 1", n, err)
	}
}

// The owner may rename the room and set its limit within the admin bounds; nobody else may.
func TestEditTempRoom_OwnerOnlyAndBounded(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	room, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	mustDo(t, "OpenTempRoom", err)

	name, limit := "  Helldivers  ", 4
	edited, err := f.svc.EditTempRoom(ctx, f.owner.ID, room.ID, TempRoomEdit{Name: &name, VoiceMaxUsers: &limit})
	if err != nil || edited.Name != "Helldivers" || edited.VoiceMaxUsers != 4 {
		t.Fatalf("owner edit: %+v err=%v", edited, err)
	}
	if _, err := f.svc.EditTempRoom(ctx, f.actor, room.ID, TempRoomEdit{Name: &name}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-owner edit: err = %v, want ErrNotFound (the same answer as for a channel that is not a room)", err)
	}
	tooMany, empty := maxVoiceLimit+1, " "
	if _, err := f.svc.EditTempRoom(ctx, f.owner.ID, room.ID, TempRoomEdit{VoiceMaxUsers: &tooMany}); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("limit past the bound: err = %v, want ErrBadRequest", err)
	}
	if _, err := f.svc.EditTempRoom(ctx, f.owner.ID, room.ID, TempRoomEdit{Name: &empty}); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("blank name: err = %v, want ErrBadRequest", err)
	}
	if _, err := f.svc.EditTempRoom(ctx, f.owner.ID, f.hub.ID, TempRoomEdit{Name: &name}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("editing the hub: err = %v, want ErrNotFound", err)
	}
}

// A room name is member-written text shown to everyone, so a rename follows the visible-text rules: no
// invisible, direction-changing, line-breaking or control characters and no stacked marks. A name that
// differs from another channel's in the category only by an invisible character is taken.
func TestEditTempRoom_NameFollowsTheVisibleTextRules(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	room, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	mustDo(t, "OpenTempRoom", err)
	// An admin-made voice channel in the room's category whose name already holds an invisible character.
	_, _, err = f.svc.AdminCreateChannel(ctx, f.actor, AdminChannelCreate{Name: "Squad\u200b Room", Type: "voice", Category: "Voice", Position: 5}, nil)
	mustDo(t, "AdminCreateChannel", err)
	for _, tc := range []struct {
		name, in string
		want     error
	}{
		{"zero-width space", "Hell\u200bdivers", ErrBadRequest},
		{"bidi override", "\u202eHelldivers", ErrBadRequest},
		{"line break", "Hell\ndivers", ErrBadRequest},
		{"control character", "Hell\u0007divers", ErrBadRequest},
		{"stacked combining marks", "Hello" + strings.Repeat("\u0301", 8), ErrBadRequest},
		{"hangul filler only", "\u3164", ErrBadRequest},
		{"zero-width variant of the hub", "Join\u200b to talk", ErrBadRequest},
		{"visible match of an invisible-holding name", "squad room", ErrConflict},
		{"visible match of the hub", "join to talk", ErrConflict},
	} {
		t.Run(tc.name, func(t *testing.T) {
			name := tc.in
			_, err := f.svc.EditTempRoom(ctx, f.owner.ID, room.ID, TempRoomEdit{Name: &name})
			if !errors.Is(err, tc.want) {
				t.Fatalf("EditTempRoom(%q) = %v, want %v", tc.in, err, tc.want)
			}
			// The reason alone reaches the client, without the sentinel's text in front.
			if msg := err.Error(); strings.HasPrefix(msg, ErrBadRequest.Error()) || strings.HasPrefix(msg, ErrConflict.Error()) {
				t.Errorf("message = %q, want the reason alone", msg)
			}
		})
	}
	got, err := f.database.GetChannel(ctx, room.ID)
	mustDo(t, "GetChannel", err)
	if got.Name != room.Name {
		t.Errorf("room name = %q after only refused renames, want %q", got.Name, room.Name)
	}
}

// DeleteTempRoom removes a room with its overrides and leaves any other channel alone.
func TestDeleteTempRoom_OnlyDeletesRooms(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newTempRoomFixture(t)
	room, _, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	mustDo(t, "OpenTempRoom", err)

	var evicted []int64
	evict := func(id int64) { evicted = append(evicted, id) }
	if deleted, _, err := f.svc.DeleteTempRoom(ctx, f.hub.ID, evict); err != nil || deleted {
		t.Fatalf("hub delete: deleted=%v err=%v, want left alone", deleted, err)
	}
	deleted, archived, err := f.svc.DeleteTempRoom(ctx, room.ID, evict)
	if err != nil || !deleted || archived != nil {
		t.Fatalf("room delete: deleted=%v archived=%v err=%v", deleted, archived, err)
	}
	if len(evicted) != 1 || evicted[0] != room.ID {
		t.Fatalf("evicted = %v, want [%d]", evicted, room.ID)
	}
	if got, err := f.database.GetChannel(ctx, room.ID); err != nil || got != nil {
		t.Fatalf("room still there: %+v err=%v", got, err)
	}
	// The owner can open a fresh room afterwards.
	again, created, err := f.svc.OpenTempRoom(ctx, f.owner, f.hub)
	if err != nil || !created || again.ID == room.ID {
		t.Fatalf("reopen: id=%d created=%v err=%v", again.ID, created, err)
	}
}
