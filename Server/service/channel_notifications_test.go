package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

func TestNormalizeDefaultNotificationLevel(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ in, want string }{
		{"", ""}, {"  ", ""}, {"all", "all"}, {" Mentions ", "mentions"}, {"ALL", "all"},
	} {
		got, err := NormalizeDefaultNotificationLevel("level", tc.in)
		if err != nil || got != tc.want {
			t.Errorf("Normalize(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
	}
	for _, bad := range []string{"nothing", "none", "everything", "1", "all,mentions"} {
		_, err := NormalizeDefaultNotificationLevel("level", bad)
		if !errors.Is(err, ErrBadRequest) {
			t.Errorf("Normalize(%q) err = %v, want ErrBadRequest", bad, err)
		}
	}
}

func TestDefaultNotificationLevel_ReadsOnlyValidStoredValues(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ stored, want string }{
		{"", ""}, {"all", "all"}, {"mentions", "mentions"}, {" all ", "all"}, {"nothing", ""}, {"junk", ""},
	} {
		if got := DefaultNotificationLevel(tc.stored); got != tc.want {
			t.Errorf("DefaultNotificationLevel(%q) = %q, want %q", tc.stored, got, tc.want)
		}
	}
	if got, err := DefaultNotificationLevelFromRead("", db.ErrNotFound); err != nil || got != "" {
		t.Errorf("a missing row = %q, %v; want no default and no error", got, err)
	}
	if _, err := DefaultNotificationLevelFromRead("", errors.New("disk")); err == nil {
		t.Error("a failed read reported no error")
	}
}

func TestSettings_PatchDefaultNotificationLevel(t *testing.T) {
	t.Parallel()
	svc, database := newSettingsService(t)
	ctx := context.Background()
	for _, tc := range []struct{ in, stored string }{
		{"mentions", "mentions"}, {" ALL ", "all"}, {"", ""},
	} {
		if _, err := svc.Patch(ctx, 0, map[string]string{DefaultNotificationLevelKey: tc.in}); err != nil {
			t.Fatalf("Patch %q: %v", tc.in, err)
		}
		if got, err := database.GetSetting(ctx, DefaultNotificationLevelKey); err != nil || got != tc.stored {
			t.Errorf("stored after %q = %q, %v; want %q", tc.in, got, err, tc.stored)
		}
	}
	if _, err := svc.Patch(ctx, 0, map[string]string{DefaultNotificationLevelKey: "all"}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"nothing", "loud", "true"} {
		_, err := svc.Patch(ctx, 0, map[string]string{DefaultNotificationLevelKey: bad})
		if !errors.Is(err, ErrBadRequest) {
			t.Errorf("Patch %q err = %v, want ErrBadRequest", bad, err)
		}
	}
	if got, _ := database.GetSetting(ctx, DefaultNotificationLevelKey); got != "all" {
		t.Errorf("a refused value changed the row to %q", got)
	}
}

