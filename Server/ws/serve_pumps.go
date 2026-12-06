package ws

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/J3vb/OwnCord/Server/db"
)

const writeFrameChunk = 16 << 10

// writeFragmented writes msg as one text message in frames of at most writeFrameChunk
// bytes. coder/websocket holds its frame write lock for a whole frame and a control frame
// (Pong, Ping) waits for it under a fixed 5s deadline, so one large frame on a slow link
// could fail the Pong and drop a live session. Between fragments the lock is free.
func writeFragmented(ctx context.Context, conn *websocket.Conn, msg []byte) error {
	if len(msg) <= writeFrameChunk {
		return conn.Write(ctx, websocket.MessageText, msg)
	}
	w, err := conn.Writer(ctx, websocket.MessageText)
	if err != nil {
		return err
	}
	for len(msg) > 0 {
		n := min(len(msg), writeFrameChunk)
		if _, err := w.Write(msg[:n]); err != nil {
			return err
		}
		msg = msg[n:]
	}
	return w.Close()
}

// writeDeadline bounds each write by a timeout without a context.WithTimeout per frame
// (~5% of server CPU under load). One cancellable context serves the pump; a timer cancels
// it only while a write is in flight. Cancelling is one-way, so a fired timer would poison
// the shared context: it is observed and reset before reuse.
type writeDeadline struct {
	parent  context.Context
	ctx     context.Context
	cancel  context.CancelFunc
	timer   *time.Timer
	timeout time.Duration
	writeFn func(context.Context, *websocket.Conn, []byte) error
}

func newWriteDeadline(parent context.Context, timeout time.Duration) *writeDeadline {
	d := &writeDeadline{parent: parent, timeout: timeout, writeFn: writeFragmented}
	d.reset()
	return d
}

// reset mints a fresh context, cancel and timer: an AfterFunc timer captures its cancel, so
// a new context needs a new timer; stopping the old one leaves at most one armed.
func (d *writeDeadline) reset() {
	if d.timer != nil {
		d.timer.Stop()
	}
	d.ctx, d.cancel = context.WithCancel(d.parent)
	d.timer = time.AfterFunc(d.timeout, d.cancel)
	d.timer.Stop()
}

func (d *writeDeadline) write(conn *websocket.Conn, msg []byte) error {
	if d.ctx.Err() != nil {
		d.reset()
	}
	d.timer.Reset(d.timeout)
	err := d.writeFn(d.ctx, conn, msg)
	if !d.timer.Stop() && err == nil {
		d.reset()
	}
	return err
}

func (d *writeDeadline) stop() {
	d.timer.Stop()
	d.cancel()
}

// writePumpWrite writes one message under writeTimeout; false only when the write failed.
// A failed write closes the connection (it may have left a message half-sent) so readPump's
// teardown runs.
func writePumpWrite(wd *writeDeadline, conn *websocket.Conn, c *Client, msg []byte) bool {
	if err := wd.write(conn, c.stampCseq(msg)); err != nil {
		slog.Warn("ws writePump error", "user_id", c.userID, "err", err)
		_ = conn.CloseNow()
		return false
	}
	return true
}

// writePumpDrainChannel writes every message still buffered on ch without blocking, except skip (the
// close note, already written); false only on a failed write.
func writePumpDrainChannel(wd *writeDeadline, conn *websocket.Conn, c *Client, ch chan []byte, skip []byte) bool {
	for {
		select {
		case msg, ok := <-ch:
			if !ok {
				return true
			}
			if sameFrame(msg, skip) {
				continue
			}
			if !writePumpWrite(wd, conn, c, msg) {
				return false
			}
		default:
			return true
		}
	}
}

// sameFrame reports whether a and b are the same queued frame (the same backing array), not merely
// equal bytes.
func sameFrame(a, b []byte) bool {
	return len(a) > 0 && len(b) > 0 && &a[0] == &b[0]
}

// drainTimeoutNanos is how long the flush of a closed client's queues may take in all. Atomic so a
// test can shorten it while pumps of earlier tests still read it.
var drainTimeoutNanos atomic.Int64

func init() { drainTimeoutNanos.Store(int64(writeTimeout)) }

