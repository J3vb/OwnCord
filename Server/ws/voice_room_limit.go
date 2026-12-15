package ws

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

// voiceRoomWarnCooldown is the least time between two voice_room_warning notices for one room, so a room
// hovering around the mark does not repeat it on every join.
const voiceRoomWarnCooldown = 30 * time.Minute

// voiceRoomWarnTimeout bounds the role lookups that pick who gets a voice_room_warning.
const voiceRoomWarnTimeout = 5 * time.Second

// voiceRoomWarnings remembers when each room last warned: channel id -> time.Time.
type voiceRoomWarnings struct {
	last sync.Map
}

// claim reports whether channelID may warn at now, and records it when so. Of two joins racing past the mark,
// only the one whose swap lands warns.
func (w *voiceRoomWarnings) claim(channelID int64, now time.Time) bool {
	prev, loaded := w.last.LoadOrStore(channelID, now)
	if !loaded {
		return true
	}
	at, _ := prev.(time.Time)
	if now.Sub(at) < voiceRoomWarnCooldown {
		return false
	}
	return w.last.CompareAndSwap(channelID, prev, now)
}

// voiceRoomMaxUsers reads the server-wide voice room limit (0 = none). A nil reader, a failed read or a
// damaged row is service.VoiceRoomMaxUsersDefault, never "no limit".
func voiceRoomMaxUsers(ctx context.Context, r SettingsReader) int {
	if r == nil {
		return service.VoiceRoomMaxUsersDefault
	}
	stored, err := r.Setting(ctx, service.VoiceRoomMaxUsersKey)
	n, ok := service.VoiceRoomMaxUsersFromRead(stored, err)
	if !ok {
		slog.Warn("voice_room_max_users: reading the setting failed, using the default", "error", err)
	}
	return n
}

// voiceChannelLimit is the size limit a join into a channel of type chType whose own voice_max_users is
// channelMax is held to before the voice moderator bypass (voiceJoinCapacity). For a server voice channel it is
// the smaller of that and the server-wide room limit, and roomMax is the server-wide limit read for it; DM and
// group calls keep only their own (roomMax 0).
func (h *Hub) voiceChannelLimit(ctx context.Context, chType string, channelMax int) (limit, roomMax int) {
	if chType != "voice" {
		return channelMax, 0
	}
	roomMax = voiceRoomMaxUsers(ctx, h.settings.cache.Reader())
	return service.EffectiveVoiceMaxUsers(channelMax, roomMax), roomMax
}

// voiceRoomWarnAt is the room size that warns: 80% of the server-wide limit, rounded up, or of the measured
// default when the owner set no limit, since that is where the measurements stop.
func voiceRoomWarnAt(roomMax int) int {
	ref := roomMax
	if ref <= 0 {
		ref = service.VoiceRoomMaxUsersDefault
	}
	return max((ref*8+9)/10, 2)
}

type voiceRoomWarningPayload struct {
	ChannelID int64 `json:"channel_id"`
	Users     int   `json:"users"`
	// Limit is the room's limit after the server-wide one; 0 when the server sets none, so the notice speaks
	// of the measured size rather than of a channel limit far above the mark.
	Limit int `json:"limit"`
	// Measured is the room size the docs measured on a 2 vCPU server.
	Measured int `json:"measured"`
}

func buildVoiceRoomWarning(p voiceRoomWarningPayload) []byte {
	return buildJSON(wsMsg{Type: MsgTypeVoiceRoomWarning, Payload: p})
}

// maybeWarnVoiceRoom tells every online administrator, once per room per voiceRoomWarnCooldown, that a join
// brought the server voice channel channelID to users people, at or past voiceRoomWarnAt(roomMax); limit is
// the room's effective limit. A room whose own limit is below the mark never reaches it. Best effort: an
// unreadable role skips that person, and a full send queue drops the frame. Callers run it after the join's
// member lock is released (voiceTxn.afterEnd).
func (h *Hub) maybeWarnVoiceRoom(ctx context.Context, channelID int64, users, limit, roomMax int) {
	if users < voiceRoomWarnAt(roomMax) {
		return
	}
	if !h.voiceHub.roomWarnings.claim(channelID, time.Now()) {
		return
	}
	slog.Warn("voice room nearing its size limit", "channel_id", channelID, "users", users, "limit", limit)
	if h.perms == nil {
		return
	}
	if roomMax <= 0 {
		limit = 0
	}
	msg := buildVoiceRoomWarning(voiceRoomWarningPayload{
		ChannelID: channelID, Users: users, Limit: limit, Measured: service.VoiceRoomMaxUsersDefault,
	})
	verdict := map[int64]bool{}
	for _, c := range h.clientSnapshot() {
		ok, seen := verdict[c.userID]
		if !seen {
			role, err := h.perms.GetRoleForUser(ctx, c.userID)
			ok = err == nil && role != nil && permissions.CanReceiveVoiceRoomWarnings(role.Perms)
			verdict[c.userID] = ok
		}
		if ok {
			c.trySendMsg(msg)
		}
	}
}
