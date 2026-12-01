package ws

import "context"

// roleVoiceRecheck is the voice re-check a role refresh round leaves for after flushMu is released:
// the users it touched, and whether it covered every user.
type roleVoiceRecheck struct {
	users []int64
	all   bool
}

// roleRoundVoiceUsers lists the users a role refresh round touched whose voice membership must be
// re-checked: every parked voiceGrace user and every connected user for an all-users round, else
// the round's Visibility users. Parked users are read first. It takes only voiceGraceState.mu and
// Hub.mu (R), so a round may call it under flushMu.
func (h *Hub) roleRoundVoiceUsers(all bool, vis []int64) roleVoiceRecheck {
	if h.db == nil || h.permChecker == nil {
		return roleVoiceRecheck{}
	}
	if !all {
		return roleVoiceRecheck{users: vis}
	}
	seen := make(map[int64]struct{})
	var ids []int64
	add := func(uid int64) {
		if _, ok := seen[uid]; !ok {
			seen[uid] = struct{}{}
			ids = append(ids, uid)
		}
	}
	for _, p := range h.voiceHub.reg.voiceGrace.snapshotEntries() {
		add(p.userID)
	}
	for _, uid := range h.connectedUserIDs() {
		add(uid)
	}
	return roleVoiceRecheck{users: ids, all: true}
}

// evictRoleRoundVoice re-evaluates CanStayInVoice for the live and parked voiceGrace memberships
// of r's users. Each eviction takes Hub.begin (voiceMember, rank 1), so the caller must hold no
// ranked lock: flushRoleRefresh calls it after the round released flushMu. An all-users round
// then reads the parked users again: a socket that was between leaving the hub and parking its
// call when the round listed users is in neither list, and has parked by now.
func (h *Hub) evictRoleRoundVoice(ctx context.Context, r roleVoiceRecheck) {
	if h.db == nil || h.permChecker == nil {
		return
	}
	checked := make(map[int64]struct{}, len(r.users))
	for _, uid := range r.users {
		if ctx.Err() != nil {
			return
		}
		checked[uid] = struct{}{}
		h.evictUserVoiceIfDisallowed(ctx, uid, 0)
	}
	if !r.all {
		return
	}
	for _, p := range h.voiceHub.reg.voiceGrace.snapshotEntries() {
		if ctx.Err() != nil {
			return
		}
		if _, ok := checked[p.userID]; ok {
			continue
		}
		checked[p.userID] = struct{}{}
		h.evictUserVoiceIfDisallowed(ctx, p.userID, 0)
	}
}
