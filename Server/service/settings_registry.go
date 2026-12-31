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
	// facts is what SettingsSchema reports for a writable row: its kind, default and limits. The schema test
	// runs them through normalize, so they cannot drift from what the PATCH accepts.
	facts settingFacts
}

// settingDefs is every key the settings PATCH knows. Keys missing here are refused as unknown. Order is the
// order SettingsSchema reports.
var settingDefs = []settingDef{
	{key: "server_name", normalize: withoutKey(NormalizeServerName), facts: textFacts(defaultServerName)},
	{key: "motd", normalize: withoutKey(NormalizeMotd), facts: textFacts(defaultMotd)},
	{key: AppealContactKey, normalize: withoutKey(NormalizeAppealContact), facts: textFacts("")},
	{key: "require_2fa", normalize: normalizeBitSetting, facts: boolFacts("0")},
	{key: registrationModeKey, normalize: normalizeRegistrationModeSetting, facts: enumFacts(string(DefaultRegistrationMode), registrationModeOptions...)},
	{key: "backup_schedule", normalize: normalizeBackupSetting, ownerOnly: true, facts: enumFacts("off", backupScheduleOptions...)},
	{key: "backup_retention", normalize: normalizeBackupRetention, ownerOnly: true, facts: intFacts("0", BackupRetentionMinDays, BackupRetentionMaxDays).orZero()},
	// A missing row reads as "unset", which only the migration writes: the one default a PATCH cannot store.
	{key: BackupScopeKey, normalize: normalizeBackupSetting, ownerOnly: true, facts: enumFacts(BackupScopeUnset, BackupScopeDatabase, BackupScopeEverything)},
	{key: BackupDiskAckKey, normalize: normalizeBackupSetting, ownerOnly: true, facts: textFacts("")},
	{key: db.RetentionDaysKey, normalize: normalizeMessageRetention, facts: intFacts("0", 0, RetentionMaxDays)},
	// No default of their own: while no row is stored, config.yaml's list applies.
	{key: UploadBlockedExtensionsKey, normalize: normalizeExtensionList, ownerOnly: true, facts: listFacts()},
	{key: UploadAllowedExtensionsKey, normalize: normalizeExtensionList, ownerOnly: true, facts: listFacts()},
	{key: AFKTimeoutKey, normalize: normalizeAFKTimeout, facts: enumFacts(strconv.Itoa(AFKTimeoutDefaultSeconds), afkTimeoutOptions()...)},
	{key: VoiceOwnerMovableKey, normalize: normalizeBoolSetting, ownerOnly: true, facts: boolFacts("true")},
	{key: GameActivityEnabledKey, normalize: normalizeBoolSetting, client: clientValueOK(GameActivityEnabledFromRead), facts: boolFacts("true")},
	{key: WelcomeChannelKey, facts: channelFacts()},
	{key: VoiceMaxVideoKbpsKey, normalize: normalizeVoiceMaxVideoKbps, client: clientValueOK(voiceMaxVideoKbpsFromRead), facts: intFacts("0", VoiceMaxVideoKbpsMin, VoiceMaxVideoKbpsMax).orZero()},
	{key: VoiceRoomMaxUsersKey, normalize: normalizeVoiceRoomMaxUsers, facts: intFacts(strconv.Itoa(VoiceRoomMaxUsersDefault), 2, VoiceRoomMaxUsersCeiling).orZero()},
	{key: ServerUploadMbpsKey, normalize: normalizeServerUploadMbps, facts: intFacts("0", 0, ServerUploadMbpsMax)},
	{key: DefaultNotificationLevelKey, normalize: NormalizeDefaultNotificationLevel, client: clientValue(DefaultNotificationLevelFromRead), facts: enumFacts("", "", db.NotificationLevelAll, db.NotificationLevelMentions)},
	{key: JoinAlarmCountKey, normalize: normalizeJoinAlarmSetting, facts: intFacts(strconv.Itoa(JoinAlarmDefaultCount), 2, JoinAlarmMaxCount).orZero()},
	{key: JoinAlarmMinutesKey, normalize: normalizeJoinAlarmSetting, facts: intFacts(strconv.Itoa(JoinAlarmDefaultMinutes), 1, JoinAlarmMaxMinutes)},
	{key: JoinAlarmAutoLockdownKey, normalize: normalizeJoinAlarmSetting, facts: boolFacts("false")},
	// Blank is automatic: the wait then follows the registration mode.
	{key: NewMemberWaitKey, normalize: normalizeNewMemberWait, facts: intFacts("", 0, NewMemberWaitMaxMinutes).orEmpty()},
	{key: MentionSpamLimitKey, normalize: normalizeMentionSpamLimit, facts: intFacts(strconv.Itoa(MentionSpamDefaultLimit), 0, MentionSpamMaxLimit)},
	{key: VoiceTextChatEnabledKey, normalize: normalizeBoolSetting, client: clientValue(VoiceTextChatEnabledFromRead), facts: boolFacts("true")},
	{key: VoiceVideoFECEnabledKey, normalize: normalizeBoolSetting, client: clientValue(VoiceVideoFECEnabledFromRead), facts: boolFacts("true")},
	// Owner only: switching it on makes the server's address public.
	{key: DiscoveryEnabledKey, normalize: normalizeBoolSetting, ownerOnly: true, facts: boolFacts("false")},
	{key: DiscoveryDescriptionKey, normalize: normalizeDiscoveryDescription, ownerOnly: true, facts: textFacts("")},
	{key: DiscoveryTagsKey, normalize: normalizeDiscoveryTags, ownerOnly: true, facts: choicesFacts(discoveryTagOptions)},
	{key: DiscoveryLanguagesKey, normalize: normalizeDiscoveryLanguages, ownerOnly: true, facts: choicesFacts(discoveryLanguageOptions)},
	{key: DiscoveryRegionKey, normalize: normalizeDiscoveryRegion, ownerOnly: true, facts: enumFacts("", discoveryRegionOptions...)},

	// Shown on the settings page but read by nothing: config.yaml owns them.
	{key: "max_upload_bytes", refusal: "set in config.yaml"},
	{key: "voice_quality", refusal: "set in config.yaml"},
	// Their own route: the server icon is a file plus its hash (PUT /admin/api/server-icon), the lockdown rows
	// go through /api/v1/server/lockdown.
	{key: ServerIconKey, refusal: "set with the server icon upload"},
	{key: DiscoveryApplyTokenKey, refusal: "made by the server when Discovery is switched on"},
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
	for i := range settingDefs {
		if d := &settingDefs[i]; d.client != nil {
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

// SettingKind is how a setting's value is read: the admin panel picks its control and its checks by it.
type SettingKind string

// The kinds of settings rows.
const (
	// SettingBool is a switch; its stored form is the row's default's form ("true"/"false", or "1"/"0").
	SettingBool SettingKind = "bool"
	// SettingInt is a whole number from Min to Max, or 0 with AllowsZero, or blank with AllowsEmpty.
	SettingInt SettingKind = "int"
	// SettingEnum is one of Options.
	SettingEnum SettingKind = "enum"
	// SettingText is free text the normalizer bounds.
	SettingText SettingKind = "text"
	// SettingList is a comma-separated list; with Options, each item is one of them.
	SettingList SettingKind = "list"
	// SettingChannel is a channel id, or blank for none.
	SettingChannel SettingKind = "channel"
)

// Defaults of the two identity rows every install seeds (migration 001); the hub's settings cache shows the
// same text while the row is missing.
const (
	defaultServerName = "OwnCord Server"
	defaultMotd       = "Welcome!"
)

// settingFacts is a writable row's schema: built by the helpers below, read only by SettingsSchema and its
// test.
type settingFacts struct {
	kind SettingKind
	// def is the value in force while no row is stored, in stored form; nil when something else supplies it.
	def      *string
	min, max int
	// allowsZero: 0 is accepted below min (it means off or no limit). allowsEmpty: blank is accepted.
	allowsZero, allowsEmpty bool
	options                 []string
}

func boolFacts(def string) settingFacts { return settingFacts{kind: SettingBool, def: &def} }
func textFacts(def string) settingFacts { return settingFacts{kind: SettingText, def: &def} }
func listFacts() settingFacts           { return settingFacts{kind: SettingList} }

// choicesFacts is a list whose every item is one of options; blank is none.
func choicesFacts(options []string) settingFacts {
	return settingFacts{kind: SettingList, def: new(""), options: options}
}

func channelFacts() settingFacts {
	def := ""
	return settingFacts{kind: SettingChannel, def: &def}
}

func enumFacts(def string, options ...string) settingFacts {
	return settingFacts{kind: SettingEnum, def: &def, options: options}
}

func intFacts(def string, lo, hi int) settingFacts {
	return settingFacts{kind: SettingInt, def: &def, min: lo, max: hi}
}

func (f settingFacts) orZero() settingFacts {
	f.allowsZero = true
	return f
}

func (f settingFacts) orEmpty() settingFacts {
	f.allowsEmpty = true
	return f
}

// Enum options the normalizers accept, as SettingsSchema lists them.
var (
	registrationModeOptions = []string{
		string(RegistrationClosed), string(RegistrationInvite), string(RegistrationApproval), string(RegistrationOpen),
	}
	backupScheduleOptions = []string{"off", "daily", "weekly"}
)

func afkTimeoutOptions() []string {
	out := make([]string, 0, len(afkTimeoutChoices))
	for _, secs := range afkTimeoutChoices {
		out = append(out, strconv.Itoa(secs))
	}
	return out
}

// SettingSchema is one writable setting as GET /admin/api/settings/schema reports it.
type SettingSchema struct {
	Key  string      `json:"key"`
	Kind SettingKind `json:"kind"`
	// Default is the value in force while no row is stored, in stored form; null when something else supplies
	// it (config.yaml's upload file-type lists).
	Default *string `json:"default"`
	// Min and Max bound an int setting.
	Min *int `json:"min,omitempty"`
	Max *int `json:"max,omitempty"`
	// AllowsZero: an int setting also takes 0 (off, or no limit) though Min is above it.
	AllowsZero bool `json:"allows_zero,omitempty"`
	// AllowsEmpty: an int setting also takes blank (automatic).
	AllowsEmpty bool     `json:"allows_empty,omitempty"`
	Options     []string `json:"options,omitempty"`
	// OwnerOnly: a PATCH touching it must come from the Owner.
	OwnerOnly bool `json:"owner_only"`
	// Client: every member's app is told its value (auth_ok and the server_settings frame).
	Client bool `json:"client"`
}

// SettingsSchema lists every setting the PATCH writes, in table order, with its kind, default and limits. The
// slice and everything in it are fresh copies.
func SettingsSchema() []SettingSchema {
	out := make([]SettingSchema, 0, len(settingDefs))
	for i := range settingDefs {
		d := &settingDefs[i]
		if d.refusal != "" {
			continue
		}
		f := d.facts
		s := SettingSchema{
			Key: d.key, Kind: f.kind, OwnerOnly: d.ownerOnly, Client: d.client != nil,
			Options: slices.Clone(f.options),
		}
		if f.def != nil {
			s.Default = new(*f.def)
		}
		if f.kind == SettingInt {
			s.Min, s.Max = new(f.min), new(f.max)
			s.AllowsZero, s.AllowsEmpty = f.allowsZero, f.allowsEmpty
		}
		out = append(out, s)
	}
	return out
}
