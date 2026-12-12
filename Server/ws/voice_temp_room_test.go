package ws

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

// tempRoomRig is a voice harness with a join-to-create channel and the real channel service.
type tempRoomRig struct {
	*vmHarness
	hubCh int64
}

func newTempRoomRig(t *testing.T, n int) *tempRoomRig {
	t.Helper()
	// Registered before the harness, so it runs after the harness has stopped the hub.
	old := tempRoomNow
	t.Cleanup(func() { tempRoomNow = old })
	h := newVMHarnessSetup(t, n, nil, func(hub *Hub, database *db.DB) {
		perms := service.NewPermissionService(database, permissions.NewChecker(database))
		hub.seams.tempRooms = service.NewChannelService(database, perms)
		// The tests drive the sweep themselves; the hub's own ticker must not run it too.
		hub.voiceHub.tempRooms.every = time.Hour
	})
	r := &tempRoomRig{vmHarness: h, hubCh: h.chanOf("Join to talk")}
	if err := h.db.SetChannelJoinToCreate(context.Background(), r.hubCh, true); err != nil {
		t.Fatal(err)
	}
	// The hub's first sweep, with no rooms yet: rooms the tests open are not restart survivors.
	r.hub.sweepTempRooms(context.Background())
	return r
}

type roomFrames struct {
	created []int64
	deleted []int64
	moved   []movedFrame
	errs    []string
}

// drain reads every frame queued for c.
func drainRoomFrames(c *Client) roomFrames {
	var out roomFrames
	for {
		select {
		case raw, ok := <-c.send:
			if !ok {
				return out
			}
			var f struct {
				Type    string `json:"type"`
				Payload struct {
					ID     int64  `json:"id"`
					To     int64  `json:"to_channel_id"`
					Reason string `json:"reason"`
					Code   string `json:"code"`
				} `json:"payload"`
			}
			if json.Unmarshal(raw, &f) != nil {
				continue
			}
			switch f.Type {
			case "channel_create":
				out.created = append(out.created, f.Payload.ID)
			case "channel_delete":
				out.deleted = append(out.deleted, f.Payload.ID)
			case "voice_moved":
				out.moved = append(out.moved, movedFrame{f.Payload.To, f.Payload.Reason})
			case "error":
				out.errs = append(out.errs, f.Payload.Code)
			}
		default:
			return out
		}
	}
}

// waitDeleted waits for a channel_delete naming id on c, collecting frames until then.
func waitDeleted(t *testing.T, c *Client, id int64) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if slices.Contains(drainRoomFrames(c).deleted, id) {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("no channel_delete for ch%d", id)
}

// joinHub sends voice_join for the hub and returns the room the member was moved to.
func (h *tempRoomRig) joinHub(m *vmMember) (room int64, frames roomFrames) {
	h.t.Helper()
	drainRoomFrames(m.c)
	if h.join(m, h.hubCh) {
		h.t.Fatalf("%s completed a join of the join-to-create channel itself", m.name)
	}
	frames = drainRoomFrames(m.c)
	if len(frames.moved) != 1 || frames.moved[0].reason != voiceMovedReasonTempRoom {
		h.t.Fatalf("%s: voice_moved = %+v errors=%v, want one with reason %q", m.name, frames.moved, frames.errs, voiceMovedReasonTempRoom)
	}
	return frames.moved[0].to, frames
}

func (h *tempRoomRig) roomExists(id int64) bool {
	h.t.Helper()
	ch, err := h.db.GetChannel(context.Background(), id)
	if err != nil {
		h.t.Fatal(err)
	}
	return ch != nil
}

func (h *tempRoomRig) sweepAt(at time.Time) {
	tempRoomNow = func() time.Time { return at }
	h.hub.sweepTempRooms(context.Background())
}

