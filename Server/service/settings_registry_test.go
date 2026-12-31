package service

import (
	"errors"
	"maps"
	"slices"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

// settingSamples holds one value each writable row accepts, so a new row must say what a valid value looks
// like and every normalizer is run.
var settingSamples = map[string]string{
	"server_name":               " Home ",
	"motd":                      "Hello",
	AppealContactKey:            "mail the owner",
	"require_2fa":               "true",
	registrationModeKey:         "Invite",
	"backup_schedule":           "Daily",
	"backup_retention":          "30",
	BackupScopeKey:              "Database",
	BackupDiskAckKey:            "/mnt/backup",
	db.RetentionDaysKey:         "0",
	UploadBlockedExtensionsKey:  ".exe, .bat",
	UploadAllowedExtensionsKey:  "",
	AFKTimeoutKey:               "900",
	VoiceOwnerMovableKey:        "0",
	GameActivityEnabledKey:      "TRUE",
	WelcomeChannelKey:           "",
	VoiceMaxVideoKbpsKey:        "2500",
	VoiceRoomMaxUsersKey:        "50",
	ServerUploadMbpsKey:         "100",
	DefaultNotificationLevelKey: "Mentions",
	JoinAlarmCountKey:           "10",
	JoinAlarmMinutesKey:         "5",
	JoinAlarmAutoLockdownKey:    "false",
	NewMemberWaitKey:            "",
	MentionSpamLimitKey:         "30",
	VoiceTextChatEnabledKey:     "1",
	VoiceVideoFECEnabledKey:     "false",
	DiscoveryEnabledKey:         "1",
	DiscoveryDescriptionKey:     " A  place to play ",
	DiscoveryTagsKey:            "music, Gaming",
	DiscoveryLanguagesKey:       "nl,EN",
	DiscoveryRegionKey:          "eu",
}

// TestSettingDefs_SamplesCoverEveryWritableRow: a sample per writable row and none for a key the PATCH
// refuses; each sample normalizes, and normalizing the stored form again changes nothing (the stored form is
// itself a valid PATCH value, so a read-modify-write round trip is stable).
func TestSettingDefs_SamplesCoverEveryWritableRow(t *testing.T) {
	t.Parallel()
	var writable []string
	for _, d := range settingDefs {
		if d.refusal == "" {
			writable = append(writable, d.key)
		}
	}
	slices.Sort(writable)
	if got := slices.Sorted(maps.Keys(settingSamples)); !slices.Equal(got, writable) {
		t.Fatalf("samples cover %v, writable rows are %v", got, writable)
	}
	for key, sample := range settingSamples {
		d, err := writableSetting(key)
		if err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		if d.normalize == nil {
			continue
		}
		stored, err := d.normalize(key, sample)
		if err != nil {
			t.Errorf("%s: sample %q refused: %v", key, sample, err)
			continue
		}
		again, err := d.normalize(key, stored)
		if err != nil || again != stored {
			t.Errorf("%s: stored form %q normalizes to %q, %v", key, stored, again, err)
		}
	}
}

// TestSettingDefs_OwnerOnlyKeys pins the keys a PATCH must take from the Owner.
func TestSettingDefs_OwnerOnlyKeys(t *testing.T) {
	t.Parallel()
	var got []string
	for _, d := range settingDefs {
		if IsOwnerOnlySettingKey(d.key) {
			got = append(got, d.key)
		}
	}
	slices.Sort(got)
	want := []string{
		BackupDiskAckKey, BackupScopeKey, "backup_retention", "backup_schedule",
		UploadAllowedExtensionsKey, UploadBlockedExtensionsKey, VoiceOwnerMovableKey,
		DiscoveryEnabledKey, DiscoveryDescriptionKey, DiscoveryTagsKey, DiscoveryLanguagesKey, DiscoveryRegionKey,
	}
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("owner-only keys = %v, want %v", got, want)
	}
	if IsOwnerOnlySettingKey("no_such_key") {
		t.Error("an unknown key is owner-only")
	}
}

// TestNormalizeSettingUpdates_RefusalBeforeValue: a request with a bad value and an unknown key reports the
// unknown key, and nothing is returned.
func TestNormalizeSettingUpdates_RefusalBeforeValue(t *testing.T) {
	t.Parallel()
	out, err := normalizeSettingUpdates(map[string]string{"motd": string(make([]byte, MaxMotdLen+1)), "nope": "x"})
	if out != nil || !errors.Is(err, ErrBadRequest) || err.Error() != `unknown setting key: "nope"` {
		t.Errorf("out = %v, err = %v", out, err)
	}
}

// TestSettingsService_SaveHooks: a hook runs once per save that writes any of its keys, in the order added,
// and not for a save that writes none of them.
func TestSettingsService_SaveHooks(t *testing.T) {
	t.Parallel()
	s := NewSettingsService(nil)
	var ran []string
	s.onSaved(func() { ran = append(ran, "a") }, "k1", "k2")
	s.onSaved(func() { ran = append(ran, "b") }, "k2")
	s.afterSave(map[string]string{"k1": "", "k2": ""})
	s.afterSave(map[string]string{"k3": ""})
	if !slices.Equal(ran, []string{"a", "b"}) {
		t.Errorf("ran = %v, want [a b]", ran)
	}
}

// orderNotifier records, at RoleChanged, whether the wait cache was already dropped.
type orderNotifier struct {
	PermissionChangeNotifier
	dropped *bool
	sawDrop []bool
}

func (n *orderNotifier) RoleChanged(RoleFanout) { n.sawDrop = append(n.sawDrop, *n.dropped) }

// TestSettingsService_NewMemberWaitFanoutAfterHooks: a save of the new-member wait (or the registration mode)
// re-sends affordances once, after the wait's cache is dropped; any other save sends none.
func TestSettingsService_NewMemberWaitFanoutAfterHooks(t *testing.T) {
	t.Parallel()
	s := NewSettingsService(nil)
	dropped := false
	n := &orderNotifier{dropped: &dropped}
	s.SetPermissionNotifier(n)
	s.onSaved(func() { dropped = true }, newMemberWaitKeys...)
	s.afterSave(map[string]string{NewMemberWaitKey: "5", registrationModeKey: "open"})
	s.afterSave(map[string]string{"motd": "hi"})
	if !slices.Equal(n.sawDrop, []bool{true}) {
		t.Errorf("RoleChanged calls saw drop = %v, want [true]", n.sawDrop)
	}
}
