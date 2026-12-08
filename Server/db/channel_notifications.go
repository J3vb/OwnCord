package db

import "slices"

// Notification levels an admin may set as a default, per channel (channels.default_notification_level)
// and for the server (settings key default_notification_level).
const (
	NotificationLevelAll      = "all"
	NotificationLevelMentions = "mentions"
)

// notificationLevels is the closed set of default levels; the empty string is "no default" and is not in it.
var notificationLevels = []string{NotificationLevelAll, NotificationLevelMentions}

// ValidNotificationLevel reports whether v is a level an admin may set (all or mentions).
func ValidNotificationLevel(v string) bool {
	return slices.Contains(notificationLevels, v)
}

// ChannelNotifications is the admin default notification level of a channel, embedded in Channel so the
// field reaches the wire without growing models.go.
type ChannelNotifications struct {
	// DefaultNotificationLevel is "all" or "mentions", or "" when the channel follows the server default.
	DefaultNotificationLevel string `json:"default_notification_level,omitempty"`
}
