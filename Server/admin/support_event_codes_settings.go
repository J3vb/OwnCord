package admin

// The settings PATCH handler's log message. It lives beside
// support_event_codes.go because that table is at the file-size ceiling; init
// folds it in.
func init() {
	supportEventCodes["settings patch failed"] = "settings_patch_failed"
	// One of the hub's client settings (the log names the key): the setting could not be read, at
	// construction (stage=init) or on a save (stage=apply).
	supportEventCodes["server_settings: reading a setting failed"] = "server_setting_unreadable"
	supportEventCodes["voice_text_chat_enabled: reading the setting failed, chat stays on"] = "voice_text_chat_unreadable"
	// The voice join path's server-wide room limit: unreadable or damaged, so the default applies.
	supportEventCodes["voice_room_max_users: reading the setting failed, using the default"] = "voice_room_max_users_unreadable"
	// A voice room reached 80% of its size limit; online administrators were told.
	supportEventCodes["voice room nearing its size limit"] = "voice_room_nearing_limit"
}
