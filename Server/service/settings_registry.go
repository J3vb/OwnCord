package service

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/storage"
)

// settingDef declares one server setting once: every fact the settings PATCH needs about a key is read from
// its row, so a new setting is a row here plus the code that uses it.
type settingDef struct {
	key string
	// normalize validates a PATCH value and returns the form stored; nil stores the value as sent (a row that
	// is checked later against the database, like the welcome channel).
	normalize func(key, value string) (string, error)
	// ownerOnly: readable by MANAGE_SERVER, but a PATCH touching it must come from the Owner.
	ownerOnly bool
	// refusal, when set, refuses every PATCH of the key with "<key> is <refusal>, not here": a row config.yaml
	// owns, or one with its own route.
	refusal string
	// client, when set, makes the setting one every client is told: auth_ok's server_settings carries it and
	// the server_settings frame sends it after a save. It turns a read of the row into the value sent; a
	// failed read returns the row's safe fallback value with the error for the caller to log.
	client func(stored string, readErr error) (any, error)
}

// settingDefs is every key the settings PATCH knows. Keys missing here are refused as unknown.
var settingDefs = []settingDef{
	{key: "server_name", normalize: withoutKey(NormalizeServerName)},
	{key: "motd", normalize: withoutKey(NormalizeMotd)},
	{key: AppealContactKey, normalize: withoutKey(NormalizeAppealContact)},
	{key: "require_2fa", normalize: normalizeBitSetting},
	{key: registrationModeKey, normalize: normalizeRegistrationModeSetting},
	{key: "backup_schedule", normalize: normalizeBackupSetting, ownerOnly: true},
	{key: "backup_retention", normalize: normalizeBackupRetention, ownerOnly: true},
	{key: BackupScopeKey, normalize: normalizeBackupSetting, ownerOnly: true},
	{key: BackupDiskAckKey, normalize: normalizeBackupSetting, ownerOnly: true},
	{key: db.RetentionDaysKey, normalize: normalizeMessageRetention},
	{key: UploadBlockedExtensionsKey, normalize: normalizeExtensionList, ownerOnly: true},
	{key: UploadAllowedExtensionsKey, normalize: normalizeExtensionList, ownerOnly: true},
	{key: AFKTimeoutKey, normalize: normalizeAFKTimeout},
	{key: VoiceOwnerMovableKey, normalize: normalizeBoolSetting, ownerOnly: true},
	{key: GameActivityEnabledKey, normalize: normalizeBoolSetting, client: clientValueOK(GameActivityEnabledFromRead)},
	{key: WelcomeChannelKey},
	{key: VoiceMaxVideoKbpsKey, normalize: normalizeVoiceMaxVideoKbps, client: clientValueOK(voiceMaxVideoKbpsFromRead)},
	{key: VoiceRoomMaxUsersKey, normalize: normalizeVoiceRoomMaxUsers},
	{key: ServerUploadMbpsKey, normalize: normalizeServerUploadMbps},
	{key: DefaultNotificationLevelKey, normalize: NormalizeDefaultNotificationLevel, client: clientValue(DefaultNotificationLevelFromRead)},
	{key: JoinAlarmCountKey, normalize: normalizeJoinAlarmSetting},
	{key: JoinAlarmMinutesKey, normalize: normalizeJoinAlarmSetting},
	{key: JoinAlarmAutoLockdownKey, normalize: normalizeJoinAlarmSetting},
	{key: NewMemberWaitKey, normalize: normalizeNewMemberWait},
	{key: MentionSpamLimitKey, normalize: normalizeMentionSpamLimit},
	{key: VoiceTextChatEnabledKey, normalize: normalizeBoolSetting, client: clientValue(VoiceTextChatEnabledFromRead)},
	{key: VoiceVideoFECEnabledKey, normalize: normalizeBoolSetting, client: clientValue(VoiceVideoFECEnabledFromRead)},

	// Shown on the settings page but read by nothing: config.yaml owns them.
	{key: "max_upload_bytes", refusal: "set in config.yaml"},
	{key: "voice_quality", refusal: "set in config.yaml"},
	// Their own route: the server icon is a file plus its hash (PUT /admin/api/server-icon), the lockdown rows
	// go through /api/v1/server/lockdown.
	{key: ServerIconKey, refusal: "set with the server icon upload"},
	{key: db.LockdownUntilKey, refusal: "set with the lockdown switch"},
	{key: db.LockdownReasonKey, refusal: "set with the lockdown switch"},
}

// settingsByKey indexes settingDefs; built once, never written after init.
var settingsByKey = indexSettingDefs(settingDefs)

func indexSettingDefs(defs []settingDef) map[string]*settingDef {
	byKey := make(map[string]*settingDef, len(defs))
	for i := range defs {
		d := &defs[i]
		if _, dup := byKey[d.key]; dup {
			panic("service: setting " + d.key + " declared twice")
		}
		byKey[d.key] = d
	}
	return byKey
}

// clientSettingKeys lists the rows with a client part, in table order; built once.
var clientSettingKeys = func() []string {
	var keys []string
	for _, d := range settingDefs {
		if d.client != nil {
			keys = append(keys, d.key)
		}
	}
	return keys
}()

