package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// The mention budget bounds the pings one member sends across messages: by default 30 in a rolling minute,
// @everyone and @here counting as mentionBudgetBroadWeight. A send over the budget is refused
// (ErrMentionLimit) and costs nothing; a second refusal within mentionStrikeWindow times the member out for
// mentionStrikeTimeout, issued by the server itself. Staff (CanModerate) are exempt. The 20-per-message cap
// (maxMentionsPerMessage) still applies on its own.

// MentionSpamLimitKey holds the budget; 0 is off, missing is MentionSpamDefaultLimit.
const MentionSpamLimitKey = "mention_spam_limit"

const (
	MentionSpamDefaultLimit  = 30
	MentionSpamMaxLimit      = 1000
	mentionBudgetWindow      = time.Minute
	mentionBudgetBroadWeight = 10
	mentionStrikeWindow      = 10 * time.Minute
	mentionStrikeTimeout     = 10 * time.Minute
	mentionLimitCacheTTL     = 30 * time.Second
)

// mentionStrikeReason is the reason the automatic timeout carries; neutral, as the member reads it.
const mentionStrikeReason = "Too many mentions"

// ErrMentionLimit refuses a send over the mention budget (MENTION_LIMIT). It matches ErrRateLimited, so a
// caller with no mapping of its own still answers a rate limit.
var ErrMentionLimit = fmt.Errorf("%w: %s", ErrRateLimited, MentionLimitText)

// MentionLimitText is the refusal text for ErrMentionLimit.
const MentionLimitText = "too many mentions, wait a moment"

// mentionBudget charges each send's pings against the sender's rolling budget in the shared limiter.
type mentionBudget struct {
	st      settingGetter
	perms   *PermissionService
	limiter *auth.RateLimiter
	cache   settingCache[int]
	// strike issues the automatic timeout on a second refusal; installed once in New.
	strike func(ctx context.Context, userID int64)
}

// mentionWeight is what one send costs: each user and role ping one, @everyone or @here
// mentionBudgetBroadWeight.
func mentionWeight(set mentionSet) int {
	w := len(set.UserIDs) + len(set.RoleIDs)
	if set.Everyone {
		w += mentionBudgetBroadWeight
	}
	return w
}

func (b *mentionBudget) limit(ctx context.Context) int {
	if limit, ok := b.cache.get(mentionLimitCacheTTL); ok {
		return limit
	}
	gen := b.cache.begin()
	limit := MentionSpamDefaultLimit
	v, err := b.st.GetSetting(ctx, MentionSpamLimitKey)
	switch {
	case err == nil:
		if n, convErr := strconv.Atoi(strings.TrimSpace(v)); convErr == nil && n >= 0 && n <= MentionSpamMaxLimit {
			limit = n
		}
	case !errors.Is(err, db.ErrNotFound):
		// Keep the default rather than turning the budget off on a read failure.
		slog.Warn("mention budget: reading the limit failed", "err", err)
	}
	b.cache.put(gen, limit)
	return limit
}

// forget drops the cached limit after a settings save.
func (b *mentionBudget) forget() {
	if b != nil {
		b.cache.forget()
	}
}

// charge spends set's pings from userID's budget, or refuses the send with ErrMentionLimit without
// spending anything. The returned refund gives the pings back (a send that then fails or turns out to be a
// retry); it is never nil. A nil budget charges nothing.
func (b *mentionBudget) charge(ctx context.Context, userID int64, set mentionSet) (refund func(), err error) {
	noRefund := func() {}
	if b == nil || b.limiter == nil {
		return noRefund, nil
	}
	weight := mentionWeight(set)
	if weight == 0 {
		return noRefund, nil
	}
	limit := b.limit(ctx)
	if limit == 0 {
		return noRefund, nil
	}
	sub, err := b.perms.Subject(ctx, userID, 0)
	if err != nil {
		return noRefund, fmt.Errorf("%w: failed to resolve permissions: %w", ErrInternal, err)
	}
	if permissions.CanModerate(sub) == nil {
		return noRefund, nil
	}
	if weight > limit {
		// No wait makes this message fit, so it is refused without a strike: a strike is for repeating
		// a send the budget would have taken later.
		return noRefund, ErrMentionLimit
	}
	// One check-and-record under the limiter's lock, so concurrent sends cannot overshoot together.
	refund, ok := b.limiter.ReserveN(auth.Key("mention_budget", userID), limit, mentionBudgetWindow, weight)
	if !ok {
		b.refused(ctx, userID)
		return noRefund, ErrMentionLimit
	}
	return refund, nil
}

// bothRefunds runs a and then b.
func bothRefunds(a, b func()) func() {
	return func() { a(); b() }
}

// refused records a strike; the second within mentionStrikeWindow issues the automatic timeout.
func (b *mentionBudget) refused(ctx context.Context, userID int64) {
	strikeKey := auth.Key("mention_strike", userID)
	if b.limiter.Allow(strikeKey, 1, mentionStrikeWindow) {
		return
	}
	b.limiter.Reset(context.WithoutCancel(ctx), strikeKey)
	if b.strike != nil {
		b.strike(ctx, userID)
	}
}

// autoMentionTimeout times userID out for mentionStrikeTimeout as the server itself (actor 0): a normal
// timeout row, liftable and appealable like any other, with the usual notices to the member and to staff.
// Failures are logged; the send is refused either way.
func (s *ModerationService) autoMentionTimeout(ctx context.Context, userID int64) {
	ctx = context.WithoutCancel(ctx)
	expires := time.Now().Add(mentionStrikeTimeout)
	id, err := s.st.AutoTimeoutUser(ctx, userID, mentionStrikeReason, expires)
	if err != nil {
		slog.Error("mention budget: automatic timeout failed", "err", err, "user_id", userID)
		return
	}
	if id == 0 {
		return // already timed out
	}
	s.refreshTimeoutMirror(ctx)
	s.autoTimeoutVoiceMute(ctx, userID, id)
	db.WriteAudit(ctx, s.st, 0, "user_timeout", "user", userID,
		fmt.Sprintf("automatic timeout, too many mentions, expires %s", expires.UTC().Format(time.RFC3339)))
	s.notifyModAction(userID, id, "timeout", mentionStrikeReason, &expires)
	slog.Warn("mention budget: member timed out automatically", "user_id", userID)
}

// autoTimeoutVoiceMute is the automatic timeout's voice half: a member in voice is server-muted under the
// timeout's action id, like a moderator's timeout, so the lift and the expiry release it the same way. The
// server needs no moderator's authority over the channel.
func (s *ModerationService) autoTimeoutVoiceMute(ctx context.Context, userID, actionID int64) {
	if s.voiceMuter == nil {
		return
	}
	state, err := s.st.GetVoiceState(ctx, userID)
	if err != nil || state == nil {
		return
	}
	_, _ = s.voiceMuter.MuteForTimeout(ctx, userID, state.ChannelID, actionID, state.JoinedAt, nil)
}

// normalizeMentionSpamLimit validates the admin PATCH value.
func normalizeMentionSpamLimit(key, value string) (string, error) {
	n, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || n < 0 || n > MentionSpamMaxLimit {
		return "", fmt.Errorf("%s: must be 0 (off) to %d", key, MentionSpamMaxLimit)
	}
	return strconv.Itoa(n), nil
}
