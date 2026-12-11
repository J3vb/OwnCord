package ws

// voiceRosterPayload is what a joiner or a resumed socket learns about the other members of its voice
// channel: their voice_state, voice_e2ee_announce and voice_watching payloads, applied in that order. One
// frame per member filled the joiner's send queue (sendBufSize) in a room of a few hundred and disconnected
// it. States is empty on a resume: the ready snapshot or replay carries them there.
type voiceRosterPayload struct {
	ChannelID int64                        `json:"channel_id"`
	States    []voiceStatePayload          `json:"states"`
	Keys      []voiceE2EEAnnounceBroadcast `json:"keys"`
	Watching  []voiceWatchingBroadcast     `json:"watching"`
}

// voiceRosterChunk caps the entries of one voice_roster frame, counted over its three lists. An entry is at
// most about 1 KB, so a frame stays far under the client's 1 MiB frame limit, and a room of N takes at most
// 3*N/200 frames of the joiner's send queue (about 60 for 4,000).
const voiceRosterChunk = 200

// sendVoiceRoster sends c the other members of channelID: states (built by voiceStatePayloadsExcept, so
// without c's own row), their E2EE keys and what they watch, or nothing when there is none. A client that
// has not declared voice_roster gets the older one frame per item.
func (h *Hub) sendVoiceRoster(c *Client, channelID int64, states []voiceStatePayload) {
	if !c.features.voiceRoster {
		for _, vs := range states {
			c.sendMsg(buildJSON(wsMsg{Type: MsgTypeVoiceState, Payload: vs}))
		}
		h.sendVoicePeerKeys(c, channelID)
		h.sendVoicePeerWatching(c, channelID)
		return
	}
	for _, p := range voiceRosterFrames(channelID, states,
		h.voicePeerKeys(channelID, c.userID), h.voicePeerWatching(channelID, c.userID)) {
		c.sendMsg(buildVoiceRoster(p))
	}
}

// voiceRosterFrames splits the lists, in order, into frames of at most voiceRosterChunk entries; none when
// all three are empty, as the older path sends nothing for an empty room.
func voiceRosterFrames(channelID int64, states []voiceStatePayload, keys []voiceE2EEAnnounceBroadcast, watching []voiceWatchingBroadcast) []voiceRosterPayload {
	var frames []voiceRosterPayload
	for len(states)+len(keys)+len(watching) > 0 {
		room := voiceRosterChunk
		p := voiceRosterPayload{ChannelID: channelID}
		p.States, states, room = takeRoster(states, room)
		p.Keys, keys, room = takeRoster(keys, room)
		p.Watching, watching, _ = takeRoster(watching, room)
		frames = append(frames, p)
	}
	return frames
}

// takeRoster moves up to room entries off the front of list; taken is never nil, so it encodes as [].
func takeRoster[T any](list []T, room int) (taken, rest []T, left int) {
	n := min(len(list), room)
	return append(make([]T, 0, n), list[:n]...), list[n:], room - n
}

func buildVoiceRoster(p voiceRosterPayload) []byte {
	return buildJSON(wsMsg{Type: MsgTypeVoiceRoster, Payload: p})
}
