package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

func newLockdownFixture(t *testing.T) (*db.DB, *LockdownService, *JoinAlarm) {
	t.Helper()
	database := newTestDB(t)
	lockdown := NewLockdownService(database)
	alarm := NewJoinAlarm(database, lockdown)
	lockdown.OnManualOff(alarm.Reset)
	return database, lockdown, alarm
}

func TestLockdown_SetReadsBackAndEndsByItself(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	_, lockdown, _ := newLockdownFixture(t)
	start := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	now := start
	lockdown.now = func() time.Time { return now }

	state, err := lockdown.Set(ctx, 1, 30, "  raid   in progress ")
	mustDo(t, "Set", err)
	if !state.Active || state.Until != "2026-12-11T10:30:00Z" || state.Reason != "raid in progress" {
		t.Fatalf("state = %+v, want active until 10:30 with the collapsed reason", state)
	}
	now = start.Add(30 * time.Minute)
	state, err = lockdown.State(ctx)
	mustDo(t, "State", err)
	if state.Active {
		t.Fatalf("state at the end time = %+v, want off", state)
	}
}

func TestLockdown_IndefiniteLastsUntilCleared(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database, lockdown, _ := newLockdownFixture(t)
	state, err := lockdown.Set(ctx, 1, 0, "")
	mustDo(t, "Set", err)
	if !state.Active || state.Until != "" {
		t.Fatalf("state = %+v, want active with no end", state)
	}
	stored, err := database.GetSetting(ctx, db.LockdownUntilKey)
	mustDo(t, "GetSetting", err)
	if stored != db.LockdownIndefinite {
		t.Fatalf("stored = %q, want %q", stored, db.LockdownIndefinite)
	}
	state, err = lockdown.Clear(ctx, 1)
	mustDo(t, "Clear", err)
	if state.Active {
		t.Fatal("still active after Clear")
	}
}

func TestLockdown_RefusesBadInput(t *testing.T) {
	t.Parallel()
	_, lockdown, _ := newLockdownFixture(t)
	for _, tc := range []struct {
		minutes int
		reason  string
	}{
		{minutes: 45},
		{minutes: -1},
		{minutes: 30, reason: strings.Repeat("x", MaxLockdownReasonLen+1)},
		{minutes: 30, reason: "line\x00break"},
	} {
		if _, err := lockdown.Set(context.Background(), 1, tc.minutes, tc.reason); !errors.Is(err, ErrBadRequest) {
			t.Errorf("Set(%d, %q) err = %v, want ErrBadRequest", tc.minutes, tc.reason, err)
		}
	}
}

func TestLockdown_DamagedRowFailsClosed(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database, lockdown, _ := newLockdownFixture(t)
	mustDo(t, "SetSetting", database.SetSetting(ctx, db.LockdownUntilKey, "soon"))
	state, err := lockdown.State(ctx)
	mustDo(t, "State", err)
	if !state.Active {
		t.Fatal("a hand-edited lockdown_until read as off")
	}
}

func TestLockdown_ClearWhenOffWritesNoAudit(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database, lockdown, _ := newLockdownFixture(t)
	_, err := lockdown.Clear(ctx, 1)
	mustDo(t, "Clear", err)
	entries, err := database.SearchAuditLog(ctx, "lockdown_off", "", false, 10, 0)
	mustDo(t, "SearchAuditLog", err)
	if len(entries) != 0 {
		t.Fatalf("audit rows = %d, want none for a no-op", len(entries))
	}
}

func TestLockdown_SettingsPatchRefusesTheRows(t *testing.T) {
	t.Parallel()
	database := newTestDB(t)
	settings := NewSettingsService(database)
	for _, key := range []string{db.LockdownUntilKey, db.LockdownReasonKey} {
		_, err := settings.Patch(context.Background(), 1, map[string]string{key: "indefinite"})
		if !errors.Is(err, ErrBadRequest) || !strings.Contains(err.Error(), "the lockdown switch") {
			t.Errorf("Patch %s err = %v, want the dedicated-route refusal", key, err)
		}
	}
}

func TestRegister_LockdownRefusesEveryMode(t *testing.T) {
	t.Parallel()
	for _, mode := range []RegistrationMode{RegistrationOpen, RegistrationApproval, RegistrationInvite} {
		t.Run(string(mode), func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			svc := newRegistrationService(t, mode)
			database := svc.st.(*db.DB)
			owner, err := database.CreateUser(ctx, "owner", "hash", 1)
			mustDo(t, "CreateUser", err)
			code, err := database.CreateInvite(ctx, owner, 1, nil)
			mustDo(t, "CreateInvite", err)
			_, err = NewLockdownService(database).Set(ctx, owner, 60, "")
			mustDo(t, "Set", err)

			if err := svc.RegistrationPolicy(ctx); !errors.Is(err, ErrRegistrationPaused) {
				t.Fatalf("RegistrationPolicy err = %v, want ErrRegistrationPaused", err)
			}
			_, err = svc.Register(ctx, RegisterInput{Username: "newbie", Password: "securePass1", InviteCode: code, Device: "test", IP: "203.0.113.20"})
			if !errors.Is(err, ErrRegistrationPaused) {
				t.Fatalf("Register err = %v, want ErrRegistrationPaused", err)
			}
			if u, _ := database.GetUserByUsername(ctx, "newbie"); u != nil {
				t.Fatal("an account was created during a lockdown")
			}
			inv, err := database.GetInvite(ctx, code)
			mustDo(t, "GetInvite", err)
			if inv.Uses != 0 {
				t.Fatalf("invite uses = %d, want 0", inv.Uses)
			}
		})
	}
}

