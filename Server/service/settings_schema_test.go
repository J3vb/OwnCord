package service

import (
	"slices"
	"strconv"
	"testing"
)

// defaultNotWritable lists the rows whose default a PATCH may not store, with the reason; every other row's
// default must normalize to itself.
var defaultNotWritable = map[string]string{
	BackupScopeKey: "unset is the migration's own until the owner chooses",
}

// TestSettingsSchema_CoversEveryWritableRow: the schema lists the writable rows in table order, each with a
// kind, and never a refused one.
func TestSettingsSchema_CoversEveryWritableRow(t *testing.T) {
	t.Parallel()
	var want []string
	for _, d := range settingDefs {
		if d.refusal == "" {
			want = append(want, d.key)
		}
	}
	schema := SettingsSchema()
	got := make([]string, 0, len(schema))
	for _, s := range schema {
		got = append(got, s.Key)
		if s.Kind == "" {
			t.Errorf("%s: no kind", s.Key)
		}
		if s.OwnerOnly != IsOwnerOnlySettingKey(s.Key) {
			t.Errorf("%s: owner_only %v disagrees with the row", s.Key, s.OwnerOnly)
		}
		if _, isClient, _ := ClientSettingValue(s.Key, "", nil); isClient != s.Client {
			t.Errorf("%s: client %v disagrees with the row", s.Key, s.Client)
		}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("schema keys %v, want %v", got, want)
	}
}

// TestSettingsSchema_FactsMatchNormalizers ties every declared fact to the row's normalizer: an int row's
// bounds are accepted and the values just past them refused (0 and blank only as declared), every enum
// option is accepted and a bogus one refused, a switch takes true and false, and the default is its own
// stored form.
func TestSettingsSchema_FactsMatchNormalizers(t *testing.T) {
	t.Parallel()
	for _, d := range settingDefs {
		if d.refusal != "" {
			continue
		}
		t.Run(d.key, func(t *testing.T) {
			t.Parallel()
			f := d.facts
			if d.normalize == nil {
				if f.kind != SettingChannel {
					t.Fatalf("kind %q with no normalizer; only a channel row is checked elsewhere", f.kind)
				}
				return
			}
			accepts := func(v string) (string, bool) {
				out, err := d.normalize(d.key, v)
				return out, err == nil
			}
			checkDefault(t, d.key, f, accepts)
			switch f.kind {
			case SettingInt:
				checkIntFacts(t, f, accepts)
			case SettingEnum:
				checkEnumFacts(t, f, accepts)
			case SettingBool:
				for _, v := range []string{"true", "false"} {
					if _, ok := accepts(v); !ok {
						t.Errorf("switch refuses %q", v)
					}
				}
				if _, ok := accepts("maybe"); ok {
					t.Error("switch accepts a bogus value")
				}
			case SettingList:
				checkListFacts(t, f, accepts)
			case SettingText:
				if f.min != 0 || f.max != 0 || len(f.options) > 0 || f.allowsZero || f.allowsEmpty {
					t.Errorf("kind %q declares int or enum facts", f.kind)
				}
			default:
				t.Errorf("kind %q is not checked here", f.kind)
			}
		})
	}
}

func checkListFacts(t *testing.T, f settingFacts, accepts func(string) (string, bool)) {
	t.Helper()
	if f.min != 0 || f.max != 0 || f.allowsZero || f.allowsEmpty {
		t.Error("a list declares int facts")
	}
	if len(f.options) == 0 {
		return
	}
	for _, o := range f.options {
		if out, ok := accepts(o); !ok || out != o {
			t.Errorf("option %q normalizes to %q (accepted %v)", o, out, ok)
		}
	}
	if _, ok := accepts(f.options[0] + ",bogus-option"); ok {
		t.Error("a bogus option accepted")
	}
}

func checkDefault(t *testing.T, key string, f settingFacts, accepts func(string) (string, bool)) {
	t.Helper()
	if f.def == nil {
		if f.kind != SettingList {
			t.Error("no default; only a list row (config.yaml's) may leave it out")
		}
		return
	}
	if _, exempt := defaultNotWritable[key]; exempt {
		if _, ok := accepts(*f.def); ok {
			t.Errorf("default %q is writable; drop it from defaultNotWritable", *f.def)
		}
		return
	}
	if out, ok := accepts(*f.def); !ok || out != *f.def {
		t.Errorf("default %q normalizes to %q (accepted %v), want itself", *f.def, out, ok)
	}
}

func checkIntFacts(t *testing.T, f settingFacts, accepts func(string) (string, bool)) {
	t.Helper()
	if f.min < 0 || f.max <= f.min {
		t.Fatalf("bounds %d..%d", f.min, f.max)
	}
	if f.allowsZero && f.min < 2 {
		t.Errorf("allowsZero with min %d: 0 is already in range, declare min 0 instead", f.min)
	}
	for _, n := range []int{f.min, f.max, (f.min + f.max) / 2} {
		if out, ok := accepts(strconv.Itoa(n)); !ok || out != strconv.Itoa(n) {
			t.Errorf("%d in range: got %q, accepted %v", n, out, ok)
		}
	}
	if _, ok := accepts(strconv.Itoa(f.max + 1)); ok {
		t.Errorf("max+1 (%d) accepted", f.max+1)
	}
	if below := f.min - 1; below >= 0 {
		if _, ok := accepts(strconv.Itoa(below)); ok != (below == 0 && f.allowsZero) {
			t.Errorf("min-1 (%d) accepted=%v, allowsZero=%v", below, ok, f.allowsZero)
		}
	}
	if _, ok := accepts("-1"); ok {
		t.Error("-1 accepted")
	}
	if out, ok := accepts("0"); ok != (f.min == 0 || f.allowsZero) || (ok && out != "0") {
		t.Errorf("0: got %q, accepted %v", out, ok)
	}
	if out, ok := accepts(""); ok != f.allowsEmpty || (ok && out != "") {
		t.Errorf("blank: got %q, accepted %v, allowsEmpty %v", out, ok, f.allowsEmpty)
	}
	if _, ok := accepts("ten"); ok {
		t.Error("a word accepted")
	}
}

