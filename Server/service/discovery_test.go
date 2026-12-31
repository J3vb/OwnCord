package service

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

func patchDiscovery(t *testing.T, svc *SettingsService, updates map[string]string) map[string]string {
	t.Helper()
	all, err := svc.Patch(t.Context(), 1, updates)
	mustDo(t, "Patch", err)
	return all
}

func discoveryOf(t *testing.T, svc *SettingsService) DiscoveryListing {
	t.Helper()
	listing, err := svc.Discovery(t.Context())
	mustDo(t, "Discovery", err)
	return listing
}

func TestDiscovery_OffUntilSwitchedOn(t *testing.T) {
	t.Parallel()
	svc := NewSettingsService(newTestDB(t))
	if got := discoveryOf(t, svc); got.Enabled {
		t.Fatalf("a new server is listed: %+v", got)
	}
	all := patchDiscovery(t, svc, map[string]string{DiscoveryDescriptionKey: "A place to play"})
	if all[DiscoveryApplyTokenKey] != "" {
		t.Error("a save that leaves Discovery off made an apply code")
	}
	if got := discoveryOf(t, svc); got.Enabled || got.Description != "" {
		t.Errorf("off, yet the listing holds %+v", got)
	}
}

func TestDiscovery_ListingHoldsWhatTheOwnerSaved(t *testing.T) {
	t.Parallel()
	svc := NewSettingsService(newTestDB(t))
	all := patchDiscovery(t, svc, map[string]string{
		DiscoveryEnabledKey: "1", DiscoveryDescriptionKey: " A  place to play ", DiscoveryTagsKey: "music,gaming",
		DiscoveryLanguagesKey: "nl,en", DiscoveryRegionKey: "eu", registrationModeKey: "approval",
	})
	token := all[DiscoveryApplyTokenKey]
	if len(token) != 64 {
		t.Fatalf("apply code = %q, want 64 hex characters", token)
	}
	got := discoveryOf(t, svc)
	if !got.Enabled || got.Description != "A place to play" || !slices.Equal(got.Tags, []string{"gaming", "music"}) ||
		!slices.Equal(got.Languages, []string{"nl", "en"}) || got.Region != "EU" || !got.AcceptsNewMembers {
		t.Errorf("listing = %+v", got)
	}
	if got.ApplyTokenHash != auth.HashToken(token) {
		t.Errorf("hash = %q, want the hash of the owner's code", got.ApplyTokenHash)
	}
}

// The code changes on every switch from off to on and at no other time, so an application that is still being
// checked keeps matching while the owner edits the text.
func TestDiscovery_ApplyTokenLifetime(t *testing.T) {
	t.Parallel()
	svc := NewSettingsService(newTestDB(t))
	first := patchDiscovery(t, svc, map[string]string{DiscoveryEnabledKey: "true"})[DiscoveryApplyTokenKey]
	for _, updates := range []map[string]string{
		{DiscoveryEnabledKey: "true"}, {DiscoveryDescriptionKey: "New text"}, {"motd": "Hello"},
	} {
		if got := patchDiscovery(t, svc, updates)[DiscoveryApplyTokenKey]; got != first {
			t.Errorf("save of %v changed the code", updates)
		}
	}
	if got := patchDiscovery(t, svc, map[string]string{DiscoveryEnabledKey: "false"})[DiscoveryApplyTokenKey]; got != "" {
		t.Error("the code outlives switching Discovery off")
	}
	if got := patchDiscovery(t, svc, map[string]string{DiscoveryEnabledKey: "true"})[DiscoveryApplyTokenKey]; got == "" || got == first {
		t.Errorf("code after off and on = %q, want a new one", got)
	}
}

func TestDiscovery_ApplyTokenIsNotWritable(t *testing.T) {
	t.Parallel()
	svc := NewSettingsService(newTestDB(t))
	_, err := svc.Patch(t.Context(), 1, map[string]string{DiscoveryEnabledKey: "true", DiscoveryApplyTokenKey: "mine"})
	if err == nil {
		t.Fatal("a chosen apply code was accepted")
	}
	if discoveryOf(t, svc).Enabled {
		t.Error("the refused save switched Discovery on")
	}
}