// lockdownMidwayStore switches lockdown on just before the account insert, as an admin would while the
// password was hashing.
type lockdownMidwayStore struct {
	*db.DB
}

func (s lockdownMidwayStore) lockNow(ctx context.Context) error {
	return s.ApplySettings(ctx, map[string]string{db.LockdownUntilKey: db.LockdownIndefinite})
}

func (s lockdownMidwayStore) CreateUserWithInvite(ctx context.Context, username, passwordHash string, roleID int, inviteCode, sessionTokenHash, device, ip string) (int64, error) {
	if err := s.lockNow(ctx); err != nil {
		return 0, err
	}
	return s.DB.CreateUserWithInvite(ctx, username, passwordHash, roleID, inviteCode, sessionTokenHash, device, ip)
}

func (s lockdownMidwayStore) CreateUserWithSession(ctx context.Context, username, passwordHash string, roleID int, sessionTokenHash, device, ip string) (int64, error) {
	if err := s.lockNow(ctx); err != nil {
		return 0, err
	}
	return s.DB.CreateUserWithSession(ctx, username, passwordHash, roleID, sessionTokenHash, device, ip)
}

func (s lockdownMidwayStore) CreatePendingUser(ctx context.Context, username, passwordHash string, roleID, maxPending int) (int64, error) {
	if err := s.lockNow(ctx); err != nil {
		return 0, err
	}
	return s.DB.CreatePendingUser(ctx, username, passwordHash, roleID, maxPending)
}

// A lockdown switched on after the early gate passed is still seen by the insert's own transaction: the
// sign-up is refused and the invite keeps its use.
func TestRegister_LockdownLandingMidSignUpIsRefusedAtCommit(t *testing.T) {
	t.Parallel()
	for _, mode := range []RegistrationMode{RegistrationOpen, RegistrationApproval, RegistrationInvite} {
		t.Run(string(mode), func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			database := newTestDB(t)
			mustDo(t, "SetSetting", database.SetSetting(ctx, registrationModeKey, string(mode)))
			svc := NewAuthService(lockdownMidwayStore{database}, auth.NewRateLimiter(), make([]byte, 32), nil)
			owner, err := database.CreateUser(ctx, "owner", "hash", 1)
			mustDo(t, "CreateUser", err)
			code, err := database.CreateInvite(ctx, owner, 1, nil)
			mustDo(t, "CreateInvite", err)

			_, err = svc.Register(ctx, RegisterInput{Username: "racer", Password: "securePass1", InviteCode: code, Device: "test", IP: "203.0.113.21"})
			if !errors.Is(err, ErrRegistrationPaused) {
				t.Fatalf("Register err = %v, want ErrRegistrationPaused", err)
			}
			if u, _ := database.GetUserByUsername(ctx, "racer"); u != nil {
				t.Fatal("the account committed past the lockdown")
			}
			inv, err := database.GetInvite(ctx, code)
			mustDo(t, "GetInvite", err)
			if inv.Uses != 0 {
				t.Fatalf("invite uses = %d, want 0", inv.Uses)
			}
		})
	}
}

// An admin's "off" racing a burst of joins with automatic lockdown on: the alarm is raised once, and the
// lockdown ends off whichever order the two land in.
func TestLockdown_ManualOffRacingAutoLockdownEndsOff(t *testing.T) {
	t.Parallel()
	for range 20 {
		ctx := context.Background()
		database, lockdown, alarm := newLockdownFixture(t)
		mustDo(t, "ApplySettings", database.ApplySettings(ctx, map[string]string{
			JoinAlarmCountKey: "3", JoinAlarmMinutesKey: "5", JoinAlarmAutoLockdownKey: "true",
		}))
		var mu sync.Mutex
		alarms := 0
		alarm.SetNotifier(func(context.Context, JoinAlarmEvent) {
			mu.Lock()
			alarms++
			mu.Unlock()
		})
		// Two joins first, so the burst's first join raises the alarm.
		alarm.Record(ctx)
		alarm.Record(ctx)

		var wg sync.WaitGroup
		wg.Go(func() {
			for range 4 {
				alarm.Record(ctx)
			}
		})
		wg.Go(func() {
			// Off is the admin's last word: it lands after the alarm's lockdown, whenever that was.
			for {
				state, err := lockdown.State(ctx)
				mustDo(t, "State", err)
				if state.Active {
					_, err := lockdown.Clear(ctx, 1)
					mustDo(t, "Clear", err)
					return
				}
				time.Sleep(time.Millisecond)
			}
		})
		wg.Wait()
		// Joins after the admin's off cannot lock again within the window.
		for range 4 {
			alarm.Record(ctx)
		}

		state, err := lockdown.State(ctx)
		mustDo(t, "State", err)
		if state.Active {
			t.Fatal("lockdown is on after the admin turned it off")
		}
		mu.Lock()
		got := alarms
		mu.Unlock()
		if got != 1 {
			t.Fatalf("alarms = %d, want exactly 1", got)
		}
	}
}
