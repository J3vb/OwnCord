package admin

// The sidebar pin resend's and the voice session announce's log messages,
// beside support_event_codes.go because that table is at the file-size ceiling.
func init() {
	supportEventCodes["hub: sidebar pin users after a visibility change"] = "hub_sidebar_pin_users_failed"
	supportEventCodes["ws: sidebar pins check after a visibility change failed"] = "ws_sidebar_pins_check_failed"
	supportEventCodes["ws: sidebar pins resend after a visibility change failed"] = "ws_sidebar_pins_resend_failed"
	supportEventCodes["ws voice leave: read channel session"] = "ws_voice_leave_read_channel_session"
	supportEventCodes["ws voice leave: read channel roster"] = "ws_voice_leave_read_channel_roster"
}