// ClientSettingKeys lists the settings every client is told (auth_ok's server_settings), in table order.
func ClientSettingKeys() []string { return slices.Clone(clientSettingKeys) }

// ClientSettingValue turns a read of a client setting's row into the value clients get. A missing row
// (db.ErrNotFound) is the setting's default. Any other failed read returns the setting's safe fallback with
// the error, for the caller to log. ok is false for a key that is not a client setting.
func ClientSettingValue(key, stored string, readErr error) (value any, ok bool, err error) {
	d, found := settingsByKey[key]
	if !found || d.client == nil {
		return nil, false, nil
	}
	value, err = d.client(stored, readErr)
	return value, true, err
}

// clientValue adapts a typed read interpreter to a row's client part.
func clientValue[T any](fromRead func(stored string, readErr error) (T, error)) func(string, error) (any, error) {
	return func(stored string, readErr error) (any, error) {
		v, err := fromRead(stored, readErr)
		return v, err
	}
}

// clientValueOK adapts a read interpreter that reports a failed read with ok=false and its value unset: the
// row's safe fallback is then the zero value (game activity off, no video cap).
func clientValueOK[T any](fromRead func(stored string, readErr error) (T, bool, error)) func(string, error) (any, error) {
	return func(stored string, readErr error) (any, error) {
		v, ok, err := fromRead(stored, readErr)
		if !ok {
			var zero T
			return zero, err
		}
		return v, nil
	}
}

// voiceMaxVideoKbpsFromRead is the video cap as clients get it in server_settings: kbit/s as stored, 0 for no
// cap.
func voiceMaxVideoKbpsFromRead(stored string, readErr error) (int, bool, error) {
	bitrate, ok, err := VoiceMaxVideoBitrateFromRead(stored, readErr)
	return bitrate / 1000, ok, err
}

// IsOwnerOnlySettingKey reports whether a PATCH touching key must come from the Owner.
func IsOwnerOnlySettingKey(key string) bool {
	d, ok := settingsByKey[key]
	return ok && d.ownerOnly
}

// writableSetting returns key's row, or the ErrBadRequest refusal for a key the PATCH must not write. %.0w
// wraps ErrBadRequest without its text: the admin response bodies are pinned to exactly these messages.
func writableSetting(key string) (*settingDef, error) {
	d, ok := settingsByKey[key]
	if !ok {
		return nil, fmt.Errorf("unknown setting key: %q%.0w", key, ErrBadRequest)
	}
	if d.refusal != "" {
		return nil, fmt.Errorf("%s is %s, not here%.0w", key, d.refusal, ErrBadRequest)
	}
	return d, nil
}

// normalizeSettingUpdates checks every key is writable, then normalizes every value; nothing is returned
// unless all pass. Refusals come first so an unknown key is never reported as a bad value.
func normalizeSettingUpdates(updates map[string]string) (map[string]string, error) {
	defs := make(map[string]*settingDef, len(updates))
	for key := range updates {
		d, err := writableSetting(key)
		if err != nil {
			return nil, err
		}
		defs[key] = d
	}
	normalized := make(map[string]string, len(updates))
	for key, value := range updates {
		normalized[key] = value
		if norm := defs[key].normalize; norm != nil {
			v, err := norm(key, value)
			if err != nil {
				return nil, fmt.Errorf("%w%.0w", err, ErrBadRequest)
			}
			normalized[key] = v
		}
	}
	return normalized, nil
}

// withoutKey adapts a normalizer whose messages already name its key.
func withoutKey(fn func(value string) (string, error)) func(key, value string) (string, error) {
	return func(_, value string) (string, error) { return fn(value) }
}

// normalizeBoolSetting stores a switch as "true" or "false".
func normalizeBoolSetting(key, value string) (string, error) {
	parsed, err := parseSettingsPatchBool(value)
	if err != nil {
		return "", fmt.Errorf("%s: %w", key, err)
	}
	return strconv.FormatBool(parsed), nil
}

// normalizeBitSetting stores a switch as "1" or "0" (require_2fa's stored form).
func normalizeBitSetting(key, value string) (string, error) {
	parsed, err := parseSettingsPatchBool(value)
	if err != nil {
		return "", fmt.Errorf("%s: %w", key, err)
	}
	if parsed {
		return "1", nil
	}
	return "0", nil
}

func normalizeRegistrationModeSetting(key, value string) (string, error) {
	mode, ok := ParseRegistrationMode(value)
	if !ok {
		return "", fmt.Errorf("%s: must be one of closed, invite, approval, open", key)
	}
	return string(mode), nil
}

func normalizeMessageRetention(key, value string) (string, error) {
	return normalizeRetentionDays(key, value, RetentionMinDays, RetentionMaxDays)
}

func normalizeBackupRetention(key, value string) (string, error) {
	return normalizeRetentionDays(key, value, BackupRetentionMinDays, BackupRetentionMaxDays)
}

func normalizeExtensionList(key, value string) (string, error) {
	list, err := storage.ParseExtensionList(value)
	if err != nil {
		return "", fmt.Errorf("%s: %w", key, err)
	}
	return strings.Join(list, ","), nil
}