// Saves that switch Discovery on together must end with one code, the one every reply and the public hash hold:
// an owner who applies with a code another save replaced would be refused.
func TestDiscovery_ConcurrentSwitchOnMakesOneToken(t *testing.T) {
	t.Parallel()
	svc := NewSettingsService(newTestDB(t))
	tokens := make([]string, 8)
	errs := make([]error, len(tokens))
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range tokens {
		wg.Go(func() {
			<-start
			all, err := svc.Patch(t.Context(), 1, map[string]string{DiscoveryEnabledKey: "true"})
			tokens[i], errs[i] = all[DiscoveryApplyTokenKey], err
		})
	}
	close(start)
	wg.Wait()
	mustDo(t, "Patch", errors.Join(errs...))
	for _, token := range tokens {
		if token == "" || token != tokens[0] {
			t.Fatalf("replies hold different codes: %q", tokens)
		}
	}
	if got := discoveryOf(t, svc).ApplyTokenHash; got != auth.HashToken(tokens[0]) {
		t.Errorf("public hash %q is not of the code the panel shows", got)
	}
}

func TestDiscovery_AcceptsNewMembers(t *testing.T) {
	t.Parallel()
	for mode, want := range map[string]bool{"open": true, "approval": true, "invite": false, "closed": false} {
		t.Run(mode, func(t *testing.T) {
			t.Parallel()
			database := newTestDB(t)
			svc := NewSettingsService(database)
			patchDiscovery(t, svc, map[string]string{DiscoveryEnabledKey: "true", registrationModeKey: mode})
			if got := discoveryOf(t, svc).AcceptsNewMembers; got != want {
				t.Errorf("accepts = %v, want %v", got, want)
			}
			mustDo(t, "lockdown", database.SetSetting(t.Context(), db.LockdownUntilKey, db.LockdownIndefinite))
			if got := discoveryOf(t, svc).AcceptsNewMembers; got {
				t.Error("accepts during a lockdown")
			}
		})
	}
}

type failingSettingsStore struct {
	*db.DB
	err error
}

func (s *failingSettingsStore) GetAllSettings(context.Context) (map[string]string, error) {
	return nil, s.err
}

func TestDiscovery_ReadErrorIsNotOff(t *testing.T) {
	t.Parallel()
	database := newTestDB(t)
	broken := errors.New("disk trouble")
	svc := NewSettingsService(&failingSettingsStore{DB: database, err: broken})
	if _, err := svc.Discovery(t.Context()); !errors.Is(err, broken) {
		t.Errorf("Discovery error = %v, want the read error", err)
	}
	if _, err := svc.Patch(t.Context(), 1, map[string]string{DiscoveryEnabledKey: "true"}); !errors.Is(err, broken) {
		t.Errorf("Patch error = %v, want the read error", err)
	}
	if _, err := database.GetSetting(t.Context(), DiscoveryEnabledKey); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("switch was stored without a code (GetSetting error %v)", err)
	}
	mustDo(t, "SetSetting", database.SetSetting(t.Context(), DiscoveryEnabledKey, "perhaps"))
	if _, err := NewSettingsService(database).Discovery(t.Context()); err == nil {
		t.Error("an unreadable switch reads as off")
	}
}

func TestDiscovery_Limits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, key, value, want string
		refused                bool
	}{
		{"longest description", DiscoveryDescriptionKey, strings.Repeat("é", 300), strings.Repeat("é", 300), false},
		{"description too long", DiscoveryDescriptionKey, strings.Repeat("a", 301), "", true},
		{"control character", DiscoveryDescriptionKey, "a\u0007b", "", true},
		{"stacked marks", DiscoveryDescriptionKey, "a" + strings.Repeat("\u0301", 12), "", true},
		{"five tags", DiscoveryTagsKey, "art,anime,books,music,sports", "music,art,anime,books,sports", false},
		{"six tags", DiscoveryTagsKey, "art,anime,books,music,sports,science", "", true},
		{"a repeated tag counts once", DiscoveryTagsKey, "art,ART, art", "art", false},
		{"unknown tag", DiscoveryTagsKey, "art,nsfw", "", true},
		{"three languages keep their order", DiscoveryLanguagesKey, "nl,en,de", "nl,en,de", false},
		{"four languages", DiscoveryLanguagesKey, "nl,en,de,fr", "", true},
		{"unknown language", DiscoveryLanguagesKey, "xx", "", true},
		{"no region", DiscoveryRegionKey, "", "", false},
		{"unknown region", DiscoveryRegionKey, "XX", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			d, err := writableSetting(tc.key)
			mustDo(t, "writableSetting", err)
			got, err := d.normalize(tc.key, tc.value)
			if (err != nil) != tc.refused || got != tc.want {
				t.Errorf("normalize(%q) = %q, %v; want %q, refused %v", tc.value, got, err, tc.want, tc.refused)
			}
		})
	}
}
