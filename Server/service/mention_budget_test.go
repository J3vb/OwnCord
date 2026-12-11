package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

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

// Parallel sends from one member never spend more than the budget between them.
func TestMentionBudget_ParallelSendsNeverOvershoot(t *testing.T) {
	t.Parallel()
	svc, database := newBudgetFixture(t)
	const senders = 8
	errs := make(chan error, senders)
	for range senders {
		go func() { errs <- sendPlain(svc, 1, pings(2, 21)) }() // 20 pings each, budget 30
	}
	sent := 0
	for range senders {
		if err := <-errs; err == nil {
			sent++
		} else if !errors.Is(err, ErrMentionLimit) && !errors.Is(err, ErrTimedOut) {
			t.Fatalf("send err = %v", err)
		}
	}
	if sent != 1 {
		t.Fatalf("%d sends of 20 pings went through against a budget of 30, want 1", sent)
	}
	_ = database
}

// A message bigger than the whole budget is refused but earns no strike: waiting would never make it fit.
func TestMentionBudget_OversizedMessageEarnsNoStrike(t *testing.T) {
	t.Parallel()
	svc, database := newBudgetFixture(t)
	_, err := svc.Settings.Patch(context.Background(), 99, map[string]string{MentionSpamLimitKey: "10"})
	mustDo(t, "Patch", err)
	for range 3 {
		if err := sendPlain(svc, 1, pings(2, 21)); !errors.Is(err, ErrMentionLimit) {
			t.Fatalf("err = %v, want ErrMentionLimit", err)
		}
	}
	if actions := mustListModerationActionsForTarget(t, database, 1); len(actions) != 0 {
		t.Fatalf("actions = %+v, want none", actions)
	}
}

// The automatic timeout is not stacked on a timeout the member already has.
func TestMentionBudget_StrikeSkipsAnAlreadyTimedOutMember(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	_, database := newBudgetFixture(t)
	if _, _, err := database.TimeoutUser(ctx, 1, 100, nil, "mod", time.Now().Add(time.Hour)); err != nil {
		t.Fatalf("TimeoutUser: %v", err)
	}
	id, err := database.AutoTimeoutUser(ctx, 1, mentionStrikeReason, time.Now().Add(10*time.Minute))
	mustDo(t, "AutoTimeoutUser", err)
	if id != 0 {
		t.Fatalf("AutoTimeoutUser id = %d, want 0 (nothing written)", id)
	}
	if actions := mustListModerationActionsForTarget(t, database, 1); len(actions) != 1 {
		t.Fatalf("actions = %d, want only the moderator's", len(actions))
	}
}

// A refused or failed send gives its pings back.
func TestMentionBudget_DuplicateRetryRefundsThePings(t *testing.T) {
	t.Parallel()
	svc, _ := newBudgetFixture(t)
	p := SendMessageParams{ChannelID: 10, UserID: 1, Username: "u", RoleName: "member", Content: pings(2, 21), ClientMessageID: fmt.Sprintf("%d:0b7c3c5e-6f1a-4d8e-9a3b-2c1d4e5f6a7b", time.Now().UnixMilli())}
	_, err := svc.Messages.SendMessage(context.Background(), p)
	mustDo(t, "first send", err)
	res, err := svc.Messages.SendMessage(context.Background(), p)
	mustDo(t, "retry", err)
	if !res.Duplicate {
		t.Fatal("retry was not a duplicate")
	}
	// The retry cost nothing: 10 more pings still fit.
	mustDo(t, "10 more pings", sendPlain(svc, 1, pings(2, 11)))
}
