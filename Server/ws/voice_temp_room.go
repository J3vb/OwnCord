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
	"time"
)

const (
	voiceMovedReasonTempRoom = "temp_room"
	// tempRoomEmptyGrace is how long a temporary room stays empty before the sweep deletes it.
	tempRoomEmptyGrace = 30 * time.Second
	// tempRoomSweepEvery is the temporary room sweep's tick.
	tempRoomSweepEvery = 10 * time.Second
)

// tempRoomNow is the sweep's clock; a var so tests can move it.
var tempRoomNow = time.Now

// tempRoomSweepState is the sweep's memory of when each room was first seen empty. Only the
// sweep touches it, and startSweep's in-flight flag runs one sweep at a time, so it has no lock.
type tempRoomSweepState struct {
	emptySince map[int64]time.Time
}

// sweepTempRooms deletes temporary rooms that have stayed empty for tempRoomEmptyGrace and
// retries one whose earlier delete stopped after its archive. The delete archives first,
// so a join racing it is refused or evicted rather than left in a deleted channel.
func (h *Hub) sweepTempRooms(ctx context.Context) {
	svc := h.seams.tempRooms
	if svc == nil {
		return
	}
	ids, err := svc.ListTempRoomIDs(ctx)
	if err != nil {
		slog.Warn("voice room sweep: list failed", "err", err)
		return
	}
	st := &h.voiceHub.tempRooms
	if st.emptySince == nil {
		st.emptySince = make(map[int64]time.Time)
	}
	live := make(map[int64]struct{}, len(ids))
	now := tempRoomNow()
	for _, id := range ids {
		if ctx.Err() != nil {
			return
		}
		live[id] = struct{}{}
		count, err := h.voice.CountInChannel(ctx, id)
		if err != nil {
			slog.Warn("voice room sweep: count failed", "channel_id", id, "err", err)
			continue
		}
		if count > 0 {
			delete(st.emptySince, id)
			continue
		}
		since, seen := st.emptySince[id]
		if !seen {
			st.emptySince[id] = now
			continue
		}
		if now.Sub(since) < tempRoomEmptyGrace {
			continue
		}
		h.deleteTempRoom(ctx, svc, id)
		delete(st.emptySince, id)
	}
	for id := range st.emptySince {
		if _, ok := live[id]; !ok {
			delete(st.emptySince, id)
		}
	}
}

// deleteTempRoom deletes one empty room and tells clients: channel_delete when it is gone,
// or the archived row when the delete stopped after the archive (the next sweep retries).
func (h *Hub) deleteTempRoom(ctx context.Context, svc tempRoomService, id int64) {
	deleted, archivedRow, err := svc.DeleteTempRoom(ctx, id, h.CleanupVoiceForChannel)
	if err != nil {
		slog.Warn("voice room sweep: delete failed", "channel_id", id, "err", err)
		if archivedRow != nil {
			h.BroadcastChannelUpdate(archivedRow)
			h.RefreshChannelVisibility(archivedRow)
		}
		return
	}
	if deleted {
		h.BroadcastChannelDelete(id)
	}
}
