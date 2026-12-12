package admin

// The settings PATCH handler's log message. It lives beside
// support_event_codes.go because that table is at the file-size ceiling; init
// folds it in.
func init() {
	supportEventCodes["settings patch failed"] = "settings_patch_failed"
	// The hub's game activity switch: the setting could not be
	// read, at construction (stage=init) or on a save (stage=apply).
	supportEventCodes["game_activity_policy: reading the setting failed"] = "game_activity_policy_unreadable"
	// The hub's video upload cap, same stages.
	supportEventCodes["video_bitrate_cap: reading the setting failed"] = "video_bitrate_cap_unreadable"
	// The hub's server default notification level, same stages.
	supportEventCodes["notification_default: reading the setting failed"] = "notification_default_unreadable"
	supportEventCodes["voice_text_chat: reading the setting failed"] = "voice_text_chat_unreadable"
	supportEventCodes["voice_text_chat_enabled: reading the setting failed, chat stays on"] = "voice_text_chat_unreadable"
	// The voice join path's server-wide room limit: unreadable or damaged, so the default applies.
	supportEventCodes["voice_room_max_users: reading the setting failed, using the default"] = "voice_room_max_users_unreadable"
	// A voice room reached 80% of its size limit; online administrators were told.
	supportEventCodes["voice room nearing its size limit"] = "voice_room_nearing_limit"
}