func TestChannelAdmin_DefaultNotificationLevel_CreateUpdateAudit(t *testing.T) {
	t.Parallel()
	svc, database := newChannelAdminService(t)
	ctx := context.Background()

	created, _, err := svc.AdminCreateChannel(ctx, 1, AdminChannelCreate{Name: "news", DefaultNotificationLevel: " Mentions "}, nil)
	mustDo(t, "create with a default", err)
	if created.DefaultNotificationLevel != "mentions" {
		t.Fatalf("created default = %q, want mentions", created.DefaultNotificationLevel)
	}
	plain, _, err := svc.AdminCreateChannel(ctx, 1, AdminChannelCreate{Name: "plain"}, nil)
	mustDo(t, "create without a default", err)
	if plain.DefaultNotificationLevel != "" {
		t.Fatalf("a channel created with none has default %q", plain.DefaultNotificationLevel)
	}
	if _, _, err := svc.AdminCreateChannel(ctx, 1, AdminChannelCreate{Name: "bad", DefaultNotificationLevel: "nothing"}, nil); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("create with nothing: err = %v, want ErrBadRequest", err)
	}

	update := func(ch *db.Channel, level string) (*db.Channel, error) {
		got, _, err := svc.AdminUpdateChannel(ctx, 1, ch, AdminChannelUpdate{
			Name: ch.Name, Topic: ch.Topic, CategoryID: ch.CategoryID, KeepCategory: true,
			Position: ch.Position, DefaultNotificationLevel: level,
		}, nil)
		return got, err
	}
	set, err := update(plain, "all")
	mustDo(t, "set", err)
	if set.DefaultNotificationLevel != "all" {
		t.Fatalf("updated default = %q, want all", set.DefaultNotificationLevel)
	}
	if _, err := update(set, "loud"); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("update with loud: err = %v, want ErrBadRequest", err)
	}
	if again, _ := database.GetChannel(ctx, set.ID); again.DefaultNotificationLevel != "all" {
		t.Fatalf("a refused update changed the default to %q", again.DefaultNotificationLevel)
	}
	cleared, err := update(set, "")
	mustDo(t, "clear", err)
	if cleared.DefaultNotificationLevel != "" {
		t.Fatalf("cleared default = %q, want none", cleared.DefaultNotificationLevel)
	}

	entries, err := database.SearchAuditLog(ctx, "channel_update", "", false, 20, 0)
	mustDo(t, "SearchAuditLog", err)
	details := make([]string, 0, len(entries))
	for _, e := range entries {
		details = append(details, e.Detail)
	}
	joined := strings.Join(details, "\n")
	if !strings.Contains(joined, "notification default all") || !strings.Contains(joined, "notification default cleared") {
		t.Errorf("audit details do not name the default change:\n%s", joined)
	}
}

// An edit that leaves the default as its snapshot had it keeps what a concurrent edit stored.
func TestChannelAdmin_DefaultNotificationLevel_SurvivesAnUnrelatedConcurrentEdit(t *testing.T) {
	t.Parallel()
	svc, database := newChannelAdminService(t)
	ctx := context.Background()
	ch, _, err := svc.AdminCreateChannel(ctx, 1, AdminChannelCreate{Name: "race"}, nil)
	mustDo(t, "create", err)
	snapshot := *ch

	// Another admin sets the default after this edit read its snapshot.
	if _, _, err := svc.AdminUpdateChannel(ctx, 2, ch, AdminChannelUpdate{
		Name: ch.Name, KeepCategory: true, DefaultNotificationLevel: "mentions",
	}, nil); err != nil {
		t.Fatal(err)
	}
	// This edit renames only: its request carries the snapshot's (empty) default.
	if _, _, err := svc.AdminUpdateChannel(ctx, 1, &snapshot, AdminChannelUpdate{
		Name: "race-renamed", KeepCategory: true,
	}, nil); err != nil {
		t.Fatal(err)
	}
	got, _ := database.GetChannel(ctx, ch.ID)
	if got.Name != "race-renamed" || got.DefaultNotificationLevel != "mentions" {
		t.Fatalf("channel = %q / %q, want the rename and the concurrent default kept", got.Name, got.DefaultNotificationLevel)
	}
}

func TestWrittenNotificationLevel_PrefersTheStoredRow(t *testing.T) {
	t.Parallel()
	if got := writtenNotificationLevel(nil, "mentions"); got != "mentions" {
		t.Errorf("unreadable row = %q, want the requested level", got)
	}
	stored := &db.Channel{}
	stored.DefaultNotificationLevel = "all"
	if got := writtenNotificationLevel(stored, "mentions"); got != "all" {
		t.Errorf("stored row = %q, want the level the row holds", got)
	}
}

func TestNotificationAuditSuffix(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ before, after, want string }{
		{"all", "all", ""}, {"", "", ""},
		{"all", "", ", notification default cleared"},
		{"", "mentions", ", notification default mentions"},
	} {
		if got := notificationAuditSuffix(tc.before, tc.after); got != tc.want {
			t.Errorf("suffix(%q,%q) = %q, want %q", tc.before, tc.after, got, tc.want)
		}
	}
}
