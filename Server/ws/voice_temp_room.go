package ws

// voice_temp_room.go: join-to-create voice channels. A voice_join naming a join-to-create
// channel (the hub) never puts the member in it: the server opens the member's own
// temporary room next to it and answers voice_moved with reason "temp_room", and the
// client re-joins there through the ordinary join gate. The sweep deletes a room once it
// has stayed empty for tempRoomEmptyGrace, so a dropped connection does not cost its
// owner the room.

import (
	"context"
	"log/slog"
	"sync"
	"time"
)

const (
	voiceMovedReasonTempRoom = "temp_room"
	// tempRoomEmptyGrace is how long a temporary room stays empty before the sweep deletes it.
	tempRoomEmptyGrace = 30 * time.Second
	// tempRoomSweepEvery is the temporary room sweep's default tick.
	tempRoomSweepEvery = 10 * time.Second
	// tempRoomBootGrace keeps the rooms that survive a restart until their members have had
	// time to come back: as long as the longest window in which a client rejoins its call
	// after a server restart (an update or a restore).
	tempRoomBootGrace = 10 * time.Minute
)

// tempRoomNow is the sweep's clock; a var so tests can move it.
var tempRoomNow = time.Now

// tempRoomSweepState is the sweep's memory of when each room was first seen empty, and of
// when each member was last handed their room. Only the sweep touches emptySince, and
// startSweep's in-flight flag runs one sweep at a time, so it has no lock; handoffs is
// written from the read pumps too.
type tempRoomSweepState struct {
	emptySince map[int64]time.Time
	// bootRooms are the rooms the first sweep found, which the restart emptied; each is kept
	// until bootUntil unless someone joins it first.
	bootRooms map[int64]struct{}
	bootUntil time.Time
	handoffs  sync.Map // owner user id -> time.Time of the latest hub join
	// every is the sweep's tick, read once when the hub starts; zero means tempRoomSweepEvery.
	every time.Duration
}

// tick is the sweep's interval.
func (st *tempRoomSweepState) tick() time.Duration {
	if st.every > 0 {
		return st.every
	}
	return tempRoomSweepEvery
}

// noteHandoff records that ownerID joined a hub at, so their room is not swept while they
// are on their way into it.
func (st *tempRoomSweepState) noteHandoff(ownerID int64, at time.Time) {
	st.handoffs.Store(ownerID, at)
}

// handedOffSince reports whether ownerID joined a hub within the grace before now.
func (st *tempRoomSweepState) handedOffSince(ownerID int64, now time.Time) bool {
	v, ok := st.handoffs.Load(ownerID)
	if !ok {
		return false
	}
	at, _ := v.(time.Time)
	return now.Sub(at) < tempRoomEmptyGrace
}

// pruneHandoffs forgets hub joins older than the grace.
func (st *tempRoomSweepState) pruneHandoffs(now time.Time) {
	st.handoffs.Range(func(k, v any) bool {
		if at, _ := v.(time.Time); now.Sub(at) >= tempRoomEmptyGrace {
			st.handoffs.CompareAndDelete(k, v) // a stamp stored since Range read it stays
		}
		return true
	})
}

// sweepTempRooms deletes temporary rooms that have stayed empty for tempRoomEmptyGrace and
// retries one whose earlier delete stopped after its archive. The delete archives first,
// so a join racing it is refused or evicted rather than left in a deleted channel.
func (h *Hub) sweepTempRooms(ctx context.Context) {
	svc := h.seams.tempRooms
	if svc == nil {
		return
	}
	rooms, err := svc.ListTempRooms(ctx)
	if err != nil {
		slog.Warn("voice room sweep: list failed", "err", err)
		return
	}
	st := &h.voiceHub.tempRooms
	now := tempRoomNow()
	if st.emptySince == nil {
		st.emptySince = make(map[int64]time.Time)
		st.bootRooms = make(map[int64]struct{}, len(rooms))
		for _, room := range rooms {
			// An archived room is on its way out and nobody can rejoin it, so it gets no grace.
			if !room.Archived {
				st.bootRooms[room.ID] = struct{}{}
			}
		}
		st.bootUntil = now.Add(tempRoomBootGrace)
	}
	st.pruneHandoffs(now)
	live := make(map[int64]struct{}, len(rooms))
	for _, room := range rooms {
		if ctx.Err() != nil {
			return
		}
		live[room.ID] = struct{}{}
		// An archived room is on its way out: its owner's hub joins are refused until it is
		// gone, so they must not hold it open.
		owner := room.OwnerID
		if room.Archived {
			owner = 0
		}
		if h.tempRoomDue(ctx, st, room.ID, owner, now) {
			h.deleteTempRoom(ctx, svc, room.ID)
		}
	}
	for id := range st.emptySince {
		if _, ok := live[id]; !ok {
			delete(st.emptySince, id)
		}
	}
	for id := range st.bootRooms {
		if _, ok := live[id]; !ok || !now.Before(st.bootUntil) {
			delete(st.bootRooms, id)
		}
	}
}

// tempRoomDue reports whether room has stayed empty for the grace, starting the count the
// first time it is seen empty. An occupied room, or one whose owner was just handed it,
// starts over. A room that was there at boot only starts its count once the boot grace
// ends, unless someone joined it since.
func (h *Hub) tempRoomDue(ctx context.Context, st *tempRoomSweepState, roomID, ownerID int64, now time.Time) bool {
	count, err := h.voice.CountInChannel(ctx, roomID)
	if err != nil {
		slog.Warn("voice room sweep: count failed", "channel_id", roomID, "err", err)
		return false
	}
	if count > 0 {
		delete(st.bootRooms, roomID)
	}
	_, atBoot := st.bootRooms[roomID]
	if count > 0 || (ownerID != 0 && st.handedOffSince(ownerID, now)) || (atBoot && now.Before(st.bootUntil)) {
		delete(st.emptySince, roomID)
		return false
	}
	since, seen := st.emptySince[roomID]
	if !seen {
		st.emptySince[roomID] = now
		return false
	}
	return now.Sub(since) >= tempRoomEmptyGrace
}

// deleteTempRoom deletes one empty room and tells clients: channel_delete when it is gone,
// or the archived row when the delete stopped after the archive. A room that is gone
// leaves the sweep's memory; one whose delete failed keeps its empty mark, so the next
// sweep retries it at once.
func (h *Hub) deleteTempRoom(ctx context.Context, svc tempRoomService, id int64) {
	deleted, archivedRow, err := svc.DeleteTempRoom(ctx, id, h.CleanupVoiceForChannel)
	if err != nil {
		slog.Warn("voice room sweep: delete failed", "channel_id", id, "err", err)
		if archivedRow != nil {
			h.BroadcastChannelUpdate(archivedRow)   //nolint:contextcheck // queued on the hub; takes no context by design
			h.RefreshChannelVisibility(archivedRow) //nolint:contextcheck // takes no context by design
		}
		return
	}
	delete(h.voiceHub.tempRooms.emptySince, id)
	if deleted {
		h.BroadcastChannelDelete(id)
	}
}