// Joining the hub never seats the member there: it opens their room, announces it before
// the move, and a second join of the hub moves them to the same room.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_JoinHubOpensRoomAndMovesThere(t *testing.T) {
	r := newTempRoomRig(t, 2)
	alice, bob := r.members[0], r.members[1]
	r.connect(alice)
	r.connect(bob)

	room, frames := r.joinHub(alice)
	if len(frames.created) != 1 || frames.created[0] != room {
		t.Fatalf("alice channel_create = %v, want [%d] before the move", frames.created, room)
	}
	if ch := r.rowChannel(alice); ch != 0 {
		t.Fatalf("alice has a voice row in ch%d after joining the hub", ch)
	}
	if !r.join(alice, room) {
		t.Fatalf("alice could not join her room ch%d", room)
	}
	if got := drainRoomFrames(bob.c).created; len(got) != 1 || got[0] != room {
		t.Fatalf("bob channel_create = %v, want [%d]", got, room)
	}

	again, frames := r.joinHub(alice)
	if again != room || len(frames.created) != 0 {
		t.Fatalf("second hub join: moved to ch%d with creates %v, want ch%d and no new channel", again, frames.created, room)
	}

	bobRoom, _ := r.joinHub(bob)
	if bobRoom == room {
		t.Fatal("bob was handed alice's room")
	}
}

// An empty room survives the grace period, a member returning resets it, and once it
// has been empty for longer than the grace the sweep deletes it and says so.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_SweepDeletesOnlyAfterTheGrace(t *testing.T) {
	r := newTempRoomRig(t, 2)
	alice, bob := r.members[0], r.members[1]
	r.connect(alice)
	r.connect(bob)
	room, _ := r.joinHub(alice)
	if !r.join(alice, room) {
		t.Fatal("alice could not join her room")
	}
	t0 := time.Now()

	r.sweepAt(t0)
	r.leave(alice)
	r.sweepAt(t0.Add(time.Second))
	r.sweepAt(t0.Add(time.Second + tempRoomEmptyGrace - time.Millisecond))
	if !r.roomExists(room) {
		t.Fatal("room deleted inside the grace")
	}

	// Rejoining before the grace ends restarts the count.
	if !r.join(alice, room) {
		t.Fatal("alice could not rejoin")
	}
	r.sweepAt(t0.Add(2 * tempRoomEmptyGrace))
	if !r.roomExists(room) {
		t.Fatal("occupied room deleted")
	}
	r.leave(alice)
	drainRoomFrames(bob.c)
	r.sweepAt(t0.Add(3 * tempRoomEmptyGrace))
	r.sweepAt(t0.Add(4*tempRoomEmptyGrace + time.Second))
	if r.roomExists(room) {
		t.Fatal("room still there after the grace")
	}
	waitDeleted(t, bob.c, room)

	// With the old room gone the owner gets a new one.
	if next, _ := r.joinHub(alice); next == room {
		t.Fatal("alice was moved to the deleted room")
	}
}

// A member who joins a room just as the sweep deletes it is evicted with the reason,
// leaving no row or SFU participant behind.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_DeleteEvictsAJoinThatRacedIt(t *testing.T) {
	r := newTempRoomRig(t, 2)
	alice, bob := r.members[0], r.members[1]
	r.connect(alice)
	r.connect(bob)
	room, _ := r.joinHub(alice)
	t0 := time.Now()
	r.sweepAt(t0)
	r.sweepAt(t0.Add(tempRoomEmptyGrace / 2))

	// Bob joins while the room is counted empty, then the sweep fires past the grace.
	if !r.join(bob, room) {
		t.Fatal("bob could not join the room")
	}
	r.hub.deleteTempRoom(context.Background(), r.hub.seams.tempRooms, room)
	if r.roomExists(room) {
		t.Fatal("room not deleted")
	}
	if ch := r.rowChannel(bob); ch != 0 {
		t.Fatalf("bob kept a voice row in ch%d", ch)
	}
	if ch := bob.c.voice.channel(); ch != 0 {
		t.Fatalf("bob's client still names ch%d", ch)
	}
	r.check()
}