func drainTimeout() time.Duration { return time.Duration(drainTimeoutNanos.Load()) }

// writePumpDrainAndClose flushes a closed client's queues before closing: first the close note (the
// BANNED or SESSION_REPLACED frame that tells the client why), then pending (a frame already taken off a
// queue, or nil), then whatever is still queued, high to low. The whole flush runs under one
// drainTimeout deadline on ctx (the pump's); a write still pending when it passes fails, which closes the
// socket at once (writePumpWrite) and so ends readPump too.
func writePumpDrainAndClose(ctx context.Context, wd *writeDeadline, conn *websocket.Conn, c *Client, pending []byte) {
	drainCtx, cancel := context.WithTimeout(ctx, drainTimeout())
	defer cancel()
	dwd := newWriteDeadline(drainCtx, wd.timeout)
	dwd.writeFn = wd.writeFn
	defer dwd.stop()
	note := c.getCloseNote()
	ok := note == nil || writePumpWrite(dwd, conn, c, note)
	if ok && pending != nil && !sameFrame(pending, note) {
		ok = writePumpWrite(dwd, conn, c, pending)
	}
	if ok && writePumpDrainChannel(dwd, conn, c, c.sendHigh, note) && writePumpDrainChannel(dwd, conn, c, c.send, note) {
		writePumpDrainChannel(dwd, conn, c, c.sendLow, note)
	}
	_ = conn.Close(websocket.StatusNormalClosure, "")
}

// writePumpDeliver handles one frame. Once the client is closed (a closed channel, or a frame still
// buffered after closeSend) the pump goes straight to the bounded flush; a failed write ends the pump
// without it. False means writePump must return.
func writePumpDeliver(ctx context.Context, wd *writeDeadline, conn *websocket.Conn, c *Client, msg []byte, ok bool) bool {
	if !ok || c.sendClosedSeen.Load() {
		var pending []byte
		if ok {
			pending = msg
		}
		writePumpDrainAndClose(ctx, wd, conn, c, pending)
		return false
	}
	if !writePumpWrite(wd, conn, c, msg) {
		return false
	}
	c.noteWritten(msg)
	return true
}

// writePump drains the client's send channels in priority order high > normal > low (DMs and
// mentions, then chat and reactions, then typing and presence only when nothing is pending).
func writePump(ctx context.Context, conn *websocket.Conn, c *Client) {
	wd := newWriteDeadline(ctx, writeTimeout)
	defer wd.stop()
	for {
		select {
		case msg, ok := <-c.sendHigh:
			if !writePumpDeliver(ctx, wd, conn, c, msg, ok) {
				return
			}
			continue
		default:
		}

		// Try high or normal non-blocking. A select among ready cases is uniformly random, so
		// sendLow as a peer would win about half the time against a pending normal frame,
		// contradicting low-only-when-idle.
		select {
		case msg, ok := <-c.sendHigh:
			if !writePumpDeliver(ctx, wd, conn, c, msg, ok) {
				return
			}
			continue
		case msg, ok := <-c.send:
			if !writePumpDeliver(ctx, wd, conn, c, msg, ok) {
				return
			}
			continue
		default:
		}

		// Nothing high or normal is ready: block on all three (plus shutdown) so an idle connection still
		// gets low frames without busy-looping.
		select {
		case msg, ok := <-c.sendHigh:
			if !writePumpDeliver(ctx, wd, conn, c, msg, ok) {
				return
			}
		case msg, ok := <-c.send:
			if !writePumpDeliver(ctx, wd, conn, c, msg, ok) {
				return
			}
		case msg, ok := <-c.sendLow:
			if !writePumpDeliver(ctx, wd, conn, c, msg, ok) {
				return
			}
		case <-ctx.Done():
			return
		}
	}
}

// pingInterval is how often the server pings and how long it waits for the Pong. The peer's
// stack answers itself, so liveness does not rest on the client's app-level ping (a webview
// timer a minimised window may throttle). A silent (half-open) peer is closed at most
// 2x pingInterval after going quiet.
var pingInterval = 25 * time.Second