func checkEnumFacts(t *testing.T, f settingFacts, accepts func(string) (string, bool)) {
	t.Helper()
	if len(f.options) == 0 {
		t.Fatal("enum with no options")
	}
	for _, o := range f.options {
		if out, ok := accepts(o); !ok || out != o {
			t.Errorf("option %q normalizes to %q (accepted %v)", o, out, ok)
		}
	}
	if _, ok := accepts("bogus-option"); ok {
		t.Error("a bogus option accepted")
	}
	// Blank is accepted exactly when it is one of the options.
	if _, ok := accepts(""); ok != slices.Contains(f.options, "") {
		t.Errorf("blank accepted=%v, options %q", ok, f.options)
	}
}

// TestSettingsSchema_ReturnsCopies: a caller changing what it got changes nothing for the next caller.
func TestSettingsSchema_ReturnsCopies(t *testing.T) {
	t.Parallel()
	first := SettingsSchema()
	for i := range first {
		if first[i].Default != nil {
			*first[i].Default = "changed"
		}
		if first[i].Min != nil {
			*first[i].Min = -5
		}
		if len(first[i].Options) > 0 {
			first[i].Options[0] = "changed"
		}
	}
	for _, s := range SettingsSchema() {
		if s.Default != nil && *s.Default == "changed" || s.Min != nil && *s.Min == -5 ||
			len(s.Options) > 0 && s.Options[0] == "changed" {
			t.Fatalf("%s: a change to an earlier result leaked: %+v", s.Key, s)
		}
	}
}

// TestSettingsSchema_PinnedFacts pins the numbers the admin panel used to carry itself, so a change to one
// is a deliberate edit here too.
func TestSettingsSchema_PinnedFacts(t *testing.T) {
	t.Parallel()
	byKey := map[string]SettingSchema{}
	for _, s := range SettingsSchema() {
		byKey[s.Key] = s
	}
	type want struct {
		def      string
		min, max int
		zero     bool
		empty    bool
	}
	for key, w := range map[string]want{
		JoinAlarmCountKey:    {def: "10", min: 2, max: 1000, zero: true},
		JoinAlarmMinutesKey:  {def: "5", min: 1, max: 60},
		NewMemberWaitKey:     {def: "", min: 0, max: 1440, empty: true},
		MentionSpamLimitKey:  {def: "30", min: 0, max: 1000},
		VoiceRoomMaxUsersKey: {def: "200", min: 2, max: 1000, zero: true},
		VoiceMaxVideoKbpsKey: {def: "0", min: 300, max: 50000, zero: true},
		ServerUploadMbpsKey:  {def: "0", min: 0, max: 100000},
	} {
		s := byKey[key]
		if s.Default == nil || *s.Default != w.def || s.Min == nil || *s.Min != w.min || s.Max == nil || *s.Max != w.max ||
			s.AllowsZero != w.zero || s.AllowsEmpty != w.empty {
			t.Errorf("%s: %+v, want %+v", key, s, w)
		}
	}
	if afk := byKey[AFKTimeoutKey]; afk.Default == nil || *afk.Default != "300" ||
		!slices.Equal(afk.Options, []string{"60", "300", "900", "1800", "3600"}) {
		t.Errorf("afk_timeout_seconds: %+v", afk)
	}
}

// Each declared default is what the server applies while no row is stored: the reader gives the same value
// for a missing (blank) row and for the default, so the panel never shows the opposite of what is in force.
func TestSettingsSchema_DefaultsMatchReaders(t *testing.T) {
	t.Parallel()
	byKey := map[string]SettingSchema{}
	for _, s := range SettingsSchema() {
		byKey[s.Key] = s
	}
	readers := map[string]func(string) string{
		VoiceOwnerMovableKey:   func(v string) string { return strconv.FormatBool(VoiceOwnerMovable(v)) },
		GameActivityEnabledKey: func(v string) string { return strconv.FormatBool(GameActivityEnabled(v)) },
		VoiceTextChatEnabledKey: func(v string) string {
			on, _ := VoiceTextChatEnabledFromRead(v, nil)
			return strconv.FormatBool(on)
		},
		VoiceVideoFECEnabledKey: func(v string) string {
			on, _ := VoiceVideoFECEnabledFromRead(v, nil)
			return strconv.FormatBool(on)
		},
		AFKTimeoutKey:               func(v string) string { return strconv.Itoa(AFKTimeoutSeconds(v)) },
		VoiceMaxVideoKbpsKey:        func(v string) string { return strconv.Itoa(VoiceMaxVideoBitrate(v)) },
		DefaultNotificationLevelKey: DefaultNotificationLevel,
	}
	for key, read := range readers {
		s := byKey[key]
		if s.Default == nil {
			t.Errorf("%s declares no default", key)
			continue
		}
		if got, want := read(*s.Default), read(""); got != want {
			t.Errorf("%s: the declared default %q reads as %s, a missing row as %s", key, *s.Default, got, want)
		}
	}
}
