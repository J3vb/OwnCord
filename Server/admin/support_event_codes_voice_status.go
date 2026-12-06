package admin

func init() {
	// Voice channel session: the time-in-channel timer and the status line.
	supportEventCodes["ws handleVoiceStatusSetV2 GetChannel"] = "ws_handlevoicestatussetv2_getchannel"
	supportEventCodes["ws handleVoiceStatusSetV2 SetChannelStatus"] = "ws_handlevoicestatussetv2_setchannelstatus"
	supportEventCodes["ws handleVoiceStatusSetV2 subject"] = "ws_handlevoicestatussetv2_subject"
	supportEventCodes["ws buildReady GetOccupiedVoiceChannelSessions"] = "ws_buildready_getoccupiedvoicechannelsessions"
	supportEventCodes["ws voice join: read channel session"] = "ws_voice_join_read_channel_session"
}
