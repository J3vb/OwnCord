package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// newBudgetFixture: invite mode (no new-member wait), sender 1 a plain member, 25 more members to ping,
// and a moderator 100.
func newBudgetFixture(t *testing.T) (*Services, *db.DB) {
	t.Helper()
	svc, database := newWaitFixture(t, RegistrationInvite)
	for i := 2; i <= 26; i++ {
		seedUser(t, database, &db.User{ID: int64(i), Username: fmt.Sprintf("m%d", i), Status: "online"})
		seedUserRole(t, database, int64(i), permissions.MemberRoleID)
	}
	seedUser(t, database, &db.User{ID: 100, Username: "mod", Status: "online"})
	seedUserRole(t, database, 100, permissions.ModeratorRoleID)
	return svc, database
}

// pings is a message naming users from..to.
func pings(from, to int) string {
	var b strings.Builder
	for i := from; i <= to; i++ {
		fmt.Fprintf(&b, "@m%d ", i)
	}
	return b.String()
}

func TestMentionBudget_RefusesOverBudgetAndARefusalCostsNothing(t *testing.T) {
	t.Parallel()
	svc, _ := newBudgetFixture(t)
	mustDo(t, "20 pings", sendPlain(svc, 1, pings(2, 21)))
	if err := sendPlain(svc, 1, pings(2, 12)); !errors.Is(err, ErrMentionLimit) || !errors.Is(err, ErrRateLimited) {
		t.Fatalf("11 more pings: err = %v, want ErrMentionLimit", err)
	}
	// The refused 11 were not charged: 10 more still fit in the 30.
	mustDo(t, "10 more pings", sendPlain(svc, 1, pings(2, 11)))
	mustDo(t, "a message with no pings", sendPlain(svc, 1, "just text"))
}

func TestMentionBudget_SecondStrikeTimesOutAutomatically(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, database := newBudgetFixture(t)
	mustDo(t, "20 pings", sendPlain(svc, 1, pings(2, 21)))
	for range 2 {
		if err := sendPlain(svc, 1, pings(2, 21)); !errors.Is(err, ErrMentionLimit) {
			t.Fatalf("err = %v, want ErrMentionLimit", err)
		}
	}
	actions := mustListModerationActionsForTarget(t, database, 1)
	if len(actions) != 1 || actions[0].Kind != "timeout" || actions[0].ActorID != 0 || actions[0].Reason != mentionStrikeReason {
		t.Fatalf("actions = %+v, want one automatic timeout", actions)
	}
	sub, err := svc.Permissions.Subject(ctx, 1, 10)
	mustDo(t, "Subject", err)
	if !sub.TimedOut || !sub.NewMemberUntil.IsZero() {
		t.Fatalf("subject = %+v, want a plain timeout", sub)
	}
	if err := sendPlain(svc, 1, "hello"); !errors.Is(err, ErrTimedOut) || errors.Is(err, ErrNewMemberWait) {
		t.Fatalf("send while timed out: err = %v, want ErrTimedOut", err)
	}
}

func TestMentionBudget_StaffAreExemptAndZeroTurnsItOff(t *testing.T) {
	t.Parallel()
	svc, database := newBudgetFixture(t)
	for range 3 {
		mustDo(t, "moderator pings", sendPlain(svc, 100, pings(2, 21)))
	}
	mustDo(t, "SetSetting", database.SetSetting(context.Background(), MentionSpamLimitKey, "0"))
	_, err := svc.Settings.Patch(context.Background(), 99, map[string]string{MentionSpamLimitKey: "0"})
	mustDo(t, "Patch", err)
	for range 3 {
		mustDo(t, "member pings with the budget off", sendPlain(svc, 1, pings(2, 21)))
	}
	if _, err := svc.Settings.Patch(context.Background(), 99, map[string]string{MentionSpamLimitKey: "1001"}); !errors.Is(err, ErrBadRequest) {
		t.Fatalf("Patch 1001 err = %v, want ErrBadRequest", err)
	}
}

func TestMentionWeight_BroadPingsCountTen(t *testing.T) {
	t.Parallel()
	if got := mentionWeight(mentionSet{UserIDs: []int64{1, 2}, RoleIDs: []int64{5}, Everyone: true}); got != 13 {
		t.Fatalf("weight = %d, want 13", got)
	}
}
