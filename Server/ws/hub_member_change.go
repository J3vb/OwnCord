package ws

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
)

// The order of a queued member_join and the frames that change that member: the join waits in the
// presence coalescer (hub_presence.go) and must reach clients before any newer member data.

// announceOwedMemberLocked sends userID's queued member_join now and leaves their presence queued.
// False means the dispatch queue refused the join, which stays queued. The caller holds
// presenceFeed.mu.
func (h *Hub) announceOwedMemberLocked(userID int64) bool {
	p, ok := h.presenceFeed.queue[userID]
	if !ok || p.member == nil {
		return true
	}
	if !h.announceMember(userID, p) {
		return false
	}
	p.member = nil
	h.presenceFeed.queue[userID] = p
	return true
}

// enqueueMemberChange enqueues a global frame that changes the data of userIDs, behind any
// member_join still queued for them: that join holds older data and replaces the whole row on a
// client. Both enqueues run under presenceFeed.mu, so a flush cannot slip the join in between. When
// the dispatch queue refuses a join the change is dropped too, never sent ahead of it, and counted
// as a loss.
func (h *Hub) enqueueMemberChange(bm broadcastMsg, kind string, userIDs ...int64) bool {
	h.presenceFeed.mu.Lock()
	defer h.presenceFeed.mu.Unlock()
	h.presenceFeed.memberChanges++
	for _, uid := range userIDs {
		if !h.announceOwedMemberLocked(uid) {
			h.recordQueueDrop(bm, kind)
			return false
		}
	}
	return h.enqueue(bm, kind)
}

// newMemberReadBudget is short because the newcomer's pumps start only after the announce.
const newMemberReadBudget = time.Second

// queueNewMember queues p with userID's member data, read here instead of taken from the handshake's
// snapshot: a change broadcast since that snapshot reached clients that skipped it, not knowing the
// member yet, so the join must carry it. The read runs outside presenceFeed.mu and is repeated when
// a member change was broadcast during it, so queued data is never older than a frame already sent;
// a later change goes behind the join (enqueueMemberChange). A banned or deleted user is not
// announced; a failed read falls back to the handshake's data, which p carries.
func (h *Hub) queueNewMember(ctx context.Context, userID int64, p pendingPresence) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), newMemberReadBudget)
	defer cancel()
	for {
		h.presenceFeed.mu.Lock()
		seen := h.presenceFeed.memberChanges
		h.presenceFeed.mu.Unlock()
		member, err := h.memberPayloadNow(ctx, userID)
		if err != nil {
			slog.Warn("hub: member_join keeps the handshake's data", "user_id", userID, "err", err)
			h.queuePresence(userID, p)
			return
		}
		now := p
		now.member = member
		if h.queuePresenceIf(userID, now, func() bool { return h.presenceFeed.memberChanges == seen }) {
			return
		}
	}
}

// memberPayloadNow reads userID's member data, nil for a user who is banned or gone.
func (h *Hub) memberPayloadNow(ctx context.Context, userID int64) (*memberJoinUser, error) {
	user, err := h.readers.Members.GetUserByID(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("memberPayloadNow GetUserByID: %w", err)
	}
	if user == nil || auth.IsEffectivelyBanned(user) {
		return nil, nil
	}
	held, err := h.readers.Members.GetMemberRoles(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("memberPayloadNow GetMemberRoles: %w", err)
	}
	if held == nil {
		// Deleted since the user read: a member always holds a role.
		return nil, nil
	}
	m := memberPayloadFor(user, strings.ToLower(held.Top.Name), held.IDs)
	return &m, nil
}