// An owner who comes back through the hub to a room that has been empty almost the whole
// grace keeps it: the sweep that runs before their join of the room arrives leaves it.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_OwnerHandedBackKeepsTheRoom(t *testing.T) {
	r := newTempRoomRig(t, 1)
	alice := r.members[0]
	r.connect(alice)
	room, _ := r.joinHub(alice)
	t0 := time.Now()
	r.sweepAt(t0)

	tempRoomNow = func() time.Time { return t0.Add(tempRoomEmptyGrace - time.Second) }
	if again, _ := r.joinHub(alice); again != room {
		t.Fatalf("second hub join moved alice to ch%d, want her room ch%d", again, room)
	}
	r.sweepAt(t0.Add(tempRoomEmptyGrace + time.Second))
	if !r.roomExists(room) {
		t.Fatal("the room was deleted while its owner was on the way in")
	}
	if !r.join(alice, room) {
		t.Fatal("alice could not join her room")
	}

	// Once the handoff is older than the grace and the room is empty again, it goes.
	r.leave(alice)
	r.sweepAt(t0.Add(3 * tempRoomEmptyGrace))
	r.sweepAt(t0.Add(4*tempRoomEmptyGrace + time.Second))
	if r.roomExists(room) {
		t.Fatal("room still there long after its owner left")
	}
}

// An owner told to try again while their archived room is on its way out does not keep it
// alive by trying: the sweep deletes it on time and the next try opens a new room.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_RetryingOwnerDoesNotHoldAClosingRoom(t *testing.T) {
	r := newTempRoomRig(t, 1)
	alice := r.members[0]
	r.connect(alice)
	room, _ := r.joinHub(alice)
	if _, err := r.db.ExecContext(context.Background(), `UPDATE channels SET archived = 1 WHERE id = ?`, room); err != nil {
		t.Fatal(err)
	}
	t0 := time.Now()
	tempRoomNow = func() time.Time { return t0 }
	drainRoomFrames(alice.c)
	if r.join(alice, r.hubCh) {
		t.Fatal("hub join completed while the old room was closing")
	}
	if f := drainRoomFrames(alice.c); len(f.moved) != 0 || len(f.errs) != 1 || f.errs[0] != ErrCodeConflict {
		t.Fatalf("closing room: moved=%v errors=%v, want one CONFLICT and no move", f.moved, f.errs)
	}
	r.sweepAt(t0)
	r.sweepAt(t0.Add(tempRoomEmptyGrace + time.Second))
	if r.roomExists(room) {
		t.Fatal("the closing room was kept alive by its owner's retry")
	}
	if next, _ := r.joinHub(alice); next == room {
		t.Fatal("alice was handed the deleted room")
	}
}

// A member switching from another call still gets a room when the hub is at its limit, which
// happens when the hub was switched to join-to-create while members were still in it.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_FullHubStillOpensRoomOnSwitch(t *testing.T) {
	r := newTempRoomRig(t, 2)
	alice, bob := r.members[0], r.members[1]
	ctx := context.Background()
	if err := r.db.SetChannelJoinToCreate(ctx, r.hubCh, false); err != nil {
		t.Fatal(err)
	}
	if _, err := r.db.ExecContext(ctx, `UPDATE channels SET voice_max_users = 1 WHERE id = ?`, r.hubCh); err != nil {
		t.Fatal(err)
	}
	r.connect(alice)
	r.connect(bob)
	if !r.join(bob, r.hubCh) {
		t.Fatal("bob could not join the hub before it became join-to-create")
	}
	if err := r.db.SetChannelJoinToCreate(ctx, r.hubCh, true); err != nil {
		t.Fatal(err)
	}
	other := r.chanOf("Other call")
	if !r.join(alice, other) {
		t.Fatal("alice could not join the other channel")
	}

	room, frames := r.joinHub(alice)
	if slices.Contains(frames.errs, ErrCodeChannelFull) {
		t.Fatalf("alice was refused as full: errors=%v", frames.errs)
	}
	if room == r.hubCh || room == other {
		t.Fatalf("alice was moved to ch%d, want a new room", room)
	}
}

