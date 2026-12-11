package ws

import (
	"time"

	"github.com/J3vb/OwnCord/Server/permissions"
)

// newMemberWaitText is the refusal text for a write refused by the new-member wait.
const newMemberWaitText = "new members wait a few minutes before posting"

// timeoutClientError is the refusal for a TimedOut subject: NEW_MEMBER_WAIT for the new-member wait, else
// TIMED_OUT.
func timeoutClientError(sub permissions.Subject) ClientError {
	if !sub.NewMemberUntil.IsZero() {
		return ClientError{Code: ErrCodeNewMemberWait, Message: newMemberWaitText}
	}
	return ClientError{Code: ErrCodeTimedOut, Message: "you are timed out"}
}

// waitTimer is a member's pending refresh at the end of their new-member wait.
type waitTimer struct {
	until time.Time
	t     *time.Timer
}

// scheduleNewMemberWaitRefresh re-sends userID's channel affordances once their new-member wait ends, so the
// composer unlocks without a reconnect. Each user has at most one timer: re-arming for the same end keeps
// it, a new end replaces it. A zero until (no wait) schedules nothing.
func (h *Hub) scheduleNewMemberWaitRefresh(userID int64, until time.Time) {
	if until.IsZero() {
		return
	}
	if cur, ok := h.waitTimers.Load(userID); ok && cur.(*waitTimer).until.Equal(until) {
		return
	}
	wt := &waitTimer{until: until}
	wt.t = time.AfterFunc(time.Until(until)+timeoutExpiryRefreshSlack, func() {
		h.waitTimers.CompareAndDelete(userID, wt)
		select {
		case <-h.stop:
			return
		default:
		}
		// A wait lengthened meanwhile re-arms from here, since the refresh resolves the member again.
		h.RefreshUserChannels(userID)
	})
	if old, loaded := h.waitTimers.Swap(userID, wt); loaded {
		old.(*waitTimer).t.Stop()
	}
	if !wt.t.Stop() {
		// Fired before the Swap stored it: drop the stale entry it could not remove itself.
		h.waitTimers.CompareAndDelete(userID, wt)
		return
	}
	wt.t.Reset(time.Until(until) + timeoutExpiryRefreshSlack)
}

// newMemberWaitUntil is the ready field for sub: the wait's end in RFC 3339, or "" when none runs.
func newMemberWaitUntil(sub permissions.Subject) string {
	if sub.NewMemberUntil.IsZero() {
		return ""
	}
	return sub.NewMemberUntil.UTC().Format(time.RFC3339)
}