// pingPump sends a protocol Ping every interval until ctx ends. A Pong refreshes activity
// for the stale sweep; a missing one closes the connection. The Pong is read by readPump's
// conn.Read, so pingPump only works alongside it.
func pingPump(ctx context.Context, conn *websocket.Conn, c *Client, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		pingCtx, cancel := context.WithTimeout(ctx, interval)
		err := conn.Ping(pingCtx)
		cancel()
		if err != nil {
			if ctx.Err() == nil && !errors.Is(err, net.ErrClosed) {
				slog.Warn("ws closing unresponsive connection (no pong)", "user_id", c.userID, "err", err)
				_ = conn.CloseNow()
			}
			return
		}
		c.mu.Lock()
		c.lastActivity = time.Now()
		c.mu.Unlock()
	}
}

func readPump(ctx context.Context, conn *websocket.Conn, hub *Hub, c *Client) {
	var lastReadErr error
	defer func() {
		// Teardown DB writes must complete though ctx is cancelled: detach cancellation, keep values.
		cleanupCtx := context.WithoutCancel(ctx)
		// Snapshot voice state before unregister to avoid a TOCTOU with replacement connections. The voice
		// lock spans snapshot to park, so a reconnect's transfer runs wholly before or after this teardown.
		txn := hub.begin(c.userID)
		voiceChID := c.voice.channel()
		replaced := hub.unregisterNow(c)
		// Clean up voice only when this was the final connection. A replacement owns the
		// transferred session and the join_token guard cannot tell (same joined_at), so cleaning
		// here would delete the replacement's row when teardown snapshots voiceChID before the
		// transfer zeroes it. A completed membership is parked (voice_grace.go) for a resuming
		// socket; disconnectVoice tears down at once for an incomplete join or a disabled window.
		if c.user != nil && voiceChID != 0 && !replaced {
			hub.disconnectVoice(cleanupCtx, txn, c, voiceLeaveReasonDisconnect)
		}
		txn.end()
		if c.user != nil {
			c.mu.Lock()
			received := c.msgsReceived
			sent := c.msgsSent
			dropped := c.msgsDropped
			c.mu.Unlock()
			duration := time.Since(c.connectedAt)

			attrs := []any{
				"username", c.user.Username,
				"user_id", c.userID,
				"remote", c.remoteAddr,
				"duration_s", int64(duration.Seconds()),
				"msgs_received", received,
				"msgs_sent", sent,
				"msgs_dropped", dropped,
			}
			if voiceChID > 0 {
				attrs = append(attrs, "voice_channel_id", voiceChID)
			}
			if replaced {
				attrs = append(attrs, "replaced", true)
			}
			if lastReadErr != nil {
				attrs = append(attrs, "last_error", lastReadErr.Error())
			}
			slog.Info("websocket disconnected", attrs...)

			// shouldMarkOffline re-checks h.clients instead of `replaced`, sampled before
			// handleVoiceLeave (can block for seconds): a reconnect in that window would otherwise
			// get the live user marked offline.
			if hub.shouldMarkOffline(c, replaced) {
				// A real disconnect is offline for everyone, the user included: no invisible mapping. The
				// row keeps a chosen status (idle/dnd/invisible) standing for the next connect;
				// StampDisconnect clears only "online" and refreshes last_seen. A member with no live
				// connection renders offline at read time.
				_ = hub.presence.StampDisconnect(cleanupCtx, c.userID)
				// custom_status is nil, not the auth-time c.user.CustomStatus, which would resurrect a
				// status the user changed or cleared. StampDisconnect is a DB write, so a device may have
				// registered since shouldMarkOffline claimed offline: re-check before the enqueue (its
				// online presence is queued after it registers) so offline does not land last.
				if !hub.isConnected(c.userID) {
					hub.QueuePresence(c.userID, db.StatusOffline, nil)
				}
			} else if !replaced {
				// Another device stays: its presence is now the user's, so this one's game/song/status must
				// not linger.
				hub.rebroadcastAfterDeviceLeft(c)
			}
		}
	}()

	for {
		_, msg, err := conn.Read(ctx)
		if err != nil {
			lastReadErr = err
			return
		}
		c.touch()
		hub.handleMessage(c, msg) //nolint:contextcheck // handleMessage derives its per-frame deadline from c.ctx, the same connection context readPump runs on.
	}
}
