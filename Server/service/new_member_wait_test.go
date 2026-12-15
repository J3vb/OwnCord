package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// newWaitFixture is a full service bundle with a text channel 10, a fresh plain member 1 and the given
// registration mode.
func newWaitFixture(t *testing.T, mode RegistrationMode) (*Services, *db.DB) {
	t.Helper()
	database := newTestDB(t)
	mustDo(t, "SetSetting", database.SetSetting(context.Background(), registrationModeKey, string(mode)))
	seedMemberRole(t, database, permissions.SendMessages|permissions.ReadMessages|permissions.AddReactions)
	seedUser(t, database, &db.User{ID: 1, Username: "newbie", Status: "online"})
	seedUserRole(t, database, 1, permissions.MemberRoleID)
	seedChannel(t, database, &db.Channel{ID: 10, Name: "general", Type: "text"})
	svc := New(database, auth.NewRateLimiter())
	svc.Messages.RunBackgroundInlineForTest()
	return svc, database
}

func sendPlain(svc *Services, userID int64, content string) error {
	_, err := svc.Messages.SendMessage(context.Background(), SendMessageParams{
		ChannelID: 10, UserID: userID, Username: "u", RoleName: "member", Content: content,
	})
	return err
}

func ageAccount(t *testing.T, database *db.DB, userID int64, age time.Duration) {
	t.Helper()
	at := time.Now().Add(-age).UTC().Format("2006-01-02 15:04:05")
	if _, err := database.ExecContext(context.Background(), `UPDATE users SET created_at = ? WHERE id = ?`, at, userID); err != nil {
		t.Fatalf("age account: %v", err)
	}
}

func TestNewMemberWait_OpenModeDefaultsToFiveMinutes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, database := newWaitFixture(t, RegistrationOpen)
	ageAccount(t, database, 1, time.Minute)

	sub, err := svc.Permissions.Subject(ctx, 1, 10)
	mustDo(t, "Subject", err)
	if !sub.TimedOut || sub.NewMemberUntil.IsZero() {
		t.Fatalf("subject = %+v, want the new-member wait", sub)
	}
	if left := time.Until(sub.NewMemberUntil); left < 3*time.Minute || left > 4*time.Minute+time.Second {
		t.Fatalf("wait ends in %v, want about 4 minutes", left)
	}
	err = sendPlain(svc, 1, "hello")
	if !errors.Is(err, ErrNewMemberWait) || !errors.Is(err, ErrTimedOut) {
		t.Fatalf("send err = %v, want ErrNewMemberWait (also a timeout)", err)
	}

	ageAccount(t, database, 1, 6*time.Minute)
	svc.Permissions.InvalidateAll()
	mustDo(t, "send after the wait", sendPlain(svc, 1, "hello"))
}

func TestNewMemberWait_AutomaticIsOffOutsideOpenMode(t *testing.T) {
	t.Parallel()
	for _, mode := range []RegistrationMode{RegistrationInvite, RegistrationApproval, RegistrationClosed} {
		svc, _ := newWaitFixture(t, mode)
		if err := sendPlain(svc, 1, "hello"); err != nil {
			t.Fatalf("%s: send err = %v, want none with the automatic wait off", mode, err)
		}
	}
}

// A save of the wait (or of the registration mode) applies at once, not after the cache runs out.
func TestNewMemberWait_SaveAppliesAtOnce(t *testing.T) {
	t.Parallel()
	svc, _ := newWaitFixture(t, RegistrationInvite)
	mustDo(t, "send before", sendPlain(svc, 1, "hello"))

	_, err := svc.Settings.Patch(context.Background(), 99, map[string]string{NewMemberWaitKey: "30"})
	mustDo(t, "Patch", err)
	if err := sendPlain(svc, 1, "again"); !errors.Is(err, ErrNewMemberWait) {
		t.Fatalf("send after setting 30 min: err = %v, want ErrNewMemberWait", err)
	}
	_, err = svc.Settings.Patch(context.Background(), 99, map[string]string{NewMemberWaitKey: "0"})
	mustDo(t, "Patch", err)
	mustDo(t, "send after turning it off", sendPlain(svc, 1, "third"))
}

func TestNewMemberWait_ExtraRoleAndStaffSkip(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, database := newWaitFixture(t, RegistrationOpen)
	seedRole(t, database, &db.Role{ID: 20, Name: "trusted", Permissions: permissions.SendMessages | permissions.ReadMessages, Position: 5})
	seedUser(t, database, &db.User{ID: 2, Username: "trusted", Status: "online"})
	seedUserRole(t, database, 2, permissions.MemberRoleID)
	seedUserRole(t, database, 2, 20)
	seedUser(t, database, &db.User{ID: 3, Username: "admin", Status: "online"})
	seedUserRole(t, database, 3, permissions.AdminRoleID)
	for _, uid := range []int64{2, 3} {
		sub, err := svc.Permissions.Subject(ctx, uid, 10)
		mustDo(t, "Subject", err)
		if sub.TimedOut {
			t.Fatalf("user %d is held by the wait", uid)
		}
	}
}

func TestNewMemberWait_SettingValidation(t *testing.T) {
	t.Parallel()
	settings := NewSettingsService(newTestDB(t))
	for _, bad := range []string{"-1", "1441", "five"} {
		if _, err := settings.Patch(context.Background(), 1, map[string]string{NewMemberWaitKey: bad}); !errors.Is(err, ErrBadRequest) {
			t.Errorf("Patch %q err = %v, want ErrBadRequest", bad, err)
		}
	}
	got, err := settings.Patch(context.Background(), 1, map[string]string{NewMemberWaitKey: "  "})
	mustDo(t, "Patch blank", err)
	if got[NewMemberWaitKey] != "" {
		t.Fatalf("blank stored as %q", got[NewMemberWaitKey])
	}
}

func TestEffectiveNewMemberWait(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		stored string
		mode   RegistrationMode
		want   time.Duration
	}{
		{"", RegistrationOpen, 5 * time.Minute},
		{"", RegistrationInvite, 0},
		{"0", RegistrationOpen, 0},
		{"15", RegistrationInvite, 15 * time.Minute},
		{"garbage", RegistrationInvite, NewMemberWaitMaxMinutes * time.Minute},
	} {
		if got := effectiveNewMemberWait(tc.stored, tc.mode); got != tc.want {
			t.Errorf("effectiveNewMemberWait(%q, %s) = %v, want %v", tc.stored, tc.mode, got, tc.want)
		}
	}
}
