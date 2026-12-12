package service

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// Limits on the settings the first-run wizard and the admin settings PATCH both write; one copy so the two
// cannot drift.
const (
	// MaxServerNameLen and MaxMotdLen bound the trimmed value in bytes.
	MaxServerNameLen = 100
	MaxMotdLen       = 500
	// MaxAppealContactLen bounds the appeal contact in characters (runes).
	MaxAppealContactLen = 200
	// MaxUploadSizeMB is the largest upload cap either surface accepts (10 GiB); the smallest is 1 MB.
	MaxUploadSizeMB = 10240
)

// voiceQualityPresets are the presets the voice code maps to a bitrate (ws.voiceQualities); ws pins the two
// lists equal in a test.
var voiceQualityPresets = []string{"low", "medium", "high"}

// VoiceQualityPresets returns the accepted voice_quality values.
func VoiceQualityPresets() []string { return slices.Clone(voiceQualityPresets) }

// NormalizeServerName trims a server name and requires 1 to MaxServerNameLen bytes.
func NormalizeServerName(v string) (string, error) {
	name := strings.TrimSpace(v)
	if name == "" {
		return "", errors.New("server_name cannot be empty")
	}
	if len(name) > MaxServerNameLen {
		return "", fmt.Errorf("server_name must be at most %d characters", MaxServerNameLen)
	}
	return name, nil
}

// NormalizeMotd trims a message of the day and bounds it to MaxMotdLen bytes; empty clears it.
func NormalizeMotd(v string) (string, error) {
	motd := strings.TrimSpace(v)
	if len(motd) > MaxMotdLen {
		return "", fmt.Errorf("motd must be at most %d characters", MaxMotdLen)
	}
	return motd, nil
}

// AppealContactKey is the settings key holding the line a banned member is shown when sign-in is refused.
// A missing row means nothing is shown, so no migration seeds it.
const AppealContactKey = "appeal_contact"

// NormalizeAppealContact trims the appeal contact and requires single-line visible text of at most
// MaxAppealContactLen characters: no control characters, invisible characters or stacked combining marks.
// Empty clears it. It is stored and shown as text, so no markup is stripped.
func NormalizeAppealContact(v string) (string, error) {
	if len(v) > MaxAppealContactLen*4 {
		return "", fmt.Errorf("%s must be at most %d characters", AppealContactKey, MaxAppealContactLen)
	}
	contact := auth.CollapseSpaces(v)
	if err := auth.ValidateVisibleText(contact); err != nil {
		return "", fmt.Errorf("%s %w", AppealContactKey, err)
	}
	if utf8.RuneCountInString(contact) > MaxAppealContactLen {
		return "", fmt.Errorf("%s must be at most %d characters", AppealContactKey, MaxAppealContactLen)
	}
	return contact, nil
}

// NormalizeVoiceQuality lower-cases and trims a voice quality preset and requires one the voice code accepts.
func NormalizeVoiceQuality(v string) (string, error) {
	q := strings.ToLower(strings.TrimSpace(v))
	if !slices.Contains(voiceQualityPresets, q) {
		return "", fmt.Errorf("voice_quality must be one of: %s", strings.Join(voiceQualityPresets, ", "))
	}
	return q, nil
}

// normalizeMaxUploadBytes requires whole bytes from 1 MB to MaxUploadSizeMB and returns canonical decimal
// form.
func normalizeMaxUploadBytes(v string) (string, error) {
	const minBytes, maxBytes = int64(1) << 20, int64(MaxUploadSizeMB) << 20
	n, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
	if err != nil || n < minBytes || n > maxBytes {
		return "", fmt.Errorf("max_upload_bytes must be a whole number of bytes from %d (1 MB) to %d (%d MB)", minBytes, maxBytes, MaxUploadSizeMB)
	}
	return strconv.FormatInt(n, 10), nil
}

// normalizeValueSetting validates the settings whose limits the wizard shares (plus voice_owner_movable,
// game_activity_enabled, voice_text_chat_enabled, the video cap and the default notification level); ok=false for any other key.
func normalizeValueSetting(key, value string) (normalized string, ok bool, err error) {
	switch key {
	case "server_name":
		normalized, err = NormalizeServerName(value)
	case "motd":
		normalized, err = NormalizeMotd(value)
	case AppealContactKey:
		normalized, err = NormalizeAppealContact(value)
	case "voice_quality":
		normalized, err = NormalizeVoiceQuality(value)
	case "max_upload_bytes":
		normalized, err = normalizeMaxUploadBytes(value)
	case VoiceMaxVideoKbpsKey:
		normalized, err = normalizeVoiceMaxVideoKbps(key, value)
	case VoiceRoomMaxUsersKey:
		normalized, err = normalizeVoiceRoomMaxUsers(key, value)
	case ServerUploadMbpsKey:
		normalized, err = normalizeServerUploadMbps(key, value)
	case DefaultNotificationLevelKey:
		normalized, err = NormalizeDefaultNotificationLevel(key, value)
	case MentionSpamLimitKey:
		normalized, err = normalizeMentionSpamLimit(key, value)
	case NewMemberWaitKey:
		normalized, err = normalizeNewMemberWait(key, value)
	case JoinAlarmCountKey, JoinAlarmMinutesKey, JoinAlarmAutoLockdownKey:
		normalized, err = normalizeJoinAlarmSetting(key, value)
	case VoiceOwnerMovableKey, GameActivityEnabledKey, VoiceTextChatEnabledKey:
		var parsed bool
		if parsed, err = parseSettingsPatchBool(value); err != nil {
			err = fmt.Errorf("%s: %w", key, err)
		}
		normalized = strconv.FormatBool(parsed)
	default:
		return "", false, nil
	}
	return normalized, true, err
}

type settingGetter interface {
	GetSetting(ctx context.Context, key string) (string, error)
}

func getBooleanSetting(ctx context.Context, st settingGetter, key string, defaultValue bool) (bool, error) {
	value, err := st.GetSetting(ctx, key)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return defaultValue, nil
		}
		return false, err
	}
	return parseBooleanSettingValue(value)
}

func parseBooleanSettingValue(value string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "1", "true":
		return true, nil
	case "0", "false":
		return false, nil
	default:
		return false, fmt.Errorf("invalid boolean setting value %q", value)
	}
}