// Rooms that survive a restart are kept through the boot grace, so members coming back
// after an update find their room; after it, an empty one goes after the usual grace.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_RestartKeepsRoomsThroughTheBootGrace(t *testing.T) {
	r := newTempRoomRig(t, 2)
	alice, bob := r.members[0], r.members[1]
	r.connect(alice)
	r.connect(bob)
	room, _ := r.joinHub(alice)
	other, _ := r.joinHub(bob)

	// A restart: the sweep's memory starts over and the rooms are empty.
	r.hub.voiceHub.tempRooms.emptySince = nil
	t0 := time.Now().Add(time.Hour)
	r.sweepAt(t0)
	r.sweepAt(t0.Add(2 * tempRoomEmptyGrace))
	if !r.roomExists(room) || !r.roomExists(other) {
		t.Fatal("a room from before the restart was deleted inside the boot grace")
	}

	// Bob comes back and leaves again: his room is an ordinary room from then on.
	if !r.join(bob, other) {
		t.Fatal("bob could not rejoin his room")
	}
	r.sweepAt(t0.Add(3 * tempRoomEmptyGrace))
	r.leave(bob)
	r.sweepAt(t0.Add(4 * tempRoomEmptyGrace))
	r.sweepAt(t0.Add(5*tempRoomEmptyGrace + time.Second))
	if r.roomExists(other) {
		t.Fatal("a rejoined and left room outlived the usual grace")
	}
	if !r.roomExists(room) {
		t.Fatal("alice's room was deleted inside the boot grace")
	}

	r.sweepAt(t0.Add(tempRoomBootGrace))
	r.sweepAt(t0.Add(tempRoomBootGrace + tempRoomEmptyGrace + time.Second))
	if r.roomExists(room) {
		t.Fatal("an unclaimed room from before the restart outlived the boot grace")
	}
}

// A room whose delete stopped after its archive before the restart gets no boot grace: nobody
// can rejoin it, and its owner's hub joins are refused until it is gone.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_RestartDoesNotHoldAnArchivedRoom(t *testing.T) {
	r := newTempRoomRig(t, 1)
	alice := r.members[0]
	r.connect(alice)
	room, _ := r.joinHub(alice)
	if _, err := r.db.ExecContext(context.Background(), `UPDATE channels SET archived = 1 WHERE id = ?`, room); err != nil {
		t.Fatal(err)
	}

	r.hub.voiceHub.tempRooms.emptySince = nil
	t0 := time.Now().Add(time.Hour)
	r.sweepAt(t0)
	r.sweepAt(t0.Add(tempRoomEmptyGrace + time.Second))
	if r.roomExists(room) {
		t.Fatal("an archived room from before the restart was kept through the boot grace")
	}
}

// A member a moderator moved out of their own room into the hub is handed that room back,
// and the move's rejoin block does not refuse the join that follows.
//
//nolint:paralleltest // sets tempRoomNow
func TestTempRoom_MovedIntoHubGetsOwnRoomBack(t *testing.T) {
	r := newTempRoomRig(t, 1)
	alice := r.members[0]
	r.connect(alice)
	room, _ := r.joinHub(alice)
	if !r.join(alice, room) {
		t.Fatal("alice could not join her room")
	}
	r.leave(alice)
	r.hub.BlockVoiceRejoin(alice.userID, room)

	if again, _ := r.joinHub(alice); again != room {
		t.Fatalf("hub join moved alice to ch%d, want her room ch%d", again, room)
	}
	if !r.join(alice, room) {
		t.Fatal("the rejoin block refused the room the server handed back")
	}
}
