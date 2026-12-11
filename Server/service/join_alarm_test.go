package service

import (
	"context"
	"errors"
	"testing"
	"time"
)

type joinAlarmClock struct{ now time.Time }

func (c *joinAlarmClock) advance(d time.Duration) { c.now = c.now.Add(d) }

func newClockedJoinAlarm(t *testing.T, settings map[string]string) (*JoinAlarm, *joinAlarmClock, *[]JoinAlarmEvent) {
	t.Helper()
	database, lockdown, alarm := newLockdownFixture(t)
	if len(settings) > 0 {
		mustDo(t, "ApplySettings", database.ApplySettings(context.Background(), settings))
	}
	clock := &joinAlarmClock{now: time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)}
	alarm.now = func() time.Time { return clock.now }
	lockdown.now = alarm.now
	var events []JoinAlarmEvent
	alarm.SetNotifier(func(_ context.Context, ev JoinAlarmEvent) { events = append(events, ev) })
	return alarm, clock, &events
}

func TestJoinAlarm_DefaultRaisesOncePerWindow(t *testing.T) {
	t.Parallel()
	alarm, clock, events := newClockedJoinAlarm(t, nil)
	ctx := context.Background()
	for range JoinAlarmDefaultCount - 1 {
		alarm.Record(ctx)
		clock.advance(10 * time.Second)
	}
	if len(*events) != 0 {
		t.Fatalf("raised after %d joins", JoinAlarmDefaultCount-1)
	}
	alarm.Record(ctx)
	if len(*events) != 1 || (*events)[0] != (JoinAlarmEvent{Count: 10, Minutes: 5}) {
		t.Fatalf("events = %+v, want one alarm for 10 in 5 minutes", *events)
	}
	for range 20 {
		alarm.Record(ctx)
	}
	if len(*events) != 1 {
		t.Fatalf("events = %d, want one alarm per window", len(*events))
	}
	clock.advance(5 * time.Minute)
	for range JoinAlarmDefaultCount {
		alarm.Record(ctx)
	}
	if len(*events) != 2 {
		t.Fatalf("events = %d, want a second alarm in the next window", len(*events))
	}
}

func TestJoinAlarm_SlowJoinsNeverRaise(t *testing.T) {
	t.Parallel()
	alarm, clock, events := newClockedJoinAlarm(t, map[string]string{JoinAlarmCountKey: "3", JoinAlarmMinutesKey: "1"})
	for range 30 {
		alarm.Record(context.Background())
		clock.advance(31 * time.Second)
	}
	if len(*events) != 0 {
		t.Fatalf("events = %+v, want none: never 3 joins inside a minute", *events)
	}
}

func TestJoinAlarm_CountZeroIsOff(t *testing.T) {
	t.Parallel()
	alarm, _, events := newClockedJoinAlarm(t, map[string]string{JoinAlarmCountKey: "0"})
	for range 50 {
		alarm.Record(context.Background())
	}
	if len(*events) != 0 {
		t.Fatal("an alarm was raised with the alarm off")
	}
}

func TestJoinAlarm_AutoLockdownIsOptIn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	alarm, _, events := newClockedJoinAlarm(t, map[string]string{JoinAlarmCountKey: "2"})
	alarm.Record(ctx)
	alarm.Record(ctx)
	if len(*events) != 1 || (*events)[0].Lockdown {
		t.Fatalf("events = %+v, want an alarm without a lockdown", *events)
	}
	if state, err := alarm.lockdown.State(ctx); err != nil || state.Active {
		t.Fatalf("lockdown state = %+v, %v, want off", state, err)
	}

	alarm, _, events = newClockedJoinAlarm(t, map[string]string{JoinAlarmCountKey: "2", JoinAlarmAutoLockdownKey: "true"})
	alarm.Record(ctx)
	alarm.Record(ctx)
	if len(*events) != 1 || !(*events)[0].Lockdown {
		t.Fatalf("events = %+v, want an alarm that locked down", *events)
	}
	state, err := alarm.lockdown.State(ctx)
	mustDo(t, "State", err)
	if !state.Active || state.Until != "2026-12-11T11:00:00Z" || state.Reason != autoLockdownReason {
		t.Fatalf("state = %+v, want an hour's automatic lockdown", state)
	}
}

