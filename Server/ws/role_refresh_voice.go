package ws

import "context"

// roleRoundVoiceUsers lists the users a role refresh round touched whose voice membership must be
// re-checked: every connected user and every parked voiceGrace user for an all-users round, else
// the round's Visibility users. It takes only Hub.mu (R) and voiceGraceState.mu, so a round may
// call it under flushMu.
func (h *Hub) roleRoundVoiceUsers(all bool, vis []int64) []int64 {
	if h.db == nil || h.permChecker == nil {
		return nil
	}
	if !all {
		return vis
	}
	seen := make(map[int64]struct{})
	var ids []int64
	for _, uid := range h.connectedUserIDs() {
		if _, ok := seen[uid]; !ok {
			seen[uid] = struct{}{}
			ids = append(ids, uid)
		}
	}
	for _, p := range h.voiceHub.reg.voiceGrace.snapshotEntries() {
		if _, ok := seen[p.userID]; !ok {
			seen[p.userID] = struct{}{}
			ids = append(ids, p.userID)
		}
	}
	return ids
}

// evictRoleRoundVoice re-evaluates CanStayInVoice for the live and parked voiceGrace memberships
// of ids. Each eviction takes Hub.begin (voiceMember, rank 1), so the caller must hold no ranked
// lock: flushRoleRefresh calls it after the round released flushMu.
func (h *Hub) evictRoleRoundVoice(ctx context.Context, ids []int64) {
	if h.db == nil || h.permChecker == nil {
		return
	}
	for _, uid := range ids {
		if ctx.Err() != nil {
			return
		}
		h.evictUserVoiceIfDisallowed(ctx, uid, 0)
	}
}
