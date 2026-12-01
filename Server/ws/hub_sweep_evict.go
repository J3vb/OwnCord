package ws

import (
	"context"
	"log/slog"

	"time"
)

// sweepStaleVoiceEvictRevoked is sweepStaleVoiceStates' permission stage: it re-runs the voice stay
// gate (permissions.CanStayInVoice) for every client in voice, evicts those now refused, and
// reconciles media source permissions and flags.
func (h *Hub) sweepStaleVoiceEvictRevoked(ctx context.Context) {
	// The whole SFU reconciliation shares a budget, so an unavailable companion cannot hold the hub
	// loop for one network timeout per user.
	mediaCtx, cancelMedia := context.WithTimeout(ctx, 5*time.Second)
	defer cancelMedia()
	// Revocation must evict a live session, not merely block the next join: nothing else in ws re-
	// validates voice permissions for an open connection, so a user stripped of CONNECT_VOICE kept
	// their SFU session. Checked once a minute, only for clients in voice.
	h.mu.RLock()
	inVoice := make([]*Client, 0, len(h.clients))
	for _, c := range h.allClientsLocked() {
		if c.voice.channel() != 0 {
			inVoice = append(inVoice, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range inVoice {
		if ctx.Err() != nil {
			return
		}
		h.sweepVoiceClientPermission(ctx, mediaCtx, c)
	}
	h.sweepParkedVoiceEvictRevoked(ctx)
}

func (h *Hub) sweepVoiceClientPermission(ctx, mediaCtx context.Context, c *Client) {
	chID := c.voice.channel()
	if chID == 0 {
		return
	}
	allowed, err := h.voiceStillAllowed(ctx, c.userID, chID)
	if err != nil {
		// A transient read failure is not a revocation: hasChannelAccess and HasChannelPerm
		// collapse any DB error to "denied", which would evict every in-voice participant on
		// one bad read. Skip this client this tick (mirrors sweepRevokedSessions' batch guard).
		slog.Warn("sweepStaleVoiceStates: permission check failed, skipping this tick",
			"user_id", c.userID, "channel_id", chID, "err", err)
		return
	}
	if allowed {
		h.clearRevokedVoiceMedia(ctx, c, chID)
		if h.livekit != nil && mediaCtx.Err() == nil {
			curChID, joinToken := c.voice.state()
			if curChID == chID && joinToken != "" {
				if syncErr := h.trySyncVoiceParticipantPermissions(mediaCtx, c.userID, chID, joinToken); syncErr != nil && !liveKitParticipantMissing(syncErr) {
					slog.Warn("voice permission reconciliation deferred", "user_id", c.userID, "channel_id", chID, "err", syncErr)
				}
			}
		}
		return
	}
	// The permission check is a DB round trip, and a voice_join to a still-permitted channel
	// may have committed meanwhile, so the eviction is conditional on the client still being in
	// the checked channel. The tail budget starts once the lock is held, so a wait behind
	// another membership change cannot spend it.
	txn := h.begin(c.userID)
	tailCtx, cancelTail := h.sweepTailCtx(ctx)
	evicted := h.handleVoiceLeaveIfStillIn(tailCtx, txn, c, chID, voiceLeaveReasonRevoked)
	txn.end()
	cancelTail()
	if !evicted {
		return
	}
	slog.Warn("sweepStaleVoiceStates: evicted participant who may no longer join the channel",
		"user_id", c.userID, "channel_id", chID)
	c.sendMsg(buildErrorMsg(ErrCodeForbidden, "missing permission to join this voice channel"))
}

func (h *Hub) sweepParkedVoiceEvictRevoked(ctx context.Context) {
	for _, p := range h.voiceHub.reg.voiceGrace.snapshotEntries() {
		if ctx.Err() != nil {
			return
		}
		if p.channelID == 0 {
			continue
		}
		allowed, err := h.voiceStillAllowed(ctx, p.userID, p.channelID)
		if err != nil {
			slog.Warn("sweepStaleVoiceStates: permission check failed, skipping this tick",
				"user_id", p.userID, "channel_id", p.channelID, "err", err)
			continue
		}
		if allowed {
			continue
		}
		txn := h.begin(p.userID)
		entry := txn.takeParked(p.channelID)
		tailCtx, cancelTail := h.sweepTailCtx(ctx)
		evicted := h.leaveParkedVoice(tailCtx, txn, entry, voiceLeaveReasonRevoked)
		txn.end()
		cancelTail()
		if evicted {
			slog.Warn("sweepStaleVoiceStates: evicted participant who may no longer join the channel",
				"user_id", p.userID, "channel_id", p.channelID)
		}
	}
}

// evictUserVoiceIfDisallowed checks live and parked voiceGrace memberships for userID (restricted
// to onlyChannelID when non-zero) against CanStayInVoice and tears down any disallowed call at once.
// Safe against concurrent membership changes: each check commits its teardown only if the user is
// still in that channel under Hub.begin(userID).
func (h *Hub) evictUserVoiceIfDisallowed(ctx context.Context, userID, onlyChannelID int64) {
	if h.db == nil || h.permChecker == nil || userID == 0 {
		return
	}

	checked := make(map[int64]bool)
	allowedFor := func(chID int64) bool {
		if ok, cached := checked[chID]; cached {
			return ok
		}
		allowed, err := h.voiceStillAllowed(ctx, userID, chID)
		if err != nil {
			slog.Warn("evictUserVoiceIfDisallowed: permission check failed, skipping",
				"user_id", userID, "channel_id", chID, "err", err)
			checked[chID] = true
			return true
		}
		checked[chID] = allowed
		return allowed
	}

	for _, c := range h.clientsOf(userID) {
		if ctx.Err() != nil {
			return
		}
		chID := c.voice.channel()
		if chID == 0 || (onlyChannelID != 0 && chID != onlyChannelID) || allowedFor(chID) {
			continue
		}
		txn := h.begin(userID)
		tailCtx, cancelTail := h.sweepTailCtx(ctx)
		evicted := h.handleVoiceLeaveIfStillIn(tailCtx, txn, c, chID, voiceLeaveReasonRevoked)
		txn.end()
		cancelTail()
		if evicted {
			slog.Warn("evictUserVoiceIfDisallowed: evicted participant who may no longer stay in channel",
				"user_id", userID, "channel_id", chID)
			c.sendMsg(buildErrorMsg(ErrCodeForbidden, "missing permission to join this voice channel"))
		}
	}

	if e := h.voiceHub.reg.voiceGrace.get(userID); e != nil {
		chID := e.snap.chID
		if chID != 0 && (onlyChannelID == 0 || chID == onlyChannelID) && !allowedFor(chID) {
			txn := h.begin(userID)
			entry := txn.takeParked(chID)
			tailCtx, cancelTail := h.sweepTailCtx(ctx)
			evicted := h.leaveParkedVoice(tailCtx, txn, entry, voiceLeaveReasonRevoked)
			txn.end()
			cancelTail()
			if evicted {
				slog.Warn("evictUserVoiceIfDisallowed: evicted parked participant who may no longer stay in channel",
					"user_id", userID, "channel_id", chID)
			}
		}
	}
}
