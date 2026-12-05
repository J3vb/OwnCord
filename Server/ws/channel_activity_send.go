package ws

import (
	"encoding/binary"
	"maps"
	"slices"
)

// sendChannelActivity sends each reader's unread entries. Most readers get the same
// list (every busy channel but the one they focus), so each distinct list is encoded
// once and its bytes shared, as a broadcast's are.
func (h *Hub) sendChannelActivity(perUser map[int64][]channelActivityEntry, focus activityFocus, reads map[readKey]readMark) {
	frames := make(map[string][]byte)
	var key []byte
	for _, uid := range slices.Sorted(maps.Keys(perUser)) {
		entries := slices.DeleteFunc(perUser[uid], func(e channelActivityEntry) bool {
			return e.MessageID <= reads[readKey{uid, e.ChannelID}].msgID
		})
		if len(entries) == 0 {
			continue
		}
		// Resolved at send time: a reconnect inside the window gets the frame on
		// its new connection.
		for _, c := range h.clientsOf(uid) {
			shown := activityShown(entries, c, focus)
			if len(shown) == 0 {
				continue
			}
			key = activityFrameKey(key[:0], shown)
			frame, ok := frames[string(key)]
			if !ok {
				frame = buildJSON(wsMsg{
					Type:    MsgTypeChannelActivity,
					Payload: channelActivityPayload{Channels: shown},
				})
				frames[string(key)] = frame
			}
			c.sendLowMsg(frame)
		}
	}
}

// activityShown is the part of a reader's entries one connection gets: none for a
// channel it is focused on, and no forum entry for a client without forums. It
// copies only when something is left out.
func activityShown(entries []channelActivityEntry, c *Client, focus activityFocus) []channelActivityEntry {
	hidden := func(e channelActivityEntry) bool {
		return focus[e.ChannelID][c] || (e.forum && lacksForums(c))
	}
	if !slices.ContainsFunc(entries, hidden) {
		return entries
	}
	return slices.DeleteFunc(slices.Clone(entries), hidden)
}

// activityFrameKey appends a key that two entry lists share exactly when their
// encodings are equal: it covers every encoded field, and forum is applied before.
func activityFrameKey(dst []byte, entries []channelActivityEntry) []byte {
	for _, e := range entries {
		dst = binary.AppendVarint(dst, e.ChannelID)
		dst = binary.AppendVarint(dst, e.MessageID)
		var flags byte
		if e.MentionsYou {
			flags |= 1
		}
		if e.MentionsEveryone {
			flags |= 2
		}
		if e.AuthorID != nil {
			flags |= 4
		}
		dst = append(dst, flags)
		if e.AuthorID != nil {
			dst = binary.AppendVarint(dst, *e.AuthorID)
		}
	}
	return dst
}
