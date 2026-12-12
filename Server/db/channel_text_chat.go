package db

// A voice channel's own text chat choice (channels.text_chat, migration 103). The empty string means the
// channel follows the server switch (settings key voice_text_chat_enabled).
const (
	TextChatOn  = "on"
	TextChatOff = "off"
)

// ValidTextChat reports whether v is a stored per-channel choice: "", "on" or "off".
func ValidTextChat(v string) bool {
	return v == "" || v == TextChatOn || v == TextChatOff
}

// ChannelTextChat is a voice channel's text chat choice, embedded in Channel so the field reaches the wire
// without growing models.go.
type ChannelTextChat struct {
	// TextChat is "on" or "off", or "" when the channel follows the server switch.
	TextChat string `json:"text_chat,omitempty"`
}
