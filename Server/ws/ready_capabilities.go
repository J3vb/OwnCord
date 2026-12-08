package ws

import "github.com/J3vb/OwnCord/Server/service"

// readyCapabilities is the capabilities object a ready frame advertises. A new
// client reads each flag to decide whether the server understands a feature,
// so a flag is added here in the change that makes the feature work. Since
// protocol epoch 2 only flags that follow a runtime switch, and the retry
// timings, are sent: a feature every epoch-2 server has needs no flag.
//
// A struct, not a map: every ready builds one, and a map of boxed values cost
// about 1 KB per ready (TestWriteReady_AllocatesAFifthOfTheRoster). Fields stay
// in key order so the encoded bytes match what the map produced.
type readyCapabilitiesPayload struct {
	Forums                    bool  `json:"forums"`             // forum_post_create and a forum's posts
	GameActivity              bool  `json:"game_activity"`      // activity_update, presence.activity and ready.activities; false while an admin has it off
	LinkPreviews              bool  `json:"link_previews"`      // message_link_previews frames and link_previews on messages; false while link_previews.enabled is off
	ListeningActivity         bool  `json:"listening_activity"` // listening_update, presence.listening and ready.listening; follows the same switch as game_activity
	MessageRetryFloorMS       int64 `json:"message_retry_floor_ms"`
	MessageRetryWindowSeconds int64 `json:"message_retry_window_seconds"`
	SidebarPins               bool  `json:"sidebar_pins"`   // sidebar_pin, sidebar_pins_update and ready.sidebar_pins; follows the pin service
	ThreadFollows             bool  `json:"thread_follows"` // thread_follow, thread_follow_update and ready.threads
	Threads                   bool  `json:"threads"`        // thread_* commands and frames
}

// readyCapabilities builds the payload. threadsAndForums is one switch: forums ride the thread
// service, so both are advertised exactly when it is wired.
func readyCapabilities(retryFloorMS int64, threadsAndForums, gameActivity, linkPreviews, sidebarPins bool) readyCapabilitiesPayload {
	return readyCapabilitiesPayload{
		Forums:                    threadsAndForums,
		GameActivity:              gameActivity,
		LinkPreviews:              linkPreviews,
		ListeningActivity:         gameActivity,
		MessageRetryFloorMS:       retryFloorMS,
		MessageRetryWindowSeconds: int64(service.MessageRetryWindow.Seconds()),
		SidebarPins:               sidebarPins,
		ThreadFollows:             threadsAndForums,
		Threads:                   threadsAndForums,
	}
}
