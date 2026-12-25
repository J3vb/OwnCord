package ws

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/J3vb/OwnCord/Server/auth"
)

// pacedReadSocket dials a real ServeWS hub, signs in and reads every frame on
// its own goroutine; once paced is set it reads one frame per readGap. The
// served channel closes when the server's handler for the socket returns.
type pacedReadSocket struct {
	hub    *Hub
	userID int64
	conn   *websocket.Conn
	paced  atomic.Bool
	ready  chan struct{}
	served chan struct{}
	// readDone closes when the reader stops; banned is set once it read a BANNED frame.
	readDone chan struct{}
	banned   atomic.Bool
}

func newPacedReadSocket(t *testing.T, readGap time.Duration) *pacedReadSocket {
	t.Helper()
	database := newTeardownTestDB(t)
	userID := mustCreateUser(t, database, "flush-bound-user", 4)
	mustCreateChannel(t, database, "flush-bound-channel", "text")
	token := seedSessionToken(t, database, userID)
	hub := newTestHubWith(t, HubOptions{DB: database, Limiter: auth.NewRateLimiter()})
	go hub.Run()
	t.Cleanup(hub.Stop)
	waitUntilRunning(t, hub)

	s := &pacedReadSocket{hub: hub, userID: userID, ready: make(chan struct{}), served: make(chan struct{}), readDone: make(chan struct{})}
	inner := ServeWS(hub, []string{"*"}, 0)
	var once atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inner(w, r)
		if once.CompareAndSwap(false, true) {
			close(s.served)
		}
	}))
	t.Cleanup(srv.Close)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		t.Fatalf("websocket.Dial: %v", err)
	}
	conn.SetReadLimit(-1)
	s.conn = conn
	t.Cleanup(func() { _ = conn.CloseNow() })
	raw, _ := json.Marshal(map[string]any{"type": "auth", "payload": map[string]any{"token": token, "epoch": ProtocolEpoch}})
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatalf("write auth: %v", err)
	}

	readCtx, stop := context.WithCancel(context.Background())
	t.Cleanup(stop)
	go func() {
		defer close(s.readDone)
		var readyOnce bool
		for {
			if s.paced.Load() {
				select {
				case <-time.After(readGap):
				case <-readCtx.Done():
					return
				}
			}
			_, msg, err := conn.Read(readCtx)
			if err != nil {
				return
			}
			if bytes.Contains(msg, []byte(`"code":"BANNED"`)) {
				s.banned.Store(true)
			}
			if !readyOnce && bytes.Contains(msg, []byte(`"type":"ready"`)) {
				readyOnce = true
				close(s.ready)
			}
		}
	}()
	select {
	case <-s.ready:
	case <-time.After(10 * time.Second):
		t.Fatal("no ready frame")
	}
	return s
}

func (s *pacedReadSocket) client(t *testing.T) *Client {
	t.Helper()
	var c *Client
	waitFor(t, "client registered", func() bool {
		if list := s.hub.clientsOf(s.userID); len(list) == 1 {
			c = list[0]
			return true
		}
		return false
	})
	return c
}

// largeFrame is one chat frame of about size bytes.
func largeFrame(size int) []byte {
	frame := make([]byte, 0, size+64)
	frame = append(frame, `{"type":"chat_message","payload":{"content":"`...)
	frame = append(frame, bytes.Repeat([]byte("x"), size)...)
	return append(frame, `"}}`...)
}

// queueLargeFrames puts n frames of size bytes on c's normal queue: far more than the
// socket buffers hold, so the flush paces itself to the peer's reads.
func queueLargeFrames(c *Client, n, size int) {
	for range n {
		c.sendMsg(largeFrame(size))
	}
}

