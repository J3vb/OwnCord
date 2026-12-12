package ws

import (
	"context"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/J3vb/OwnCord/Server/syncutil"
	"github.com/J3vb/OwnCord/Server/ws/hubsettings"
)

// SettingsReader is the hub's view of the settings family: one keyed read.
type SettingsReader = hubsettings.Reader

func (h *Hub) getCachedSettings(ctx context.Context) (string, string) {
	return h.settings.cache.Get(ctx)
}

func (h *Hub) cachedUploadPolicy(ctx context.Context) UploadPolicy {
	return h.settings.cache.UploadPolicy(ctx)
}

// ExpireSettingsCache marks the cached server_name, motd and upload lists stale, so the next auth_ok
// or ready re-reads them instead of serving values up to hubsettings.TTL old. Call it after a write
// to those settings commits: Expire waits out a refresh in flight, so a refresh that read the old
// values before the commit cannot stamp them fresh after it.
func (h *Hub) ExpireSettingsCache() {
	h.settings.cache.Expire()
}

const uploadPolicyReadTimeout = 5 * time.Second

// BroadcastUploadPolicy re-reads the upload file-type lists into the settings cache and sends them
// to every client as upload_policy, so an admin save reaches open composers without a reconnect. A
// failed read sends nothing (the upload route stays authoritative).
// Unsequenced, sent straight to each client: auth_ok carries the lists on every connect and resume,
// so a replayed older frame could only overwrite newer ones. A client with a full queue is
// disconnected (trySendMsg) and gets current lists in its next auth_ok. Saves are serialised end to
// end, so two close together leave the later one. The read runs against Background with its own
// bound (HubBroadcaster carries no context).
func (h *Hub) BroadcastUploadPolicy() {
	fileTypes := h.settings.cache.FileTypes()
	if fileTypes == nil {
		return
	}
	h.settings.uploadPolicyMu.Lock()
	defer h.settings.uploadPolicyMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), uploadPolicyReadTimeout)
	defer cancel()
	p, err := fileTypes.FileTypePolicy(ctx)
	if err != nil {
		slog.Warn("upload_policy: reading the upload file-type policy failed", "error", err)
		return
	}
	h.settings.cache.SetUploadLists(p.Blocked, p.Allowed)
	msg := buildUploadPolicy(p.Blocked, p.Allowed)
	for _, c := range h.clientSnapshot() {
		c.trySendMsg(msg)
	}
}

// clearAllGameActivity clears every connection's game and song through swapActivityLocked
// (sequenced presence for a visible user, the user's own frame for an invisible one, a queued
// connect entry superseded). presenceFeed.mu is held across the sweep so no set or older presence
// lands between clears; no I/O under it.
func (h *Hub) clearAllGameActivity() {
	h.presenceFeed.mu.Lock()
	defer h.presenceFeed.mu.Unlock()
	for _, c := range h.clientSnapshot() {
		h.clearActivityAndListeningLocked(c)
	}
}

func (h *Hub) clientSnapshot() []*Client {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.allClientsLocked()
}

// hubSettings groups the settings cache, the serialiser of every settings broadcast and the client
// settings. It holds ranked locks (lock_order.go); never copy it.
// uploadPolicyMu orders BroadcastUploadPolicy's and ApplySavedSettings' saves.
type hubSettings struct {
	cache          hubsettings.Cache
	uploadPolicyMu syncutil.Ranked[lockRankSerialiser]
	// server holds the client settings auth_ok carries as server_settings, ordered by uploadPolicyMu.
	server serverSettingsState
	// linkPreviews is whether the unfurl workers run; set once at start, read lock-free by ready.
	linkPreviews atomic.Bool
}

// SetLinkPreviews records whether the server builds link previews (the unfurl workers are
// running), which ready advertises as capabilities.link_previews.
func (h *Hub) SetLinkPreviews(on bool) { h.settings.linkPreviews.Store(on) }
