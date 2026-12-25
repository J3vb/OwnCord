package ws

import (
	"context"
	"encoding/json"
	"log/slog"
)

// broadcastChannelEvent is EmitEvents' ChannelEvent route. A metadata kind takes
// BroadcastToChannel's ordinary Publish path. A content-bearing kind stays on that path but
// is marked with nsfwChannelID, so the hub resolves the channel's label and the recipient's
// acknowledgement at dispatch time (off the dispatch goroutine, hub_content_gate.go) and
// narrows subscribers by CanReadContent's ack check. Both carry senderID for the per-sender
// topic limit. Resolving at enqueue made authorization a property of when a frame was
// queued, not delivered: a consent revocation completing while it waited was missed, and a
// frame queued before labelling carried no filter and went to everyone. Dispatch-time resolution also moves a DB round trip off every emitting handler
// into a resolver goroutine under a timeout.
func (h *Hub) broadcastChannelEvent(ctx context.Context, senderID int64, e ChannelEvent) {
	_ = ctx
	if !FrameFacts[e.EventType()].Content {
		h.enqueue(broadcastMsg{channelID: e.ChannelID(), msg: e.Payload(), senderID: senderID}, "message")
		return
	}
	h.enqueue(broadcastMsg{
		channelID:     e.ChannelID(),
		msg:           e.Payload(),
		nsfwChannelID: e.ChannelID(),
		senderID:      senderID,
	}, "channel content")
}

// resolveChannelContentGate answers the NSFW content gate for one queued broadcast; a zero
// channelID (metadata kinds, ordinary broadcasts) resolves nothing. Never on the dispatch
// goroutine (a resolver goroutine calls it under contentGateTimeout) and outside seqMu (a DB
// round trip, and seqMu serializes every broadcast). Ordering contract:
// nsfwDispatchResolveRaceHook.
func (h *Hub) resolveChannelContentGate(ctx context.Context, channelID int64) (allow func(userID int64) bool, unconfirmed bool) {
	if channelID == 0 {
		return nil, false
	}
	return h.channelNSFWFilter(ctx, channelID)
}

// nsfwDispatchResolveRaceHook runs once per content-bearing channel event on the dispatch
// goroutine, when dequeued and right before its NSFW gate read (and before seqMu).
// Test-only barrier pinning the ordering contract: the gate is resolved when the event
// reaches the dispatch loop, so a revocation or relabelling COMPLETED by then is honoured.
// It does not promise retraction: a revocation after resolution but before the bytes reach
// a send queue cannot recall frames already authorized.
var nsfwDispatchResolveRaceHook func(channelID int64)

// reconnectFrameReadableRaceHook runs once per content-bearing frame in
// reconnectWriteReplay's loop right before its live readability check. Test-only: a revoke
// can land between two frames of one replay, and the hook pins that interleaving.
var reconnectFrameReadableRaceHook func(userID, channelID int64)

// frameReadableNow answers the NSFW content gate live for exactly the one frame about to be
// written, never a batch snapshot, so a revoke or unlabel between two frames of one replay
// is honoured by the next. Label and consent come from one point read. A lookup failure
// fails closed (not readable) and reports confirmed=false so the caller can mark the frame
// lost: the live re-check exists to distrust a stale "yes".
func (h *Hub) frameReadableNow(ctx context.Context, userID, channelID int64) (readable, confirmed bool) {
	found, ok, err := h.readers.Visibility.ChannelContentGate(ctx, userID, channelID)
	if err != nil {
		slog.Warn("ws: frameReadableNow ChannelContentGate failed, dropping frame",
			"channel_id", channelID, "err", err)
		return false, false
	}
	if !found {
		// A missing channel is unknown, not "not labelled": fail closed as channelNSFWFilter does. A deleted
		// channel's frame is not owed.
		slog.Warn("ws: frameReadableNow found no such channel, dropping frame", "channel_id", channelID)
		return false, true
	}
	return ok, true
}

// payloadChannelID extracts payload.channel_id from a wrapped frame, or 0 if absent or
// unparseable. thread_changed carries none; its channel is payload.thread.parent_id.
func payloadChannelID(data []byte) int64 {
	var frame struct {
		Payload struct {
			ChannelID int64 `json:"channel_id"`
			Thread    *struct {
				ParentID int64 `json:"parent_id"`
			} `json:"thread"`
		} `json:"payload"`
	}
	if json.Unmarshal(data, &frame) != nil {
		return 0
	}
	if frame.Payload.ChannelID == 0 && frame.Payload.Thread != nil {
		return frame.Payload.Thread.ParentID
	}
	return frame.Payload.ChannelID
}
