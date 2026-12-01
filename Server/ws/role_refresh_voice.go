package ws

import "context"

// evictRoleRoundVoice re-evaluates CanStayInVoice for live and parked voiceGrace participants
// touched by a role refresh round, keeping role_refresh_round.go within the file size cap.
func (h *Hub) evictRoleRoundVoice(ctx context.Context, all bool, vis []int64) {
	if h.db == nil || h.permChecker == nil {
		return
	}
	if all {
		seen := make(map[int64]struct{})
		for _, uid := range h.connectedUserIDs() {
			if ctx.Err() != nil {
				return
			}
			seen[uid] = struct{}{}
			h.evictUserVoiceIfDisallowed(ctx, uid, 0)
		}
		for _, p := range h.voiceHub.reg.voiceGrace.snapshotEntries() {
			if ctx.Err() != nil {
				return
			}
			if _, ok := seen[p.userID]; ok {
				continue
			}
			seen[p.userID] = struct{}{}
			h.evictUserVoiceIfDisallowed(ctx, p.userID, 0)
		}
		return
	}
	for _, uid := range vis {
		if ctx.Err() != nil {
			return
		}
		h.evictUserVoiceIfDisallowed(ctx, uid, 0)
	}
}
