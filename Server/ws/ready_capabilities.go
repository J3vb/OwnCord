package ws

import "github.com/J3vb/OwnCord/Server/service"

// readyCapabilities is the capabilities object a ready frame advertises. A new
// client reads each flag to decide whether the server understands a feature,
// so a flag is added here in the change that makes the feature work.
//
// A struct, not a map: every ready builds one, and a map of boxed values cost
// about 1 KB per ready (TestWriteReady_AllocatesAFifthOfTheRoster). Fields stay
// in key order so the encoded bytes match what the map produced.
type readyCapabilitiesPayload struct {
	BatchReads                bool  `json:"batch_reads"`   // POST /api/v1/batch
	ChannelMedia              bool  `json:"channel_media"` // GET /api/v1/channels/{id}/media and /media/months
	DMPrivacy                 bool  `json:"dm_privacy"`
	Forums                    bool  `json:"forums"`             // forum_post_create and a forum's posts
	GameActivity              bool  `json:"game_activity"`      // activity_update, presence.activity and ready.activities; false while an admin has it off
	IDMentions                bool  `json:"id_mentions"`        // <@id> and <@&id> tokens in content resolve to a user or a role
	LinkPreviews              bool  `json:"link_previews"`      // message_link_previews frames and link_previews on messages; false while link_previews.enabled is off
	ListeningActivity         bool  `json:"listening_activity"` // listening_update, presence.listening and ready.listening; follows the same switch as game_activity
	ManageNicknames           bool  `json:"manage_nicknames"`   // PUT /api/v1/moderation/users/{id}/nickname
	MediaSuffix               bool  `json:"media_suffix"`       // media URLs also answer with a file extension on the last path part
	MessageDeduplication      bool  `json:"message_deduplication"`
	MessageRetryFloorMS       int64 `json:"message_retry_floor_ms"`
	MessageRetryWindowSeconds int64 `json:"message_retry_window_seconds"`
	MultiRole                 bool  `json:"multi_role"` // role_ids, hoist, role add/remove
	Polls                     bool  `json:"polls"`
	ProfileBanners            bool  `json:"profile_banners"`
	ReadPointer               bool  `json:"read_pointer"`
	Stickers                  bool  `json:"stickers"`       // sticker_id on chat_send, chat_message.sticker and sticker_update
	ThreadFollows             bool  `json:"thread_follows"` // thread_follow, thread_follow_update and ready.threads
	Threads                   bool  `json:"threads"`        // thread_* commands and frames
	UserNotes                 bool  `json:"user_notes"`
	VoiceMessages             bool  `json:"voice_messages"` // duration_ms and waveform on an upload and its attachment
	VoiceSpeaking             bool  `json:"voice_speaking"` // voice_speak and its voice_speaking relay
}

// readyCapabilities builds the payload. threadsAndForums is one switch: forums ride the thread
// service, so both are advertised exactly when it is wired.
func readyCapabilities(retryFloorMS int64, threadsAndForums, gameActivity, linkPreviews bool) readyCapabilitiesPayload {
	return readyCapabilitiesPayload{
		BatchReads:                true,
		ChannelMedia:              true,
		DMPrivacy:                 true,
		Forums:                    threadsAndForums,
		GameActivity:              gameActivity,
		IDMentions:                true,
		LinkPreviews:              linkPreviews,
		ListeningActivity:         gameActivity,
		ManageNicknames:           true,
		MediaSuffix:               true,
		MessageDeduplication:      true,
		MessageRetryFloorMS:       retryFloorMS,
		MessageRetryWindowSeconds: int64(service.MessageRetryWindow.Seconds()),
		MultiRole:                 true,
		Polls:                     true,
		ProfileBanners:            true,
		ReadPointer:               true,
		Stickers:                  true,
		ThreadFollows:             threadsAndForums,
		Threads:                   threadsAndForums,
		UserNotes:                 true,
		VoiceMessages:             true,
		VoiceSpeaking:             true,
	}
}
