package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const writeTimeout = 10 * time.Second

// user is one person of the cohort for the whole run. It survives its
// sockets: the herd drops one and the next dial carries on with this state.
type user struct {
	r       *run
	vu      int
	channel int64
	active  bool
	token   string

	herdDropped bool
	herdReady   bool
	lastTyping  int64
	presence    string
	msgCount    int
	// timerPhase is the offset within its period each periodic timer took on
	// the first connection. A reconnect changes when a user is connected, not
	// when they type, so the timers keep that phase across the herd.
	timerPhase map[string]int64
}

func (r *run) newUser(vu int) *user {
	return &user{
		r: r, vu: vu, channel: r.p.channelOf(vu), active: r.p.activeIn(vu, len(r.p.channels)),
		token: r.p.token(vu), presence: "online",
		timerPhase: map[string]int64{"presence": r.p.presencePhaseMS(vu)},
	}
}

func (u *user) herdStartMS() int64 { return u.r.startMS + int64(u.r.p.herdAtS())*1000 }
func (u *user) herdDropMS() int64  { return u.herdStartMS() + u.r.p.herdOffsetMS(u.vu) }
func (u *user) leaveMS() int64     { return u.r.startMS + u.r.p.rampDownCloseMS(u.vu) }

// live holds a user from its ramp slot to its ramp-down slot: dial, hold,
// and after any close, wait a second and dial again, as a k6 iteration does.
func (u *user) live(ctx context.Context) {
	ctx, cancel := context.WithDeadline(ctx, time.UnixMilli(u.leaveMS()))
	defer cancel()
	if !sleepCtx(ctx, time.Until(time.UnixMilli(u.r.startMS+u.r.p.rampStartMS(u.vu)))) {
		return
	}
	if u.token == "" {
		u.token = u.r.authenticate(ctx, u.vu, false)
		if u.token == "" {
			// Sit the run out: every number in it now misses this user, and
			// the login_giveups gate fails the run.
			if ctx.Err() == nil {
				u.r.m.add("login_giveups", nil, 1)
			}
			return
		}
	}
	for ctx.Err() == nil {
		u.connect(ctx)
		if !sleepCtx(ctx, time.Second) {
			return
		}
	}
}

// session is one socket's state, shared by its reader and its timers.
type session struct {
	u            *user
	conn         *websocket.Conn
	herdConn     bool
	connectStart int64
	authSentAt   int64

	mu      sync.Mutex
	authed  bool
	ready   bool
	pending map[string]int64
	closed  bool
}

func (u *user) connect(ctx context.Context) {
	r := u.r
	if !u.herdDropped && r.nowMS() >= u.herdDropMS() {
		u.herdDropped = true
	}
	s := &session{u: u, herdConn: u.herdDropped && !u.herdReady, connectStart: r.nowMS(), pending: map[string]int64{}}
	conn, err := r.c.dialWS(ctx, r.p.wsURL, scaleAddress(u.vu))
	if err != nil {
		if ctx.Err() == nil {
			r.m.add("ws_errors", nil, 1)
			r.m.success(r.phaseNow(), false)
		}
		return
	}
	s.conn = conn
	defer func() { _ = conn.CloseNow() }()
	tags := r.phaseNow()
	r.m.add("ws_connect_time", tags, float64(r.nowMS()-s.connectStart))
	r.m.add("ws_connections", tags, 1)

	sctx, cancel := context.WithCancel(ctx)
	defer cancel()
	s.authSentAt = r.nowMS()
	s.send(sctx, "auth", map[string]any{"token": u.token, "epoch": protocolEpoch})

	var wg sync.WaitGroup
	wg.Go(func() { s.timers(sctx) })
	s.read(sctx)
	cancel()
	wg.Wait()
}

func (s *session) send(ctx context.Context, typ string, payload any) {
	s.sendFrame(ctx, map[string]any{"type": typ, "payload": payload})
}

func (s *session) sendFrame(ctx context.Context, frame map[string]any) {
	raw, err := json.Marshal(frame)
	if err != nil {
		return
	}
	wctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	// A write on a socket that is going away is dropped, as k6's is.
	_ = s.conn.Write(wctx, websocket.MessageText, raw)
}

// close ends the socket on purpose: not an error, and the reader stops.
func (s *session) close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	_ = s.conn.Close(websocket.StatusNormalClosure, "")
}

type inFrame struct {
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Payload json.RawMessage `json:"payload"`
}

