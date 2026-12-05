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

// roleRoundVoiceCheckedHook runs after the first pass of evictRoleRoundVoice checked a user.
// Test-only: pins the window where a socket parks its call after its own check, too narrow to hit
// with real goroutines.
var roleRoundVoiceCheckedHook func(userID int64)

// evictRoleRoundVoice re-evaluates CanStayInVoice for the live and parked voiceGrace memberships
// of r's users. Each eviction takes Hub.begin (voiceMember, rank 1), so the caller must hold no
// ranked lock: flushRoleRefresh calls it after the round released flushMu. An all-users round
// then checks every parked user again, already checked or not: a socket that was between leaving
// the hub and parking its call when the round listed users, or when its own check ran, has
// parked by now.
func (h *Hub) evictRoleRoundVoice(ctx context.Context, r roleVoiceRecheck) {
	if h.db == nil || h.permChecker == nil {
		return
	}
	h.evictRoleRoundVoiceUsers(ctx, r)
	// The members who may stay get their publish grants re-applied last, on a budget of their own.
	h.reapplyVoicePermissions(ctx, r.users, 0)
}

func (h *Hub) evictRoleRoundVoiceUsers(ctx context.Context, r roleVoiceRecheck) {
	for _, uid := range r.users {
		if ctx.Err() != nil {
			return
		}
		h.evictUserVoiceIfDisallowed(ctx, uid, 0)
		if roleRoundVoiceCheckedHook != nil {
			roleRoundVoiceCheckedHook(uid)
		}
	}
	if !r.all {
		return
	}
	for _, p := range h.voiceHub.reg.voiceGrace.snapshotEntries() {
		if ctx.Err() != nil {
			return
		}
		h.evictUserVoiceIfDisallowed(ctx, p.userID, 0)
	}
}