// A removed client's socket closes within the flush bound (plus the library's
// bounded close), however fast its peer reads.
//
//nolint:paralleltest // sets drainTimeoutNanos
func TestKickClient_SocketClosesWithinFlushBound(t *testing.T) {
	shortenDrainTimeout(t, 500*time.Millisecond)

	s := newPacedReadSocket(t, 250*time.Millisecond)
	c := s.client(t)
	s.paced.Store(true)
	queueLargeFrames(c, 120, 256<<10)

	start := time.Now()
	s.hub.kickClient(c)
	select {
	case <-s.served:
		t.Logf("socket closed %v after the kick", time.Since(start).Round(time.Millisecond))
	case <-time.After(4 * time.Second):
		t.Fatalf("socket still open %v after the kick", time.Since(start).Round(time.Millisecond))
	}
}

// The same holds when a new connection of the same session replaces the old
// one: the replaced socket closes within the flush bound.
//
//nolint:paralleltest // sets drainTimeoutNanos
func TestRegisterNow_ReplacedSocketClosesWithinFlushBound(t *testing.T) {
	shortenDrainTimeout(t, 500*time.Millisecond)

	s := newPacedReadSocket(t, 250*time.Millisecond)
	old := s.client(t)
	s.paced.Store(true)
	queueLargeFrames(old, 120, 256<<10)

	repl := newClient(s.hub, nil, old.user, old.tokenHash, 0, context.Background())
	start := time.Now()
	s.hub.Register(repl)
	select {
	case <-s.served:
		t.Logf("replaced socket closed %v after the replace", time.Since(start).Round(time.Millisecond))
	case <-time.After(4 * time.Second):
		t.Fatalf("replaced socket still open %v after the replace", time.Since(start).Round(time.Millisecond))
	}
}

// Frames already on the high-priority queue when the client is closed go through the same bounded
// flush, and the close note (BANNED) is written ahead of them.
//
//nolint:paralleltest // sets drainTimeoutNanos
func TestDisconnectUser_HighQueueClosesWithinFlushBound(t *testing.T) {
	shortenDrainTimeout(t, 500*time.Millisecond)

	s := newPacedReadSocket(t, 250*time.Millisecond)
	c := s.client(t)
	s.paced.Store(true)
	for range sendHighBufSize {
		c.sendHighMsg(largeFrame(256 << 10))
	}

	start := time.Now()
	s.hub.DisconnectUser(s.userID)
	select {
	case <-s.served:
		t.Logf("socket closed %v after the disconnect", time.Since(start).Round(time.Millisecond))
	case <-time.After(4 * time.Second):
		t.Fatalf("socket still open %v after the disconnect", time.Since(start).Round(time.Millisecond))
	}
	s.paced.Store(false)
	select {
	case <-s.readDone:
	case <-time.After(20 * time.Second):
		t.Fatal("reader never finished")
	}
	if !s.banned.Load() {
		t.Fatal("the BANNED frame was not delivered before the close")
	}
}

// shortenDrainTimeout sets the flush bound to d for the test's duration.
func shortenDrainTimeout(t *testing.T, d time.Duration) {
	t.Helper()
	prev := drainTimeoutNanos.Swap(int64(d))
	t.Cleanup(func() { drainTimeoutNanos.Store(prev) })
}

// The close note reaches the peer exactly once, also when the pump already wrote its queued copy
// before the client was closed.
func TestWritePump_CloseNoteWrittenOnce(t *testing.T) {
	t.Parallel()
	note := buildErrorMsg(ErrCodeSessionReplaced, "signed in on another device")
	c := &Client{
		userID:   1,
		send:     make(chan []byte, 8),
		sendHigh: make(chan []byte, 8),
		sendLow:  make(chan []byte, 8),
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		writePump(r.Context(), conn, c)
	}))
	defer srv.Close()
	conn := dialTestConn(t, srv.URL)
	defer func() { _ = conn.CloseNow() }()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c.sendCloseNote(note)
	_, first, err := conn.Read(ctx)
	if err != nil || !bytes.Equal(first, note) {
		t.Fatalf("first frame = %s, %v; want the close note", first, err)
	}
	c.closeSend()
	for {
		_, msg, err := conn.Read(ctx)
		if err != nil {
			break
		}
		if bytes.Equal(msg, note) {
			t.Fatal("close note written a second time")
		}
	}
}
