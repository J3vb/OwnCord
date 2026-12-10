package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// fakeServer speaks just enough of the protocol for one user: auth, ready,
// acknowledged sends with a broadcast from someone else, and a login that is
// refused once as busy.
type fakeServer struct {
	logins atomic.Int32
	mu     sync.Mutex
	seen   []string
}

func (f *fakeServer) handler(t *testing.T) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/auth/login", func(w http.ResponseWriter, _ *http.Request) {
		if f.logins.Add(1) == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":"AUTH_BUSY"}`))
			return
		}
		_, _ = w.Write([]byte(`{"token":"tok"}`))
	})
	mux.HandleFunc("/api/v1/ws", func(w http.ResponseWriter, req *http.Request) {
		conn, err := websocket.Accept(w, req, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer func() { _ = conn.CloseNow() }()
		f.serve(req.Context(), conn, req.Header.Get("X-Forwarded-For"))
	})
	return mux
}

func (f *fakeServer) serve(ctx context.Context, conn *websocket.Conn, from string) {
	write := func(v string) { _ = conn.Write(ctx, websocket.MessageText, []byte(v)) }
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var in struct {
			Type    string `json:"type"`
			ID      string `json:"id"`
			Payload struct {
				Token     string `json:"token"`
				Epoch     int    `json:"epoch"`
				ChannelID int64  `json:"channel_id"`
				ClientID  string `json:"client_message_id"`
			} `json:"payload"`
		}
		if json.Unmarshal(data, &in) != nil {
			return
		}
		f.mu.Lock()
		f.seen = append(f.seen, in.Type+"@"+from)
		f.mu.Unlock()
		switch in.Type {
		case "auth":
			if in.Payload.Token != "tok" || in.Payload.Epoch != protocolEpoch {
				write(`{"type":"auth_error","payload":{}}`)
				continue
			}
			write(`{"type":"auth_ok","payload":{}}`)
			write(`{"type":"ready","payload":{"members":[]}}`)
		case "chat_send":
			write(fmt.Sprintf(`{"type":"chat_send_ok","id":%q,"payload":{}}`, in.ID))
			now := time.Now().UnixMilli()
			// Another user's message, and an echo of our own that is not a delivery.
			write(fmt.Sprintf(`{"type":"chat_message","seq":1,"payload":{"content":"Load test message 9-0 t=%d v=9"}}`, now-5))
			write(fmt.Sprintf(`{"type":"chat_message","seq":2,"payload":{"content":"Load test message 1-0 t=%d v=1"}}`, now))
		}
	}
}

func (f *fakeServer) frames() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.seen...)
}

func testRun(t *testing.T, srv *httptest.Server, startMS int64) *run {
	t.Helper()
	p, err := loadPlan(scaleEnv(map[string]string{
		"K6_PEAK_VUS": "100",
		"K6_WS_URL":   "wss" + strings.TrimPrefix(srv.URL, "https") + "/api/v1/ws",
		"K6_HTTP_URL": srv.URL,
	}))
	if err != nil {
		t.Fatal(err)
	}
	return &run{p: p, c: newClients(true), m: newRegistry(), startMS: startMS}
}

func count(r *run, key string) float64 {
	name, tags := parseKey(key)
	return r.m.values(name, tags, 1)["count"]
}

func TestUserSessionCountsWhatTheK6VUCounts(t *testing.T) {
	f := &fakeServer{}
	srv := httptest.NewTLSServer(f.handler(t))
	defer srv.Close()
	// The herd starts 1.5 s from now (after a 1 s login backoff); user 1's slot is the first in it.
	herdAt := 510 * time.Second
	r := testRun(t, srv, time.Now().Add(1500*time.Millisecond-herdAt).UnixMilli())
	u := r.newUser(1)
	u.token = r.authenticate(t.Context(), 1, false)
	if u.token != "tok" {
		t.Fatalf("login after one busy refusal: %q", u.token)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	u.connect(ctx)
	if !u.herdDropped || count(r, "herd_drops") != 1 {
		t.Fatalf("the first socket drops on its herd slot: dropped=%v drops=%v", u.herdDropped, count(r, "herd_drops"))
	}
	u.connect(ctx)
	if !u.herdReady || count(r, "herd_readies") != 1 || count(r, "herd_ready_at_ms") != 1 {
		t.Fatal("the redial reaches ready and counts once into the herd")
	}
	if count(r, "ws_ready_time{phase:herd}") != 1 || count(r, "ws_connections") != 2 || count(r, "ws_authed") != 2 {
		t.Fatalf("connections %v authed %v", count(r, "ws_connections"), count(r, "ws_authed"))
	}
	if count(r, "auth_admission_refused") != 1 || count(r, "auth_time") != 1 || count(r, "ws_errors") != 0 {
		t.Fatalf("refused %v auth %v errors %v", count(r, "auth_admission_refused"), count(r, "auth_time"), count(r, "ws_errors"))
	}
	frames := strings.Join(f.frames(), " ")
	if !strings.Contains(frames, "auth@10.0.0.1") || !strings.Contains(frames, "channel_focus@10.0.0.1") {
		t.Fatalf("frames %s", frames)
	}
}

func TestSendChatMeasuresAcknowledgementAndDelivery(t *testing.T) {
	f := &fakeServer{}
	srv := httptest.NewTLSServer(f.handler(t))
	defer srv.Close()
	r := testRun(t, srv, time.Now().Add(-200*time.Second).UnixMilli())
	u := r.newUser(1)
	u.token = "tok"
	u.herdDropped, u.herdReady = true, true
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	conn, err := r.c.dialWS(ctx, r.p.wsURL, scaleAddress(1))
	if err != nil {
		t.Fatal(err)
	}
	s := &session{u: u, conn: conn, pending: map[string]int64{}, connectStart: r.nowMS()}
	done := make(chan struct{})
	go func() { s.read(ctx); close(done) }()
	s.send(ctx, "auth", map[string]any{"token": "tok", "epoch": protocolEpoch})
	for !s.isReady() && ctx.Err() == nil {
		time.Sleep(10 * time.Millisecond)
	}
	s.chat(ctx)
	for count(r, "ws_deliveries") == 0 && ctx.Err() == nil {
		time.Sleep(10 * time.Millisecond)
	}
	s.close()
	<-done
	if count(r, "ws_broadcast_latency_ms{phase:steady}") != 1 || count(r, "ws_messages_sent{phase:steady}") != 1 {
		t.Fatal("the send is acknowledged and timed in steady")
	}
	if count(r, "ws_deliveries{phase:steady}") != 1 || count(r, "ws_delivery_latency_ms") != 1 {
		t.Fatalf("one delivery from user 9, none from our own echo: %v", count(r, "ws_deliveries"))
	}
	if !strings.Contains(strings.Join(f.frames(), " "), "typing_start@") {
		t.Fatal("an active user types before it sends")
	}
	if count(r, "ws_errors") != 0 {
		t.Fatalf("a deliberate close is not an error: %v", count(r, "ws_errors"))
	}
}
