package ws

// voiceRosterPayload is what a joiner or a resumed socket learns about the other members of its voice
// channel, in one frame: their voice_state, voice_e2ee_announce and voice_watching payloads, applied in that
// order. One frame per member filled the joiner's send queue (sendBufSize) in a room of a few hundred and
// disconnected it. States is empty on a resume: the ready snapshot or replay carries them there.
type voiceRosterPayload struct {
	ChannelID int64                        `json:"channel_id"`
	States    []voiceStatePayload          `json:"states"`
	Keys      []voiceE2EEAnnounceBroadcast `json:"keys"`
	Watching  []voiceWatchingBroadcast     `json:"watching"`
}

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
	if states == nil {
		states = []voiceStatePayload{}
	}
	p := voiceRosterPayload{
		ChannelID: channelID,
		States:    states,
		Keys:      h.voicePeerKeys(channelID, c.userID),
		Watching:  h.voicePeerWatching(channelID, c.userID),
	}
	// Nothing to tell, as the older path sends nothing: an empty room, or a resume with no peer keys.
	if len(p.States) == 0 && len(p.Keys) == 0 && len(p.Watching) == 0 {
		return
	}
	c.sendMsg(buildVoiceRoster(p))
}

func buildVoiceRoster(p voiceRosterPayload) []byte {
	return buildJSON(wsMsg{Type: MsgTypeVoiceRoster, Payload: p})
}