func TestJoinAlarm_ManualOffHoldsAutoLockdownForOneWindow(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	alarm, clock, events := newClockedJoinAlarm(t, map[string]string{JoinAlarmCountKey: "2", JoinAlarmAutoLockdownKey: "true"})
	_, err := alarm.lockdown.Set(ctx, 1, 0, "")
	mustDo(t, "Set", err)
	_, err = alarm.lockdown.Clear(ctx, 1)
	mustDo(t, "Clear", err)

	// A burst right after the admin's "off" raises the alarm but does not lock again.
	clock.advance(time.Minute)
	alarm.Record(ctx)
	alarm.Record(ctx)
	if len(*events) != 1 || (*events)[0].Lockdown {
		t.Fatalf("events = %+v, want an alarm without a lockdown inside the hold", *events)
	}

	// Once a full window has passed, automatic lockdown works again.
	clock.advance(5 * time.Minute)
	alarm.Record(ctx)
	alarm.Record(ctx)
	if len(*events) != 2 || !(*events)[1].Lockdown {
		t.Fatalf("events = %+v, want the next alarm to lock down", *events)
	}
}

func TestJoinAlarm_ResetEmptiesTheWindow(t *testing.T) {
	t.Parallel()
	alarm, _, events := newClockedJoinAlarm(t, map[string]string{JoinAlarmCountKey: "3"})
	alarm.Record(context.Background())
	alarm.Record(context.Background())
	alarm.Reset()
	alarm.Record(context.Background())
	if len(*events) != 0 {
		t.Fatal("joins from before Reset still counted")
	}
}

func TestJoinAlarm_SettingsValidation(t *testing.T) {
	t.Parallel()
	settings := NewSettingsService(newTestDB(t))
	for _, bad := range []map[string]string{
		{JoinAlarmCountKey: "1"},
		{JoinAlarmCountKey: "-1"},
		{JoinAlarmCountKey: "1001"},
		{JoinAlarmMinutesKey: "0"},
		{JoinAlarmMinutesKey: "61"},
		{JoinAlarmAutoLockdownKey: "maybe"},
	} {
		if _, err := settings.Patch(context.Background(), 1, bad); !errors.Is(err, ErrBadRequest) {
			t.Errorf("Patch %v err = %v, want ErrBadRequest", bad, err)
		}
	}
	got, err := settings.Patch(context.Background(), 1, map[string]string{
		JoinAlarmCountKey: " 0 ", JoinAlarmMinutesKey: "60", JoinAlarmAutoLockdownKey: "1",
	})
	mustDo(t, "Patch", err)
	if got[JoinAlarmCountKey] != "0" || got[JoinAlarmMinutesKey] != "60" || got[JoinAlarmAutoLockdownKey] != "true" {
		t.Fatalf("stored = %v", got)
	}
}

// In approval mode the applications count toward the alarm; an admin working through the queue does not.
func TestJoinAlarm_ApprovalModeCountsApplicationsNotApprovals(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := newTestDB(t)
	mustDo(t, "ApplySettings", database.ApplySettings(ctx, map[string]string{
		registrationModeKey: string(RegistrationApproval), JoinAlarmCountKey: "2", JoinAlarmAutoLockdownKey: "true",
	}))
	svcs := New(database, nil)
	var events []JoinAlarmEvent
	svcs.JoinAlarm.SetNotifier(func(_ context.Context, ev JoinAlarmEvent) { events = append(events, ev) })

	ids := make([]int64, 0, 3)
	for _, name := range []string{"queued1", "queued2", "queued3"} {
		uid, err := database.CreatePendingUser(ctx, name, "hash", 4, 100)
		mustDo(t, "CreatePendingUser", err)
		ids = append(ids, uid)
	}
	for _, uid := range ids {
		mustDo(t, "ApproveRegistration", svcs.Users.ApproveRegistration(ctx, 1, uid))
	}
	if len(events) != 0 {
		t.Fatalf("approvals raised %d alarms, want none", len(events))
	}

	auth := newRegistrationService(t, RegistrationApproval)
	auth.UseJoinAlarm(svcs.JoinAlarm)
	mustDo(t, "apply 1", registerFrom(auth, "applicant1", "203.0.113.30"))
	mustDo(t, "apply 2", registerFrom(auth, "applicant2", "203.0.113.31"))
	if len(events) != 1 || !events[0].Lockdown {
		t.Fatalf("events = %+v, want one alarm that locked down", events)
	}
}
