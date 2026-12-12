package ws

import (
	"context"
	"testing"
)

// TestEmitEvents_DirectPresenceDropsQueuedEntry locks the coalescer-inversion
// fix: a user-chosen presence_update broadcast must invalidate any queued
// connect-time presence for the same user, or the coalescer's later flush
// (up to 300ms) would overwrite the fresh status with the stale one.
func TestEmitEvents_DirectPresenceDropsQueuedEntry(t *testing.T) {
	t.Parallel()
	h := &Hub{
		broadcast: make(chan broadcastMsg, 8),
		pubsub:    NewPubSub(),
	}

	// Simulate connect: queue the connect-time presence.
	h.QueuePresence(7, "online", nil)
	h.presenceFeed.mu.Lock()
	_, queued := h.presenceFeed.queue[7]
	h.presenceFeed.mu.Unlock()
	if !queued {
		t.Fatal("QueuePresence did not queue the entry")
	}

	// The user immediately sets a status via presence_update (visible path).
	h.EmitEvents(context.Background(), presenceEvents(7, "dnd", nil, nil, nil, false))

	h.presenceFeed.mu.Lock()
	_, stillQueued := h.presenceFeed.queue[7]
	h.presenceFeed.mu.Unlock()
	if stillQueued {
		t.Fatal("direct presence broadcast left the stale queued entry; flush would overwrite the fresh status")
	}

	// The invisible path must drop it too (public half rides PresenceOthersEvent).
	h.QueuePresence(7, "online", nil)
	h.EmitEvents(context.Background(), presenceEvents(7, "invisible", nil, nil, nil, false))
	h.presenceFeed.mu.Lock()
	_, stillQueued = h.presenceFeed.queue[7]
	h.presenceFeed.mu.Unlock()
	if stillQueued {
		t.Fatal("invisible presence broadcast left the stale queued entry")
	}

	// Other users' queued entries are untouched.
	h.QueuePresence(8, "online", nil)
	h.EmitEvents(context.Background(), presenceEvents(7, "idle", nil, nil, nil, false))
	h.presenceFeed.mu.Lock()
	_, otherKept := h.presenceFeed.queue[8]
	h.presenceFeed.mu.Unlock()
	if !otherKept {
		t.Fatal("dropQueuedPresence removed an unrelated user's entry")
	}
}
