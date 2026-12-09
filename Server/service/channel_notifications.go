package service

import (
	"errors"
	"fmt"
	"strings"

	"github.com/J3vb/OwnCord/Server/db"
)

// DefaultNotificationLevelKey is the settings key holding the server default notification level ("all" or
// "mentions"); a missing or blank row means no admin default, so no migration seeds it.
const DefaultNotificationLevelKey = "default_notification_level"

// NormalizeDefaultNotificationLevel lower-cases and trims an admin default notification level. Empty means no
// default (a channel follows the server, the server sets none); anything but all or mentions is ErrBadRequest.
// field names the value in the error.
func NormalizeDefaultNotificationLevel(field, v string) (string, error) {
	level := strings.ToLower(strings.TrimSpace(v))
	if level == "" || db.ValidNotificationLevel(level) {
		return level, nil
	}
	return "", fmt.Errorf("%s must be one of all, mentions or empty%.0w", field, ErrBadRequest)
}

// DefaultNotificationLevel reads a stored server default: the level when valid, "" (no default) for a blank or
// hand-edited value, so a damaged row never imposes a level.
func DefaultNotificationLevel(stored string) string {
	level := strings.ToLower(strings.TrimSpace(stored))
	if db.ValidNotificationLevel(level) {
		return level
	}
	return ""
}

// DefaultNotificationLevelFromRead interprets a read of DefaultNotificationLevelKey: a missing row
// (db.ErrNotFound) is no default; any other error is returned for the caller to log.
func DefaultNotificationLevelFromRead(stored string, err error) (string, error) {
	if errors.Is(err, db.ErrNotFound) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("read %s: %w", DefaultNotificationLevelKey, err)
	}
	return DefaultNotificationLevel(stored), nil
}

// writtenNotificationLevel is the level of the row an update wrote, or the requested one when that row could
// not be read back.
func writtenNotificationLevel(written *db.Channel, requested string) string {
	if written == nil {
		return requested
	}
	return written.DefaultNotificationLevel
}

// notificationAuditSuffix names a changed default notification level in a channel audit row; empty when
// unchanged.
func notificationAuditSuffix(before, after string) string {
	if before == after {
		return ""
	}
	if after == "" {
		return ", notification default cleared"
	}
	return ", notification default " + after
}