func (s *session) read(ctx context.Context) {
	m := s.u.r.m
	for {
		_, data, err := s.conn.Read(ctx)
		if err != nil {
			s.mu.Lock()
			closed := s.closed
			s.mu.Unlock()
			if !closed && ctx.Err() == nil && websocket.CloseStatus(err) == -1 && !errors.Is(err, context.Canceled) {
				m.add("ws_errors", nil, 1)
			}
			return
		}
		var f inFrame
		if json.Unmarshal(data, &f) != nil {
			m.add("ws_errors", nil, 1)
			continue
		}
		s.handle(ctx, &f)
	}
}

var (
	sentAtRe = regexp.MustCompile(`\bt=(\d{13})\b`)
	sentByRe = regexp.MustCompile(`\bv=(\d+)\b`)
)

func contentField(payload json.RawMessage) string {
	var p struct {
		Content string `json:"content"`
	}
	_ = json.Unmarshal(payload, &p)
	return p.Content
}

func matchInt(re *regexp.Regexp, s string) int64 {
	sub := re.FindStringSubmatch(s)
	if sub == nil {
		return 0
	}
	v, _ := strconv.ParseInt(sub[1], 10, 64)
	return v
}

func (s *session) handle(ctx context.Context, f *inFrame) {
	r := s.u.r
	now := r.nowMS()
	switch f.Type {
	case "auth_ok":
		s.mu.Lock()
		s.authed = true
		s.mu.Unlock()
		r.m.add("ws_authed", nil, 1)
		r.m.add("ws_auth_ok_time", r.phaseNow(), float64(now-s.authSentAt))
	case "auth_error":
		r.m.add("ws_errors", nil, 1)
		s.close()
	case "ready":
		s.onReady(ctx, now)
	case "chat_send_ok":
		r.m.add("ws_send_acks", nil, 1)
		r.m.success(r.phaseNow(), true)
		s.mu.Lock()
		at, ok := s.pending[f.ID]
		delete(s.pending, f.ID)
		s.mu.Unlock()
		if ok {
			r.m.add("ws_broadcast_latency_ms", r.phaseNow(), float64(now-at))
		}
	case "chat_message":
		// Recipient delivery: own echoes are skipped, and the 30 s gate keeps
		// anything replayed out of the live figure.
		content := contentField(f.Payload)
		at, from := matchInt(sentAtRe, content), matchInt(sentByRe, content)
		if at != 0 && from != 0 && from != int64(s.u.vu) && now-at < 30000 {
			tags := r.phaseNow()
			r.m.add("ws_delivery_latency_ms", tags, float64(now-at))
			r.m.add("ws_deliveries", tags, 1)
		}
	case "error":
		r.m.add("ws_errors", nil, 1)
		r.m.success(r.phaseNow(), false)
	default:
		// Presence, typing and the rest of the broadcast traffic: receiving
		// it is the load.
	}
}

func (s *session) onReady(ctx context.Context, now int64) {
	r := s.u.r
	s.mu.Lock()
	s.ready = true
	s.mu.Unlock()
	r.m.add("ws_ready", nil, 1)
	r.m.add("ws_ready_time", r.phaseNow(), float64(now-s.connectStart))
	if s.herdConn {
		r.m.add("herd_readies", nil, 1)
		r.m.add("herd_ready_at_ms", nil, float64(now-s.u.herdStartMS()))
		s.u.herdReady = true
	}
	// The channel subscription comes from this round trip.
	s.send(ctx, "channel_focus", map[string]any{"channel_id": s.u.channel})
}

func (s *session) isReady() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ready
}

func (s *session) isAuthed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.authed
}

// sendChat sends one message as the desktop client does, with a
// client_message_id, so the delivery-receipt write is under load too. The
// content carries the send time and sender for every recipient to read.
func (s *session) sendChat(ctx context.Context) {
	u := s.u
	now := u.r.nowMS()
	id := fmt.Sprintf("%d-%d-%d", u.vu, u.msgCount, now)
	s.mu.Lock()
	s.pending[id] = now
	s.mu.Unlock()
	s.sendFrame(ctx, map[string]any{"type": "chat_send", "id": id, "payload": map[string]any{
		"channel_id":        u.channel,
		"content":           fmt.Sprintf("Load test message %d-%d t=%d v=%d", u.vu, u.msgCount, now, u.vu),
		"client_message_id": fmt.Sprintf("%d:%s", now, uuid.NewString()),
	}})
	u.r.m.add("ws_messages_sent", u.r.phaseNow(), 1)
	u.msgCount++
}

// chat is one send tick of an active user: typing first, at most once per
// 3 s, then the message.
func (s *session) chat(ctx context.Context) {
	if !s.isReady() {
		return
	}
	if now := s.u.r.nowMS(); now-s.u.lastTyping >= typingMS {
		s.u.lastTyping = now
		s.send(ctx, "typing_start", map[string]any{"channel_id": s.u.channel})
	}
	s.sendChat(ctx)
}
