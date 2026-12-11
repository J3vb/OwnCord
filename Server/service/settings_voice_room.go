package service

import (
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/J3vb/OwnCord/Server/db"
)

// VoiceRoomMaxUsersKey holds the most people one voice room may hold on this server; 0 means no limit. A
// missing row means VoiceRoomMaxUsersDefault. A channel's own voice_max_users can only lower it.
const VoiceRoomMaxUsersKey = "voice_room_max_users"

// VoiceRoomMaxUsersDefault is the measured size a 2 vCPU server carries in one room with no loss (the voice
// server is full at about twice this); see docs/capacity.md.
const VoiceRoomMaxUsersDefault = 200

// VoiceRoomMaxUsersCeiling is the largest value the setting and a channel's own limit accept.
const VoiceRoomMaxUsersCeiling = 1000

// normalizeVoiceRoomMaxUsers accepts 0 (no limit) or 2 to VoiceRoomMaxUsersCeiling, in canonical decimal
// form. A room of one is not a room.
func normalizeVoiceRoomMaxUsers(key, value string) (string, error) {
	n, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || n < 0 || n == 1 || n > VoiceRoomMaxUsersCeiling {
		return "", fmt.Errorf("%s: must be 0 (no limit) or between 2 and %d", key, VoiceRoomMaxUsersCeiling)
	}
	return strconv.Itoa(n), nil
}

// VoiceRoomMaxUsersFromRead interprets a read of VoiceRoomMaxUsersKey. A missing row is the default. A failed
// read or a hand-edited value outside the accepted range is also the default, with ok false so the caller
// can log it: a damaged row never lifts the limit.
func VoiceRoomMaxUsersFromRead(stored string, err error) (maxUsers int, ok bool) {
	if err != nil {
		return VoiceRoomMaxUsersDefault, errors.Is(err, db.ErrNotFound)
	}
	normalized, nerr := normalizeVoiceRoomMaxUsers(VoiceRoomMaxUsersKey, stored)
	if nerr != nil {
		return VoiceRoomMaxUsersDefault, false
	}
	n, _ := strconv.Atoi(normalized)
	return n, true
}

// EffectiveVoiceMaxUsers is the limit a voice room is held to: the smaller of the channel's own limit and the
// server-wide room limit, where 0 on either side means that side sets none. 0 means no limit at all.
func EffectiveVoiceMaxUsers(channelMax, roomMax int) int {
	switch {
	case channelMax <= 0:
		return max(roomMax, 0)
	case roomMax <= 0:
		return channelMax
	}
	return min(channelMax, roomMax)
}
