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

// scheduleNewMemberWaitRefresh re-sends userID's channel affordances once their new-member wait ends, so the
// composer unlocks without a reconnect; a zero until (no wait) schedules nothing.
func (h *Hub) scheduleNewMemberWaitRefresh(userID int64, until time.Time) {
	if until.IsZero() {
		return
	}
	time.AfterFunc(time.Until(until)+timeoutExpiryRefreshSlack, func() {
		select {
		case <-h.stop:
			return
		default:
		}
		h.RefreshUserChannels(userID)
	})
}

// newMemberWaitUntil is the ready field for sub: the wait's end in RFC 3339, or "" when none runs.
func newMemberWaitUntil(sub permissions.Subject) string {
	if sub.NewMemberUntil.IsZero() {
		return ""
	}
	return sub.NewMemberUntil.UTC().Format(time.RFC3339)
}
